import { Node, mergeAttributes } from '@tiptap/core'
import { ReactNodeViewRenderer } from '@tiptap/react'
import type { BuiltinCapabilityId } from '@superone/shared/capability-prompt-tags'
import { MentionChip } from './MentionChip'

export interface MentionNodeAttrs {
  kind:
    | 'file'
    | 'directory'
    | 'agent'
    | 'miniapp'
    | BuiltinCapabilityId
    | 'desktop-app'
    | 'session'
    | 'environment'
    | 'git'
    | 'agent-profile'
    | 'mcp-resource'
  value: string
  displayName: string
  upToMessageId?: string
  /** A session mention's host, as an absolute environment id; the agent needs it when that is another machine. */
  environmentId?: string
  /** A file staged for a remote session: this machine's copy, keying its upload status. */
  uploadPath?: string | null
}

export const MentionNode = Node.create({
  name: 'mention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      kind: { default: 'file' },
      value: { default: '' },
      displayName: { default: '' },
      upToMessageId: { default: undefined },
      environmentId: { default: undefined },
      // Kept in the draft's JSON so a restored draft still waits for the upload; not in the DOM.
      uploadPath: { default: null, rendered: false },
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-mention]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ 'data-mention': '' }, HTMLAttributes)]
  },

  renderText({ node }) {
    const attrs = node.attrs as MentionNodeAttrs
    let value = attrs.value
    // Keep directory marker in plain-text serialization so re-parse after send
    // can recover kind:directory (trailing slash is the only durable signal).
    if (attrs.kind === 'directory' && value && !value.endsWith('/')) value += '/'
    return ` @${value} `
  },

  addNodeView() {
    return ReactNodeViewRenderer(MentionChip, { as: 'span', className: 'mention-chip-wrapper' })
  },
})
