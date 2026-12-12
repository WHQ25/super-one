import { useMemo } from 'react'
import { frontmatterAsCodeBlock } from '@superone/shared/markdown-frontmatter'
import { captureFileSelection } from '@superone/ui/lib/selection/file-selection'
import type { DocumentTheme } from './document-theme'
import { useDocumentHost } from './document-host'
import { PortableMarkdown } from './PortableMarkdown'
import { PortableTurnContext, type PortableTurnContextValue } from './portable-turn-context'

export interface MarkdownDocument {
  text: string
  /** The file's folder on the host; relative links and images resolve against it. */
  directory: string
  /** The file on the host, for the quotes and comments its selections make. */
  path: string
}

/**
 * A Markdown file rendered by the transcript's own pipeline — GFM, math,
 * mermaid, highlighted code, host images, file chips — so a `.md` preview on
 * the phone reads like the desktop's editor and the chat. Frontmatter shows as
 * a YAML block, as it does on the desktop.
 */
export function MarkdownDocumentContent({ document: doc, scheme }: { document: MarkdownDocument; scheme: DocumentTheme['scheme'] }) {
  const text = useMemo(() => frontmatterAsCodeBlock(doc.text), [doc.text])
  const context = useMemo<PortableTurnContextValue>(
    () => ({ scheme, pendingPermission: null, projectPath: doc.directory, mcpIcons: {} }),
    [scheme, doc.directory],
  )
  return (
    <PortableTurnContext.Provider value={context}>
      <main className="markdown-document">
        <PortableMarkdown text={text} isStreaming={false} scheme={scheme} />
      </main>
    </PortableTurnContext.Provider>
  )
}

/**
 * The `markdown-document` root (`view-mode.ts`): theme and content come from the host.
 * A selection quotes as the desktop's Markdown preview quotes it: with the
 * file's lines when the selected text appears once in the source, else as is.
 */
export function MarkdownDocumentView() {
  const { doc, scheme } = useDocumentHost<MarkdownDocument>(
    (message) => message.type === 'showMarkdownDocument' ? { text: message.text, directory: message.directory, path: message.path } : undefined,
    (selection, current) => {
      const captured = captureFileSelection(current.path, selection, current.text)
      return captured && { ...captured, anchor: null }
    },
  )
  return doc ? <MarkdownDocumentContent document={doc} scheme={scheme} /> : null
}
