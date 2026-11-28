import type { BotHomeThreadRef } from '@superone/shared/bot-management'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { switchToProjectSession } from '@/stores/chat-store/helpers/switch-to-session'

/** Leave settings and show a bot's Home Thread in the main chat. */
export async function openBotHomeThread(home: Pick<BotHomeThreadRef, 'projectPath' | 'sessionId'>): Promise<void> {
  useAppStore.getState().navigateTo('main')
  await switchToProjectSession(() => useChatStore.getState(), home.projectPath, home.sessionId)
}
