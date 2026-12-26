/** @vitest-environment jsdom */

import { act, render, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/stores/app'

const captured = vi.hoisted(() => ({ editor: null as Editor | null }))
const codec = vi.hoisted(() => ({
  docToMarkdown: vi.fn((ed: Editor) => ed.getText()),
  markdownToDoc: vi.fn((md: string) =>
    Promise.resolve({
      type: 'doc',
      content: [{ type: 'paragraph', ...(md ? { content: [{ type: 'text', text: md }] } : {}) }],
    }),
  ),
}))

// Keep the real tiptap editor (the bug lives in how the doc is rebuilt) but
// grab the instance so the test can drive real transactions.
vi.mock('@tiptap/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tiptap/react')>()
  return {
    ...actual,
    useEditor: (...args: Parameters<typeof actual.useEditor>) => {
      const editor = actual.useEditor(...args)
      captured.editor = editor as Editor | null
      return editor
    },
  }
})
// Real schemas, mocked conversion: the editor has to register the same nodes and
// marks the codec parses into, or the preview silently drops what it can't hold.
vi.mock('./markdown-codec', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./markdown-codec')>()),
  markdownToDoc: codec.markdownToDoc,
}))
vi.mock('./markdown-serialize', () => ({ docToMarkdown: codec.docToMarkdown }))
vi.mock('./extensions/code-block-view', async () => {
  const { Node } = await import('@tiptap/core')
  return { CodeBlock: Node.create({ name: 'codeBlock', group: 'block', code: true, content: 'text*' }) }
})
vi.mock('./extensions/mermaid-node', async () => {
  const { Node } = await import('@tiptap/core')
  return { MermaidNode: Node.create({ name: 'mermaid', group: 'block', atom: true }) }
})
vi.mock('./extensions/mermaid-view', async () => {
  const { createContext } = await import('react')
  return { EditorReadOnlyProvider: createContext(false).Provider }
})
vi.mock('./extensions/media-nodes', async () => {
  const { Node } = await import('@tiptap/core')
  const { createContext } = await import('react')
  return {
    MediaBaseDirProvider: createContext('').Provider,
    MediaImageNode: Node.create({ name: 'image', group: 'inline', inline: true, atom: true }),
    RawMediaNode: Node.create({ name: 'rawMedia', group: 'inline', inline: true, atom: true }),
  }
})
vi.mock('./extensions/slash-command', async () => {
  const { Extension } = await import('@tiptap/core')
  return { SlashCommand: Extension.create({ name: 'slashCommand' }), closeSlashMenu: vi.fn() }
})
vi.mock('./extensions/math', () => ({ createMathExtensions: () => [] }))
vi.mock('./extensions/MathEditDialog', () => ({ MathEditDialog: () => null }))
vi.mock('./extensions/TableContextMenu', () => ({ TableContextMenu: () => null, TABLE_MENU_ENTRIES: [] }))
vi.mock('@/components/chat/markdown/LinkSafetyModal', () => ({ LinkSafetyModal: () => null }))

const { MarkdownEditor } = await import('./MarkdownEditor')
const { htmlSchemas } = await import('./markdown-schemas')

function stubWindowApp() {
  const w = globalThis.window as unknown as Record<string, unknown>
  w.app = { saveFile: vi.fn(() => Promise.resolve({ ok: true })) }
}

describe('MarkdownEditor draft echo', () => {
  beforeEach(() => {
    useAppStore.setState({ currentFolder: '/proj' })
    stubWindowApp()
    captured.editor = null
    codec.markdownToDoc.mockClear()
  })
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('registers every schema the codec parses into', async () => {
    render(
      <MarkdownEditor content="hello" filePath="docs/readme.md" onDirtyChange={() => {}} onContentChange={() => {}} />,
    )
    await waitFor(() => expect(captured.editor).not.toBeNull())
    const schema = captured.editor!.schema
    // Anything the codec can produce but the editor cannot hold is content the
    // preview drops on load and autosave then writes out of the file.
    for (const extension of htmlSchemas) {
      if (extension.type === 'mark') expect(schema.marks[extension.name]).toBeDefined()
      if (extension.type === 'node') expect(schema.nodes[extension.name]).toBeDefined()
    }
    // The three that add attributes to nodes they do not own.
    expect(schema.nodes.paragraph.spec.attrs?.align).toBeDefined()
    expect(schema.nodes.heading.spec.attrs?.align).toBeDefined()
    expect(schema.nodes.listItem.spec.attrs?.checked).toBeDefined()
    expect(schema.nodes.tableCell.spec.attrs?.width).toBeDefined()
  })

  it('keeps the caret in place when the parent echoes the draft back', async () => {
    const onContentChange = vi.fn()
    const { rerender } = render(
      <MarkdownEditor content="hello" filePath="docs/readme.md" onDirtyChange={() => {}} onContentChange={onContentChange} />,
    )
    await waitFor(() => expect(captured.editor?.getText()).toBe('hello'))
    expect(codec.markdownToDoc).toHaveBeenCalledTimes(1)

    const editor = captured.editor!
    act(() => {
      editor.commands.setTextSelection(1)
      editor.commands.insertContent('X')
    })
    const typed = onContentChange.mock.calls.at(-1)![0] as string
    expect(typed).toBe('Xhello')
    const caret = editor.state.selection.from

    // The parent publishes the draft back as `content`.
    rerender(
      <MarkdownEditor content={typed} filePath="docs/readme.md" onDirtyChange={() => {}} onContentChange={onContentChange} />,
    )
    await act(async () => { await Promise.resolve() })

    expect(codec.markdownToDoc).toHaveBeenCalledTimes(1)
    expect(editor.state.selection.from).toBe(caret)
    expect(editor.getText()).toBe('Xhello')
  })

  it('still reloads when the content genuinely changes outside the editor', async () => {
    const { rerender } = render(
      <MarkdownEditor content="hello" filePath="docs/readme.md" onDirtyChange={() => {}} onContentChange={() => {}} />,
    )
    await waitFor(() => expect(captured.editor?.getText()).toBe('hello'))

    rerender(
      <MarkdownEditor content="from disk" filePath="docs/readme.md" onDirtyChange={() => {}} onContentChange={() => {}} />,
    )
    await waitFor(() => expect(captured.editor?.getText()).toBe('from disk'))
    expect(codec.markdownToDoc).toHaveBeenCalledTimes(2)
  })

  it('progressively hydrates large markdown documents, disables spellcheck, and debounces edits', async () => {
    const sections = Array.from({ length: 260 }, (_, i) =>
      `## Entry ${i + 1}\n\n- Change ${i + 1} with details and \`code\` snippet for coverage.\n- Second bullet ${i + 1} with additional changelog text.\n`,
    ).join('\n')
    const onContentChange = vi.fn()
    const { container } = render(
      <MarkdownEditor content={sections} filePath="CHANGELOG.md" onDirtyChange={() => {}} onContentChange={onContentChange} />,
    )

    await waitFor(() => expect(captured.editor?.getText()).toContain('Entry 1'))
    expect(container.querySelector('.markdown-editor')).toHaveClass('is-large-doc')
    expect(captured.editor?.view.dom.getAttribute('spellcheck')).toBe('false')

    await waitFor(() => expect(captured.editor?.getText()).toContain('Entry 260'), { timeout: 5000 })

    const editor = captured.editor!
    act(() => {
      editor.commands.setTextSelection(1)
      editor.commands.insertContent('Z')
    })
    expect(onContentChange).not.toHaveBeenCalled()
    await waitFor(() => expect(onContentChange).toHaveBeenCalledTimes(1), { timeout: 1000 })
    expect(onContentChange.mock.calls[0][0]).toContain('Entry 260')
  })

  it('disables editing and skips saves when readOnly is true', async () => {
    const onContentChange = vi.fn()
    const onDirtyChange = vi.fn()
    const { container, rerender } = render(
      <MarkdownEditor
        content="snapshot"
        filePath="docs/snapshot.md"
        readOnly
        onDirtyChange={onDirtyChange}
        onContentChange={onContentChange}
      />,
    )

    await waitFor(() => expect(captured.editor?.getText()).toBe('snapshot'))
    expect(captured.editor?.isEditable).toBe(false)
    expect(container.querySelector('.markdown-editor')).toHaveAttribute('data-readonly', 'true')

    rerender(
      <MarkdownEditor
        content="snapshot"
        filePath="docs/snapshot.md"
        readOnly={false}
        onDirtyChange={onDirtyChange}
        onContentChange={onContentChange}
      />,
    )
    expect(captured.editor?.isEditable).toBe(true)
    expect(container.querySelector('.markdown-editor')).toHaveAttribute('data-readonly', 'false')

    rerender(
      <MarkdownEditor
        content="snapshot"
        filePath="docs/snapshot.md"
        readOnly
        onDirtyChange={onDirtyChange}
        onContentChange={onContentChange}
      />,
    )
    expect(captured.editor?.isEditable).toBe(false)
    expect(onContentChange).not.toHaveBeenCalled()
    expect(onDirtyChange).not.toHaveBeenCalledWith(true)
    expect((window.app as unknown as { saveFile: ReturnType<typeof vi.fn> }).saveFile).not.toHaveBeenCalled()
  })

  it('flushes pending large-document draft without saving when switching to readOnly', async () => {
    const sections = Array.from({ length: 260 }, (_, i) =>
      `## Entry ${i + 1}\n\n- Change ${i + 1} with details and \`code\` snippet for coverage.\n- Second bullet ${i + 1} with additional changelog text.\n`,
    ).join('\n')
    const onContentChange = vi.fn()
    const onDirtyChange = vi.fn()
    const saveFile = (window.app as unknown as { saveFile: ReturnType<typeof vi.fn> }).saveFile
    const { rerender } = render(
      <MarkdownEditor
        content={sections}
        filePath="CHANGELOG.md"
        onDirtyChange={onDirtyChange}
        onContentChange={onContentChange}
      />,
    )

    await waitFor(() => expect(captured.editor?.getText()).toContain('Entry 260'), { timeout: 5000 })
    const editor = captured.editor!
    act(() => {
      editor.commands.setTextSelection(1)
      editor.commands.insertContent('Q')
    })
    expect(onContentChange).not.toHaveBeenCalled()

    rerender(
      <MarkdownEditor
        content={sections}
        filePath="CHANGELOG.md"
        readOnly
        onDirtyChange={onDirtyChange}
        onContentChange={onContentChange}
      />,
    )

    expect(onContentChange).toHaveBeenCalledTimes(1)
    expect(onContentChange.mock.calls[0][0]).toContain('Entry 260')
    expect(onDirtyChange).toHaveBeenCalledWith(true)
    expect(editor.isEditable).toBe(false)
    expect(saveFile).not.toHaveBeenCalled()
  })

  it('starts dirty when mounted with a draft that differs from diskContent', async () => {
    const onDirtyChange = vi.fn()
    render(
      <MarkdownEditor
        content="draft text"
        diskContent="disk text"
        filePath="docs/readme.md"
        readOnly
        onDirtyChange={onDirtyChange}
        onContentChange={() => {}}
      />,
    )
    await waitFor(() => expect(captured.editor?.getText()).toBe('draft text'))
    expect(onDirtyChange).not.toHaveBeenCalledWith(false)
    expect(onDirtyChange).toHaveBeenCalledWith(true)
  })

  it('keeps dirty state for an unchunkable large markdown draft after load completes', async () => {
    const draft = Array.from({ length: 10 }, (_, i) => `Paragraph ${i + 1}: ${'a'.repeat(2600)}`).join('\n\n')
    const disk = `Original ${draft}`
    const onDirtyChange = vi.fn()
    render(
      <MarkdownEditor
        content={draft}
        diskContent={disk}
        filePath="docs/long-draft.md"
        readOnly
        onDirtyChange={onDirtyChange}
        onContentChange={() => {}}
      />,
    )
    await waitFor(() => expect(captured.editor?.getText()).toContain('Paragraph 10:'))
    expect(onDirtyChange).not.toHaveBeenCalledWith(false)
    expect(onDirtyChange).toHaveBeenCalledWith(true)
  })
})
