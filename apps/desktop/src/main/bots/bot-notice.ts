import type { ChatMessage } from '@superone/shared/agent-types'
import type { BotNoticeMeta } from '@superone/shared/bot'

/** A `providerId: 'system'` row in a bot's thread: shown to the user, never sent to the model. */
export function buildBotNoticeMessage(meta: BotNoticeMeta, text: string): ChatMessage {
  return {
    id: `bot_notice_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    role: 'assistant',
    status: 'complete',
    content: [{ type: 'text', text }],
    createdAt: new Date().toISOString(),
    providerId: 'system',
    metadata: { botNotice: meta },
  }
}
