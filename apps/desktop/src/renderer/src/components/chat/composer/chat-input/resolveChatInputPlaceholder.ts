import type { TFunction } from 'i18next'
import type { ChatProvider } from '@/stores/chat'

const PLACEHOLDER_KEYS = {
  claude: {
    ask: 'chat.placeholder.claudeAsk',
    plan: 'chat.placeholder.claudePlan',
  },
  codex: {
    ask: 'chat.placeholder.codexAsk',
    plan: 'chat.placeholder.codexPlan',
  },
  'acp-grok': {
    ask: 'chat.placeholder.acpAsk',
    plan: 'chat.placeholder.acpPlan',
  },
  'acp-antigravity': {
    ask: 'chat.placeholder.acpAsk',
    plan: 'chat.placeholder.acpPlan',
  },
  opencode: {
    ask: 'chat.placeholder.openCodeAsk',
    plan: 'chat.placeholder.openCodePlan',
  },
  cursor: {
    ask: 'chat.placeholder.cursorAsk',
    plan: 'chat.placeholder.cursorPlan',
  },
  dsh: {
    ask: 'chat.placeholder.deepseekAsk',
    plan: 'chat.placeholder.deepseekPlan',
  },
} as const satisfies Record<ChatProvider, { ask: string; plan: string }>

export function resolveChatInputPlaceholder(
  t: TFunction,
  options: { provider: ChatProvider; planMode: boolean; acpAgentName: string; botName?: string },
): string {
  if (options.botName) {
    return t(options.planMode ? 'chat.placeholder.botPlan' : 'chat.placeholder.botAsk', { name: options.botName })
  }
  return t(PLACEHOLDER_KEYS[options.provider][options.planMode ? 'plan' : 'ask'], { agent: options.acpAgentName })
}
