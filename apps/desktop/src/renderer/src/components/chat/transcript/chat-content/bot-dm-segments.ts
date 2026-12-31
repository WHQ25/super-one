import type { TFunction } from 'i18next'
import type { AgentStatus, ChatMessage, ContentBlock } from '@superone/shared/agent-types'
import type { MiniAppEntry } from '@superone/shared/miniapp-types'
import {
  buildBotDmSegments,
  type BotSegmentItem,
  type MiniAppToolResolution,
} from '@superone/chat-view/presenters/bot-segments'
import { resolveMiniAppToolIdentity } from '@/lib/miniapp-tool-identity'
import { resolveMarkdownFileLinks } from '../../chat-shared'
import { groupContent, type GroupContentResult } from '../chat-message/groupContent'

const EMPTY_APPS: MiniAppEntry[] = []

interface CachedDmSegments {
  apps: MiniAppEntry[]
  projectPath: string | null | undefined
  segments: BotSegmentItem[]
}

const dmSegmentsCache = new WeakMap<ChatMessage, CachedDmSegments>()
const dmVisibleCache = new WeakMap<ChatMessage, { apps: MiniAppEntry[]; visible: boolean }>()

export function extractTextBlocks(content: readonly ContentBlock[]): string[] {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text' && block.text.trim()) {
      parts.push(block.text)
    }
  }
  return parts
}

function createMiniAppToolResolver(apps: MiniAppEntry[]) {
  if (apps.length === 0) return undefined
  return (mcpToolName: string, params: Record<string, unknown>): MiniAppToolResolution | null => {
    const resolved = resolveMiniAppToolIdentity(mcpToolName, params, apps)
    if (!resolved) return null
    return { appName: resolved.app.manifest.name, toolName: resolved.toolName }
  }
}

export function buildDesktopBotDmSegments(
  message: ChatMessage,
  apps: MiniAppEntry[] = EMPTY_APPS,
  projectPath?: string | null,
  grouped?: GroupContentResult,
): BotSegmentItem[] {
  if (message.role === 'user') return []
  const cached = dmSegmentsCache.get(message)
  if (cached && cached.apps === apps && cached.projectPath === projectPath) {
    return cached.segments
  }
  const resolvedGrouped = grouped ?? groupContent(message.content, apps)
  const segments = buildBotDmSegments({
    messageId: message.id,
    content: message.content,
    grouped: resolvedGrouped,
    resolveMarkdown: projectPath ? (text) => resolveMarkdownFileLinks(text, projectPath) : undefined,
    resolveMiniAppTool: createMiniAppToolResolver(apps),
  })
  dmSegmentsCache.set(message, { apps, projectPath, segments })
  return segments
}

export function hasBotDmVisibleContent(
  message: ChatMessage,
  apps: MiniAppEntry[] = EMPTY_APPS,
): boolean {
  if (message.role === 'user') return true
  if (message.metadata?.errorInfo) return true
  const cached = dmVisibleCache.get(message)
  if (cached && cached.apps === apps) return cached.visible
  let hasToolUse = false
  for (const block of message.content) {
    if (block.type === 'text' && block.text.trim()) {
      dmVisibleCache.set(message, { apps, visible: true })
      return true
    }
    if (block.type === 'tool_use') hasToolUse = true
  }
  const visible = hasToolUse && buildDesktopBotDmSegments(message, apps).length > 0
  dmVisibleCache.set(message, { apps, visible })
  return visible
}

/** A Bot DM row is live only while that message itself is streaming.
 *  A Home task still running marks the session streaming before any new reply
 *  exists; that must not remove hover actions from the previous completed reply. */
export function isBotDmRowStreaming(
  messageStatus: ChatMessage['status'] | undefined,
  rowFinal: boolean,
  sessionStatus: AgentStatus,
): boolean {
  return rowFinal && messageStatus === 'streaming' && sessionStatus === 'streaming'
}

export function botDmExecutionStatus(
  messages: readonly ChatMessage[],
  sessionStatus: AgentStatus,
  awaitingAssistantReply: boolean,
  t: TFunction,
  hasPendingDecision = false,
): string | null {
  if (hasPendingDecision) return null
  if (sessionStatus !== 'streaming' && !awaitingAssistantReply) return null
  const last = messages[messages.length - 1]
  if (!last || last.role !== 'assistant') return t('bots.chat.thinking')
  const content = last.content
  for (let i = content.length - 1; i >= 0; i--) {
    const block = content[i]!
    if (block.type === 'text' && block.text.trim()) return null
    if (block.type === 'thinking' || block.type === 'tool_use') return t('bots.chat.thinking')
  }
  return t('bots.chat.thinking')
}
