import type { BotHomeThreadRef } from '@superone/shared/bot-management'
import { toast } from 'sonner'
import { i18n } from '@/i18n'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { switchToProjectSession } from '@/stores/chat-store/helpers/switch-to-session'

/** Leave settings and show a bot's Home Thread in the main chat. */
export async function openBotHomeThread(home: Pick<BotHomeThreadRef, 'projectPath' | 'sessionId'>): Promise<void> {
  useAppStore.getState().navigateTo('main')
  await switchToProjectSession(() => useChatStore.getState(), home.projectPath, home.sessionId)
}

export async function openBotInWorkspace(botId: string): Promise<void> {
  const openHome = window.app?.bots?.openHome
  if (!openHome) return
  try {
    const home = await openHome(botId)
    const app = useAppStore.getState()
    app.setOpenRoomId(null)
    app.setCustomSidebarTab(null)
    app.setSidebarTab('sessions')
    app.setSidebarWorkspace('bots')
    app.setLastBotTarget({ kind: 'bot', botId })
    await openBotHomeThread(home)
  } catch (err) {
    toast.error(i18n.t('bots.row.openFailed', { error: err instanceof Error ? err.message : String(err) }))
  }
}
