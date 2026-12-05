import {
  Suspense,
  isValidElement,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Check, Copy, Loader2, Play } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { CodeHighlighterPlugin } from '@streamdown/code'
import { useIsCodeFenceIncomplete } from 'streamdown'
import { fenceHighlightLanguage } from './fence-language'

const DARK_FG = '#e1e4e8'
const LIGHT_FG = '#24292e'
const RUNNABLE_SHELL_LANGUAGES = new Set(['bash', 'sh', 'shell', 'zsh'])

function isRunnableShellLanguage(language: string): boolean {
  return RUNNABLE_SHELL_LANGUAGES.has(language.trim().toLowerCase())
}

export function InlineCode({ children, className, ...props }: React.ComponentProps<'code'>) {
  return (
    <code
      {...props}
      className={`rounded bg-primary/8 px-1 py-0.5 text-xs font-medium text-primary/90 ${className ?? ''}`.trim()}
    >
      {children}
    </code>
  )
}

// --- Highlighted code block ---

export interface HighlightResult {
  fg?: string
  bg?: string
  tokens: Array<Array<{
    content: string
    color?: string
    bgColor?: string
    htmlStyle?: Record<string, string>
  }>>
}

export interface HighlightedCodeBlockPresenterPorts {
  isDark: boolean
  lightCodePlugin: CodeHighlighterPlugin
  copyText: (text: string) => Promise<boolean>
  isRhaiLanguage: (language: string) => boolean
  highlightRhai: (
    code: string,
    themes: readonly unknown[],
    callback: (result: HighlightResult) => void,
  ) => HighlightResult | null
}

export interface HighlightedCodeBlockPresenterProps {
  code: string
  language: string
  codePlugin: CodeHighlighterPlugin
  isComplete?: boolean
  canRun?: boolean
  isRunning?: boolean
  /** Omit outside a host that can execute scripts. null keeps the run button visibly disabled. */
  runBash?: ((code: string) => Promise<void>) | null
  ports: HighlightedCodeBlockPresenterPorts
}

export interface StreamdownCodePresenterPorts {
  renderHighlightedCode: (props: Omit<HighlightedCodeBlockPresenterProps, 'ports'>) => ReactNode
  renderMermaid: (props: {
    code: string
    isComplete: boolean
    codePlugin: CodeHighlighterPlugin
  }) => ReactNode
}

interface TokenLine {
  tokens: Array<{
    content: string
    color?: string
    bgColor?: string
    htmlStyle?: Record<string, string>
  }>
}

export function HighlightedCodeBlockPresenter({ code, language, codePlugin, isComplete = true, canRun: canRunProp, isRunning = false, runBash, ports }: HighlightedCodeBlockPresenterProps) {
  const { t } = useTranslation()
  const [starting, setStarting] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const startingRef = useRef(false)
  const canRun = canRunProp ?? isRunnableShellLanguage(language)
  const busy = starting || isRunning
  const activePlugin = ports.isDark ? codePlugin : ports.lightCodePlugin
  const fallbackFg = ports.isDark ? DARK_FG : LIGHT_FG
  const [copied, setCopied] = useState(false)
  const [lines, setLines] = useState<TokenLine[] | null>(null)
  const [fg, setFg] = useState<string>(fallbackFg)
  const preRef = useRef<HTMLPreElement>(null)

  const applyHighlightResult = useCallback((res: { fg?: string; bg?: string; tokens: Array<Array<{ content: string; color?: string; bgColor?: string; htmlStyle?: Record<string, string> }>> }) => {
    setFg(res.fg ?? fallbackFg)
    setLines(
      res.tokens.map((line) => ({
        tokens: line.map((t) => ({
          content: t.content,
          color: t.color,
          bgColor: t.bgColor,
          htmlStyle: t.htmlStyle,
        })),
      }))
    )
  }, [fallbackFg])

  const normalizeLanguage = useCallback((raw: string): string => {
    const value = fenceHighlightLanguage(raw).trim().toLowerCase()
    if (value === 'text' || value === 'plaintext' || value === 'txt') return 'md'
    if (value === 'rhai') return 'rhai'
    return value || 'md'
  }, [])

  const normalizedLanguage = normalizeLanguage(language)
  // Rhai is not a Shiki bundled language — use official vscode-rhai TextMate grammar.
  const isRhai = ports.isRhaiLanguage(normalizedLanguage)
  // Incomplete or unsupported code renders plain; drop tokens from an earlier state.
  const plainMode = !isComplete
    ? `incomplete:${fallbackFg}`
    : !isRhai && !activePlugin.supportsLanguage(normalizedLanguage as never) ? 'unsupported' : null
  const [seenPlainMode, setSeenPlainMode] = useState(plainMode)
  if (seenPlainMode !== plainMode) {
    setSeenPlainMode(plainMode)
    if (plainMode) setLines(null)
    if (!isComplete) setFg(fallbackFg)
  }
  // A late highlight of an earlier state never paints over plain code.
  const shownLines = plainMode ? null : lines
  const shownFg = isComplete ? fg : fallbackFg

  // Read the latest ports without re-highlighting when only their identity changes.
  const highlightRhai = useEffectEvent((themes: readonly unknown[]) =>
    ports.highlightRhai(code, themes, (res) => applyHighlightResult(res)))

  useEffect(() => {
    if (plainMode) return
    const themes = activePlugin.getThemes()
    /* eslint-disable react-hooks/set-state-in-effect -- the highlighter answers synchronously
       when its grammar is cached; applying that here avoids painting plain code first */
    if (isRhai) {
      const result = highlightRhai(themes)
      if (result) applyHighlightResult(result)
      else {
        // Keep monochrome until async grammar load finishes (avoid flash of wrong lang).
        setLines(null)
        setFg(fallbackFg)
      }
      return
    }

    const result = activePlugin.highlight(
      { code, language: normalizedLanguage as never, themes },
      (res) => applyHighlightResult(res)
    )
    if (result) {
      applyHighlightResult(result)
    }
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [code, normalizedLanguage, isRhai, plainMode, activePlugin, applyHighlightResult, fallbackFg])

  const handleCopy = useCallback(async () => {
    if (!(await ports.copyText(code))) return
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }, [code, ports])

  const handleRun = async () => {
    if (!runBash || !isComplete || !code.trim() || startingRef.current || isRunning) return
    startingRef.current = true
    setStarting(true)
    setRunError(null)
    try {
      await runBash(code)
    } catch (error) {
      setRunError(error instanceof Error ? error.message : String(error))
    } finally {
      startingRef.current = false
      setStarting(false)
    }
  }

  return (
    <div data-chat-codeblock className="my-1.5 overflow-hidden rounded-md bg-muted/20">
      <div className="flex items-center justify-between px-3 py-1.5 text-xs text-muted-foreground">
        <span className="opacity-50">{language}</span>
        <div className="relative z-30 flex items-center gap-2">
          {canRun && runBash !== undefined && (
            <button
              type="button"
              onClick={() => void handleRun()}
              disabled={!runBash || !isComplete || !code.trim() || busy}
              aria-label={t('tooltips.runBash')}
              title={t(!runBash ? 'tooltips.runBashNeedsProject' : !isComplete ? 'tooltips.runBashIncomplete' : 'tooltips.runBash')}
              className="rounded p-0.5 opacity-50 transition-opacity hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-25"
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            aria-label={t('tooltips.copyCode')}
            className="rounded p-0.5 opacity-50 transition-opacity hover:opacity-100"
          >
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          </button>
        </div>
      </div>
      {runError && <div role="alert" className="px-3 pb-2 text-xs text-destructive">{runError}</div>}
      <pre
        ref={preRef}
        className="overflow-x-auto px-3 pb-3 text-xs leading-relaxed"
        style={{ color: shownFg }}
      >
        <code>
          {shownLines
            ? shownLines.map((line, i) => (
                <span key={i}>
                  {line.tokens.map((t, j) => (
                    <span
                      key={j}
                      style={
                        (
                          t.color || t.bgColor || t.htmlStyle
                            ? { color: t.color, backgroundColor: t.bgColor, ...(t.htmlStyle ?? {}) }
                            : undefined
                        ) as React.CSSProperties | undefined
                      }
                    >
                      {t.content}
                    </span>
                  ))}
                  {i < shownLines.length - 1 && '\n'}
                </span>
              ))
            : code
          }
        </code>
      </pre>
    </div>
  )
}

interface StreamdownCodeNode {
  position?: {
    start?: { line?: number }
    end?: { line?: number }
  }
}

type StreamdownCodeProps = React.ComponentProps<'code'> & {
  node?: StreamdownCodeNode
}

function extractCodeText(children: React.ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') return String(children)
  if (Array.isArray(children)) return children.map((child) => extractCodeText(child)).join('')
  if (isValidElement<{ children?: React.ReactNode }>(children)) {
    return extractCodeText(children.props.children ?? '')
  }
  return ''
}

export function createStreamdownCodeComponentPresenter(codePlugin: CodeHighlighterPlugin, ports: StreamdownCodePresenterPorts) {
  function StreamdownCode({ node, className, children, ...props }: StreamdownCodeProps) {
    const isComplete = !useIsCodeFenceIncomplete()
    const startLine = node?.position?.start?.line
    const endLine = node?.position?.end?.line
    const isInlineByPosition = startLine !== undefined && endLine !== undefined && startLine === endLine
    const code = extractCodeText(children)
    const hasLanguageClass = /language-/.test(className ?? '')
    const shouldRenderBlock = !isInlineByPosition || hasLanguageClass || code.includes('\n')

    if (!shouldRenderBlock) {
      return (
        <InlineCode className={className} {...props}>
          {children}
        </InlineCode>
      )
    }

    const language = className?.match(/language-([^\s]+)/)?.[1] ?? 'text'
    if (language === 'mermaid') {
      return (
        <Suspense fallback={<pre className="my-1.5 overflow-x-auto rounded-md bg-muted px-3 py-2 text-xs opacity-60">{code}</pre>}>
          {ports.renderMermaid({ code, isComplete, codePlugin })}
        </Suspense>
      )
    }
    return ports.renderHighlightedCode({ code, language, codePlugin, isComplete })
  }

  return StreamdownCode
}
