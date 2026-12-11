import type { JSONContent } from '@tiptap/react'
import type { ImageAttachment } from '@superone/shared/agent-types'
import { isStoredCapabilityId, wrapCapabilityMention } from '@superone/shared/capability-prompt-tags'
import { wrapAgentMention } from '@superone/shared/agent-mention-tags'
import { wrapGitMention } from '@superone/shared/git-mention-tags'
import { wrapMcpResourceMention } from '@superone/shared/mcp-app-mentions'
import { wrapEnvironmentMention } from '@superone/shared/environment-mention'
import { wrapSessionMention } from '@superone/shared/miniapp-prompt-tags'
import { wrapPathRefMention } from '@superone/shared/user-mention-parser'
import { wrapImageEditMention } from '@superone/shared/image-edit-tags'
import { imageEditContextId } from '@/stores/chat-store/helpers/image-edit'
import type { InputSegment } from '@/stores/chat-store/types'
import type { ImageEditNodeAttrs } from '../image-edit-node'
import type { MentionNodeAttrs } from '../mentions/mention-node'

function mentionText(attrs: MentionNodeAttrs): string {
  const { kind, value, displayName, upToMessageId, environmentId } = attrs
  if (kind === 'miniapp') return `<superone-miniapp><appname>${displayName}</appname><appid>${value}</appid></superone-miniapp>`
  if (kind === 'desktop-app') return `<superone-desktop-app><name>${displayName}</name><bundleId>${value}</bundleId></superone-desktop-app>`
  if (kind === 'session') return wrapSessionMention(value, displayName, upToMessageId || undefined, environmentId || undefined)
  if (kind === 'environment') return wrapEnvironmentMention(displayName, value)
  if (kind === 'git') return wrapGitMention(value, displayName)
  if (kind === 'mcp-resource') return wrapMcpResourceMention(value, displayName)
  if (kind === 'agent-profile') return wrapAgentMention(value, displayName)
  if (isStoredCapabilityId(kind)) return wrapCapabilityMention(kind, displayName)
  const path = kind === 'directory' && value && !value.endsWith('/') ? `${value}/` : value
  return wrapPathRefMention(kind === 'directory' || kind === 'agent' ? kind : 'file', path, displayName || path)
}

/**
 * Shared by the text composer and native media output; preserves chips and attachment order.
 * `environmentIdOf` names a session chip's host for the agent. The chip keeps its host whatever
 * machine the draft later runs on, so every session tag says where its session lives.
 */
export function serializeComposerDocument(
  doc: JSONContent | null,
  text: string,
  attachments: ImageAttachment[],
  environmentIdOf?: (connectionId: string) => string | undefined,
) {
  const segments: InputSegment[] = []
  const mentions: MentionNodeAttrs[] = []
  let current = ''
  const flush = () => { if (current.trim()) segments.push({ text: current.trim(), isPaste: false }); current = '' }
  function visit(node: JSONContent) {
    if (node.type === 'text') current += node.text ?? ''
    else if (node.type === 'mention') {
      const stored = node.attrs as MentionNodeAttrs
      const environmentId = stored.kind === 'session' && stored.hostConnectionId ? environmentIdOf?.(stored.hostConnectionId) : undefined
      const attrs = environmentId ? { ...stored, environmentId } : stored
      mentions.push(attrs)
      current += ` ${mentionText(attrs)} `
    } else if (node.type === 'imageEdit') {
      const { editId, changeId, kind, name } = node.attrs as ImageEditNodeAttrs
      current += wrapImageEditMention(imageEditContextId(editId, { id: changeId, kind }), name)
    } else if (node.type === 'attachment') { flush(); segments.push({ attachmentId: node.attrs!.id }) }
    else if (node.type === 'hardBreak') current += '\n'
    else if (node.type === 'pasteChip') { flush(); segments.push({ text: node.attrs!.text, isPaste: true }) }
    else if (node.content && current.length) current += '\n'
    for (const child of node.content ?? []) visit(child)
  }
  if (doc) for (const child of doc.content ?? []) visit(child)
  else current = text
  flush()
  const orderedAttachments = segments.flatMap(segment => 'attachmentId' in segment
    ? attachments.filter(attachment => attachment.id === segment.attachmentId) : [])
  return { segments, mentions, attachments: orderedAttachments }
}
