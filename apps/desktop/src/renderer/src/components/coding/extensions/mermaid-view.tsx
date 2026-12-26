import { NodeViewWrapper } from '@tiptap/react'
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { NodeViewProps } from '@tiptap/core'
import { useTranslation } from 'react-i18next'
import { Check, Code, Copy, Expand, Eye, Loader2 } from 'lucide-react'
import { createLowlight } from 'lowlight'
import { mermaidGrammar } from 'lowlight-mermaid'
import { toHtml } from 'hast-util-to-html'
import { tryCopy } from '@/lib/clipboard'
import { useIsDark } from '@/hooks/use-is-dark'
import { useAppStore } from '@/stores/app'
import { MermaidPreview } from '@/components/chat/markdown/MermaidBlock'
import { MermaidFullscreen } from '@/components/chat/markdown/MermaidFullscreen'
import { resolveMermaidThemeId, type MermaidThemeId } from '@/components/chat/markdown/mermaid-themes'
import type { MermaidOptions } from './mermaid-node'

const lowlight = createLowlight()
lowlight.register('mermaid', mermaidGrammar)

function highlightMermaid(code: string): string {
  try {
    return toHtml(lowlight.highlight('mermaid', code))
  } catch {
    return code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }
}

async function renderMermaidSvg(syntax: string, theme: MermaidThemeId): Promise<string> {
  const mermaid = (await import('mermaid')).default
  mermaid.initialize({
    startOnLoad: false,
    theme,
    securityLevel: 'loose',
    suppressErrorRendering: true,
  })
  const id = `mermaid-edit-${Math.random().toString(36).slice(2, 11)}`
  const { svg } = await mermaid.render(id, syntax)
  return svg
}

const EditorReadOnlyContext = createContext(false)

export const EditorReadOnlyProvider = EditorReadOnlyContext.Provider

export function useEditorReadOnly(): boolean {
  return useContext(EditorReadOnlyContext)
}

export const MermaidView = ({ editor, node, updateAttributes, selected, deleteNode, extension }: NodeViewProps) => {
  const { t } = useTranslation()
  const readOnly = useEditorReadOnly()
  const canEdit = () => !readOnly && editor.isEditable && !editor.isDestroyed
  const dictionary = (extension.options as MermaidOptions).dictionary
  const isDark = useIsDark()
  const mermaidLightTheme = useAppStore((s) => s.mermaidLightTheme)
  const mermaidDarkTheme = useAppStore((s) => s.mermaidDarkTheme)
  const mermaidTheme = resolveMermaidThemeId(
    isDark ? 'dark' : 'light',
    isDark ? mermaidDarkTheme : mermaidLightTheme,
  )

  const syntax = node.attrs.syntax as string
  const [svg, setSvg] = useState('')
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isThemeSwitching, setIsThemeSwitching] = useState(false)
  const [isEditing, setIsEditing] = useState(node.attrs.isEditing as boolean)
  const [dismissedReadOnlyEdit, setDismissedReadOnlyEdit] = useState(false)
  const [prevReadOnly, setPrevReadOnly] = useState(readOnly)
  const [copied, setCopied] = useState(false)
  const [fullscreenOpen, setFullscreenOpen] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  // The theme the shown svg was drawn with; a change of it keeps the old svg up while redrawing.
  const [renderedThemeKey, setRenderedThemeKey] = useState(`${isDark}:${mermaidTheme}`)

  // The node's attribute owns edit mode; follow it during render.
  if (node.attrs.isEditing !== isEditing) {
    setIsEditing(node.attrs.isEditing as boolean)
    if (!node.attrs.isEditing) setDismissedReadOnlyEdit(false)
  }
  if (prevReadOnly !== readOnly) {
    setPrevReadOnly(readOnly)
    if (!readOnly) setDismissedReadOnlyEdit(false)
  }
  const effectiveEditing = isEditing && !(readOnly && dismissedReadOnlyEdit)

  const adjustHeight = () => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = `${ta.scrollHeight}px`
  }

  useEffect(() => {
    if (effectiveEditing && textareaRef.current) {
      const id = setTimeout(() => { textareaRef.current?.focus(); adjustHeight() }, 0)
      return () => clearTimeout(id)
    }
  }, [effectiveEditing])

  useEffect(() => {
    if (effectiveEditing) adjustHeight()
  }, [syntax, effectiveEditing])

  // A new diagram or theme starts its loading state during render; the effect then draws it.
  const [drawFor, setDrawFor] = useState({ syntax, isEditing: effectiveEditing, isDark, mermaidTheme })
  if (drawFor.syntax !== syntax || drawFor.isEditing !== effectiveEditing || drawFor.isDark !== isDark || drawFor.mermaidTheme !== mermaidTheme) {
    setDrawFor({ syntax, isEditing: effectiveEditing, isDark, mermaidTheme })
    if (!effectiveEditing && syntax.trim()) {
      if (renderedThemeKey !== `${isDark}:${mermaidTheme}` && svg) {
        setIsThemeSwitching(true)
      } else {
        setIsLoading(true)
        setSvg('')
      }
      setError('')
    }
  }

  useEffect(() => {
    if (effectiveEditing || !syntax.trim()) return
    const themeKey = `${isDark}:${mermaidTheme}`
    let cancelled = false
    const render = async () => {
      try {
        const rendered = await renderMermaidSvg(syntax, mermaidTheme)
        if (!cancelled) {
          setSvg(rendered)
          setError('')
          setRenderedThemeKey(themeKey)
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to render diagram')
      }
      if (!cancelled) { setIsLoading(false); setIsThemeSwitching(false) }
    }
    render()
    return () => { cancelled = true }
  }, [syntax, effectiveEditing, isDark, mermaidTheme])

  const enterEdit = () => {
    if (!canEdit()) return
    setDismissedReadOnlyEdit(false)
    setIsEditing(true)
    updateAttributes({ isEditing: true })
  }
  const exitEdit = () => {
    if (!canEdit()) {
      setDismissedReadOnlyEdit(true)
      return
    }
    if (!syntax.trim()) { deleteNode(); return }
    setIsEditing(false)
    updateAttributes({ isEditing: false })
  }

  const handleCopy = useCallback(async () => {
    if (!(await tryCopy(syntax))) return
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }, [syntax])

  const onTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); exitEdit() }
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) e.stopPropagation()
  }

  useEffect(() => {
    if (!selected || effectiveEditing || !svg || error) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault()
        e.stopPropagation()
        setFullscreenOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected, effectiveEditing, svg, error])

  const toolbar = (
    <div className="code-block-header" contentEditable={false}>
      <span className="code-block-lang">mermaid</span>
      <div className="flex items-center gap-1">
        {effectiveEditing ? (
          <button onClick={exitEdit} className="code-block-copy" title={t('tooltips.mermaidPreview')}>
            <Eye className="size-3.5" />
          </button>
        ) : (
          <>
            {svg && !error && (
              <button onClick={() => setFullscreenOpen(true)} className="code-block-copy" title={t('tooltips.expand')}>
                <Expand className="size-3.5" />
              </button>
            )}
            {!readOnly && (
              <button onClick={enterEdit} className="code-block-copy" title={t('tooltips.mermaidSource')}>
                <Code className="size-3.5" />
              </button>
            )}
          </>
        )}
        <button onClick={handleCopy} className="code-block-copy" title={t('tooltips.copy')}>
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </button>
      </div>
    </div>
  )

  return (
    <>
      <NodeViewWrapper className={`mermaid-node ${selected ? 'selected' : ''}`}>
        <div className="mermaid-container">
          {toolbar}
          {effectiveEditing ? (
            <div className="mermaid-editor">
              <div className="mermaid-editor-wrapper">
                <pre className="mermaid-highlight" aria-hidden="true" dangerouslySetInnerHTML={{ __html: highlightMermaid(syntax) + '\n' }} />
                <textarea
                  ref={textareaRef}
                  className="mermaid-textarea"
                  value={syntax}
                  readOnly={readOnly}
                  onChange={(e) => {
                    if (!canEdit()) return
                    updateAttributes({ syntax: e.target.value })
                  }}
                  onKeyDown={onTextareaKeyDown}
                  placeholder={dictionary.placeholder}
                  spellCheck={false}
                />
              </div>
              {!readOnly && <div className="mermaid-hint">{dictionary.hint}</div>}
            </div>
          ) : error ? (
            <div className="mermaid-error" onDoubleClick={readOnly ? undefined : enterEdit}>
              <strong>{dictionary.error}</strong>
              <pre>{error}</pre>
            </div>
          ) : !svg || isLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="size-4 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <div onDoubleClick={readOnly ? undefined : enterEdit} className={readOnly ? undefined : 'cursor-pointer'}>
              <MermaidPreview svg={svg} isThemeSwitching={isThemeSwitching} />
            </div>
          )}
        </div>
      </NodeViewWrapper>
      <MermaidFullscreen svg={svg} open={fullscreenOpen} onOpenChange={setFullscreenOpen} />
    </>
  )
}
