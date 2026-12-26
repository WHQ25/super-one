/** @vitest-environment jsdom */

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { NodeViewProps } from '@tiptap/core'

vi.mock('@tiptap/react', () => ({
  NodeViewWrapper: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
}))
vi.mock('@/components/chat/markdown/MermaidBlock', () => ({
  MermaidPreview: () => <div data-testid="mermaid-preview" />,
}))
vi.mock('@/components/chat/markdown/MermaidFullscreen', () => ({
  MermaidFullscreen: () => null,
}))
vi.mock('@/hooks/use-is-dark', () => ({ useIsDark: () => false }))
vi.mock('@/stores/app', () => ({
  useAppStore: (selector: (s: { mermaidLightTheme: string; mermaidDarkTheme: string }) => unknown) =>
    selector({ mermaidLightTheme: 'default', mermaidDarkTheme: 'dark' }),
}))

const { EditorReadOnlyProvider, MermaidView } = await import('./mermaid-view')

function makeProps(overrides: Partial<NodeViewProps> = {}): NodeViewProps {
  return {
    editor: { isEditable: true } as NodeViewProps['editor'],
    node: { attrs: { syntax: 'graph TD\nA-->B', isEditing: false } } as unknown as NodeViewProps['node'],
    updateAttributes: vi.fn(),
    deleteNode: vi.fn(),
    selected: false,
    extension: {
      options: {
        dictionary: {
          placeholder: 'Enter Mermaid',
          hint: 'Press Esc',
          error: 'Error',
          loading: 'Loading',
          fullscreen: 'Fullscreen',
          fullscreenDescription: 'Fullscreen',
          doubleClickToEdit: 'Double click',
          zoom: 'zoom',
          move: 'move',
          reset: 'reset',
          exit: 'exit',
        },
      },
    } as unknown as NodeViewProps['extension'],
    ...overrides,
  } as NodeViewProps
}

describe('MermaidView read-only mode', () => {
  it('hides the source edit button and blocks editing and deleting when read-only', () => {
    const updateAttributes = vi.fn()
    const deleteNode = vi.fn()
    const props = makeProps({
      node: { attrs: { syntax: '   ', isEditing: true } } as unknown as NodeViewProps['node'],
      updateAttributes,
      deleteNode,
    })

    const { rerender } = render(
      <EditorReadOnlyProvider value={true}>
        <MermaidView {...props} />
      </EditorReadOnlyProvider>,
    )

    const textarea = screen.getByRole('textbox')
    expect(textarea).toHaveAttribute('readonly')
    fireEvent.change(textarea, { target: { value: 'graph LR\nX-->Y' } })
    expect(updateAttributes).not.toHaveBeenCalled()

    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(deleteNode).not.toHaveBeenCalled()
    expect(updateAttributes).not.toHaveBeenCalled()
    expect(screen.queryByTitle('Source')).toBeNull()

    rerender(
      <EditorReadOnlyProvider value={false}>
        <MermaidView {...makeProps({ updateAttributes, deleteNode })} />
      </EditorReadOnlyProvider>,
    )
    expect(screen.getByTitle('Source')).toBeInTheDocument()
  })

  it('exits read-only textarea on Escape without mutating the node and unlocks immediately when readOnly clears', () => {
    const updateAttributes = vi.fn()
    const deleteNode = vi.fn()
    const editingNode = { attrs: { syntax: 'graph TD\nA-->B', isEditing: true } } as unknown as NodeViewProps['node']

    const { rerender } = render(
      <EditorReadOnlyProvider value={true}>
        <MermaidView {...makeProps({ node: editingNode, updateAttributes, deleteNode })} />
      </EditorReadOnlyProvider>,
    )

    const textarea = screen.getByRole('textbox')
    expect(textarea).toHaveAttribute('readonly')
    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(deleteNode).not.toHaveBeenCalled()
    expect(updateAttributes).not.toHaveBeenCalled()

    rerender(
      <EditorReadOnlyProvider value={false}>
        <MermaidView {...makeProps({ node: editingNode, editor: { isEditable: false } as NodeViewProps['editor'], updateAttributes, deleteNode })} />
      </EditorReadOnlyProvider>,
    )
    expect(screen.getByRole('textbox')).not.toHaveAttribute('readonly')
  })
})
