import {
  isBotMentionQuery,
  parseBotMentionQuery,
  remainingBotArgumentHint,
} from './bot-mentions'
import {
  createMentionArgumentHintExtension,
  type MentionArgumentHintStorage,
} from '@/components/chat/composer/mentions/mention-argument-hint-decoration'

export type BotMentionDecorationStorage = MentionArgumentHintStorage<boolean>

declare module '@tiptap/core' {
  interface Storage {
    botMentionDecoration: BotMentionDecorationStorage
  }
}

export const BotMentionDecoration = createMentionArgumentHintExtension<boolean>({
  name: 'botMentionDecoration',
  keyword: 'bot',
  keywordOf: (afterAt, enabled) => (enabled ? (parseBotMentionQuery(afterAt)?.portal ?? null) : null),
  isQuery: (afterAt, enabled) => enabled && isBotMentionQuery(afterAt),
  remainingHint: (afterAt, enabled) => (enabled ? remainingBotArgumentHint(afterAt) : null),
})
