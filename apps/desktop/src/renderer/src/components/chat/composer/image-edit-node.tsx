import { Node, mergeAttributes } from '@tiptap/core'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { ImageEditMentionChip } from '@superone/chat-view/presenters/MessageContextChips'
import { useActiveSession } from '@/stores/chat'

/** A change from the AI image editor sitting in the prompt; what it asks for stays in the session's `imageEdits`. */
export interface ImageEditNodeAttrs {
  editId: string
  changeId: string
  kind: string
  label: string
  /** How the request refers to the change (`target 1`); the sent text reads it where the chip sits. */
  name: string
}

function ImageEditChipNode({ node }: NodeViewProps) {
  const { editId, changeId, kind, label } = node.attrs as ImageEditNodeAttrs
  const content = useActiveSession((s) => {
    const edit = s.imageEdits.find((item) => item.id === editId)
    return edit?.changes.find((item) => item.id === changeId)?.text || edit?.intro
  })
  return (
    <NodeViewWrapper as="span" contentEditable={false} className="select-none">
      <ImageEditMentionChip kind={kind} label={label} content={content ?? ''} data-testid="image-edit-chip" />
    </NodeViewWrapper>
  )
}

export const ImageEditNode = Node.create({
  name: 'imageEdit',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return { editId: { default: '' }, changeId: { default: '' }, kind: { default: '' }, label: { default: '' }, name: { default: '' } }
  },

  parseHTML() {
    return [{ tag: 'span[data-image-edit]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ 'data-image-edit': '' }, HTMLAttributes)]
  },

  // Plain-text readers (drafts without a document, previews) see the chip's label.
  renderText({ node }) {
    return node.attrs.label as string
  },

  addNodeView() {
    return ReactNodeViewRenderer(ImageEditChipNode, { as: 'span', className: 'mention-chip-wrapper' })
  },
})
