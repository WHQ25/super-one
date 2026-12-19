import { useEffect, useState } from 'react'
import { Streamdown } from 'streamdown'
import { parseMarkdownBlocksFast } from '@superone/chat-view/presenters/markdown-blocks'
import { codePlugin, codePluginLight, streamdownPlugins, streamdownControls, streamdownComponents, streamdownLinkSafety } from '@/components/chat/chat-shared'
import { useIsDark } from '@/hooks/use-is-dark'
import { cn } from '@superone/ui/lib/utils'

interface TokenLine {
  tokens: Array<{ content: string; color?: string; htmlStyle?: Record<string, string> }>
}

export function FileContentView({ code, language }: { code: string; language: string }) {
  const isDark = useIsDark()
  const plugin = isDark ? codePlugin : codePluginLight
  const lang = language.trim().toLowerCase() || 'md'
  const [highlight, setHighlight] = useState<{
    code: string
    lang: string
    plugin: typeof plugin
    lines: TokenLine[]
    fg?: string
  } | null>(null)
  const current = highlight?.code === code && highlight.lang === lang && highlight.plugin === plugin ? highlight : null
  const lines = current?.lines

  useEffect(() => {
    if (!plugin.supportsLanguage(lang as never)) return
    let cancelled = false
    const apply = (res: { fg?: string; tokens: Array<TokenLine['tokens']> }) => {
      if (cancelled) return
      setHighlight({ code, lang, plugin, fg: res.fg, lines: res.tokens.map((tokens) => ({ tokens })) })
    }
    const result = plugin.highlight({ code, language: lang as never, themes: plugin.getThemes() }, apply)
    if (result) apply(result)
    return () => { cancelled = true }
  }, [code, lang, plugin])

  return (
    <pre className="whitespace-pre-wrap break-words overflow-x-hidden px-1 text-xs leading-relaxed" style={{ color: current?.fg }}>
      <code>
        {lines
          ? lines.map((line, i) => (
              <span key={i}>
                {line.tokens.map((t, j) => (
                  <span key={j} style={t.color || t.htmlStyle ? { color: t.color, ...(t.htmlStyle ?? {}) } as React.CSSProperties : undefined}>
                    {t.content}
                  </span>
                ))}
                {i < lines.length - 1 && '\n'}
              </span>
            ))
          : code}
      </code>
    </pre>
  )
}

type FrontmatterValue = string | { [key: string]: FrontmatterValue }

export function parseFrontmatter(content: string): { meta: Record<string, FrontmatterValue> | null; body: string } {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/)
  if (!match) return { meta: null, body: content }

  const lines = match[1].split('\n')
  const root: Record<string, FrontmatterValue> = {}
  let currentKey: string | null = null

  for (const line of lines) {
    if (!line.trim()) continue
    const indent = line.search(/\S/)
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    const value = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '')

    if (indent === 0) {
      currentKey = key
      root[key] = value || {}
    } else if (currentKey && indent > 0) {
      const parent = root[currentKey]
      if (typeof parent === 'object') {
        parent[key] = value
      }
    }
  }

  const meta = Object.keys(root).length > 0 ? root : null
  return { meta, body: match[2] }
}

export function FrontmatterTable({ meta, nested }: { meta: Record<string, FrontmatterValue>; nested?: boolean }) {
  return (
    <table className={`w-full border-collapse border border-border text-xs ${nested ? '' : 'mb-3 rounded-md'}`}>
      <tbody>
        {Object.entries(meta).map(([key, value]) => (
          <tr key={key} className="border-b border-border last:border-b-0">
            <td className="whitespace-nowrap bg-muted/50 px-3 py-1.5 align-top font-medium text-muted-foreground">{key}</td>
            <td className="px-3 py-1.5 text-foreground">
              {typeof value === 'object' ? <FrontmatterTable meta={value} nested /> : value}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

type StreamdownProps = React.ComponentProps<typeof Streamdown>

export function MarkdownView({
  content,
  className,
  rehypePlugins,
}: {
  content: string
  className?: string
  rehypePlugins?: StreamdownProps['rehypePlugins']
}) {
  const { meta, body } = parseFrontmatter(content)
  return (
    <div className={cn('github-md px-2 py-6 text-sm', className)}>
      {meta && <FrontmatterTable meta={meta} />}
      <Streamdown
        plugins={streamdownPlugins}
        components={streamdownComponents}
        controls={streamdownControls}
        linkSafety={streamdownLinkSafety}
        rehypePlugins={rehypePlugins}
        parseMarkdownIntoBlocksFn={body.length >= 4096 ? parseMarkdownBlocksFast : undefined}
      >
        {body}
      </Streamdown>
    </div>
  )
}

const EXT_LANG_MAP: Record<string, string> = {
  ts: 'typescript',
  tsx: 'tsx',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'jsx',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  md: 'markdown',
  mdx: 'markdown',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  fish: 'bash',
  ps1: 'powershell',
  py: 'python',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  css: 'css',
  scss: 'scss',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  sql: 'sql',
  rs: 'rust',
  go: 'go',
  rb: 'ruby',
  lua: 'lua',
  swift: 'swift',
  kt: 'kotlin',
  kts: 'kotlin',
  java: 'java',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  php: 'php',
  dockerfile: 'dockerfile',
  env: 'bash',
}

export function inferLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? ''
  return EXT_LANG_MAP[ext] ?? 'text'
}
