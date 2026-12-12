import { useLayoutEffect, useMemo, useRef } from 'react'
import { captureFileSelection } from '@superone/ui/lib/selection/file-selection'
import { cn } from '@superone/ui/lib/utils'
import type { DocumentTheme } from './document-theme'
import { useDocumentHost } from './document-host'
import { highlightPortableCode } from './portable-code-plugin'

export interface CodeDocument {
  text: string
  /** The file on the host; its extension picks the grammar, and quotes cite it. */
  path: string
  /** The cited line, scrolled to and marked. */
  line?: number
}

/** Past this a file lists as plain text: highlighting it would stall the first paint. */
export const CODE_HIGHLIGHT_MAX_CHARS = 128 * 1024

type Token = { content: string; color?: string }

/** File names and extensions fence tags don't cover, onto grammars the document already holds. */
const FILE_GRAMMARS: Record<string, string> = {
  jsonc: 'json', json5: 'json', pyi: 'python', h: 'c', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp',
  fish: 'shellscript', plist: 'xml', xib: 'xml', storyboard: 'xml', mdx: 'markdown',
  cfg: 'ini', conf: 'ini', properties: 'ini', gemfile: 'ruby', rakefile: 'ruby', podfile: 'ruby',
}

function grammarName(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1).toLowerCase()
  const dot = name.lastIndexOf('.')
  const key = dot > 0 ? name.slice(dot + 1) : name
  return FILE_GRAMMARS[key] ?? key
}

function tokenLines(doc: CodeDocument, scheme: DocumentTheme['scheme']): Token[][] {
  // A final newline ends the last line; it does not start an empty one.
  const text = doc.text.endsWith('\n') ? doc.text.slice(0, -1) : doc.text
  const plain = () => text.split('\n').map((content) => [{ content }])
  if (text.length > CODE_HIGHLIGHT_MAX_CHARS) return plain()
  const result = highlightPortableCode(text, grammarName(doc.path), scheme === 'dark' ? 'github-dark' : 'github-light')
  return result ? result.tokens.map((line) => line.map(({ content, color }) => ({ content, color }))) : plain()
}

/**
 * A text file listed with line numbers, one `[data-line]` row per line as the
 * desktop's read-only code views draw them, so a selection quotes the same
 * way: the file, its line range and columns (`captureFileSelection`).
 */
export function CodeDocumentContent({ document: doc, scheme }: { document: CodeDocument; scheme: DocumentTheme['scheme'] }) {
  const lines = useMemo(() => tokenLines(doc, scheme), [doc, scheme])
  const gutter = `${lines.length}`.length
  const cited = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { cited.current?.scrollIntoView({ block: 'center' }) }, [doc])
  return (
    <main className="code-document">
      <div className="min-w-max font-mono text-xs leading-[19px]">
        {lines.map((tokens, index) => {
          const number = index + 1
          const current = number === doc.line
          return (
            <div key={number} ref={current ? cited : undefined} data-line={number} data-cited={current || undefined}
              className={cn('flex pr-4', current && 'bg-primary/15')}>
              <span className="select-none sticky left-0 shrink-0 bg-background pr-3 pl-2 text-right text-muted-foreground/70"
                style={{ width: `${gutter + 2}ch` }}>{number}</span>
              <span className="whitespace-pre">
                {tokens.length === 0 || (tokens.length === 1 && !tokens[0]!.content)
                  ? ' '
                  : tokens.map((token, i) => <span key={i} style={token.color ? { color: token.color } : undefined}>{token.content}</span>)}
              </span>
            </div>
          )
        })}
      </div>
    </main>
  )
}

/** The `code-document` root (`view-mode.ts`): the phone's text file preview. */
export function CodeDocumentView() {
  const { doc, scheme } = useDocumentHost<CodeDocument>(
    (message) => message.type === 'showCodeDocument' ? { text: message.text, path: message.path, ...(message.line ? { line: message.line } : {}) } : undefined,
    (selection, current) => {
      const captured = captureFileSelection(current.path, selection, current.text)
      return captured && { ...captured, anchor: null }
    },
  )
  return doc ? <CodeDocumentContent document={doc} scheme={scheme} /> : null
}
