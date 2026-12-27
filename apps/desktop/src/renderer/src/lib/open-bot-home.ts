import type { BotHomeThreadRef } from '@superone/shared/bot-management'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { switchToProjectSession } from '@/stores/chat-store/helpers/switch-to-session'

/** Leave settings and show a bot's Home Thread in the main chat. */
export async function openBotHomeThread(home: Pick<BotHomeThreadRef, 'projectPath' | 'sessionId'>): Promise<void> {
  useAppStore.getState().navigateTo('main')
  await switchToProjectSession(() => useChatStore.getState(), home.projectPath, home.sessionId)
}

/**
 * Open the bot panel and select this bot. Bot Home fills the window only after
 * `homeOnly: true`, which is the fallback when its Home Thread cannot start.
 */
export function presentBotPanel(botId: string, opts?: { homeOnly?: boolean }): void {
  const app = useAppStore.getState()
  app.navigateTo('main')
  app.setOpenRoomId(null)
  app.setCustomSidebarTab(null)
  app.setSidebarTab('sessions')
  app.setSidebarWorkspace('bots')
  app.setLastBotTarget({ kind: 'bot', botId })
  app.setViewingBotId(botId)
  app.setViewingBotLanding(null)
  app.setBotHomeOnlyId(opts?.homeOnly === true ? botId : null)
}

/** Remember the Home Thread an open is about to show, before the project changes. */
export function arriveAtBotHome(botId: string, home: { projectPath: string; sessionId: string }): void {
  const app = useAppStore.getState()
  if (app.viewingBotId !== botId) return
  app.setViewingBotLanding({ botId, projectPath: home.projectPath, sessionId: home.sessionId })
}

/** The Home Thread is on screen, so the Bot Home fallback and its error can leave. */
export function finishBotHomeArrival(botId: string): void {
  const app = useAppStore.getState()
  if (app.viewingBotId !== botId) return
  app.setBotHomeOnlyId(null)
  app.setBotHomeThreadError(botId, null)
}

/** The Home Thread did not start. Bot Home stays up and keeps the reason. */
export function noteBotHomeThreadFailure(botId: string, err: unknown): void {
  const app = useAppStore.getState()
  if (app.viewingBotId !== botId) return
  app.setBotHomeOnlyId(botId)
  app.setBotHomeThreadError(botId, err instanceof Error ? err.message : String(err))
}

export async function resolveBotHomeTarget(botId: string): Promise<{ projectPath: string; sessionId: string }> {
  const botsApi = window.app?.bots
  if (!botsApi) throw new Error('Bots API unavailable')
  if (botsApi.homeOpen) {
    const opened = await botsApi.homeOpen(botId)
    return { projectPath: opened.home.projectPath, sessionId: opened.home.homeId }
  }
  return botsApi.openHome(botId)
}

export async function openBotInWorkspace(botId: string): Promise<void> {
  const botsApi = window.app?.bots
  presentBotPanel(botId)
  if (!botsApi) return
  try {
    const home = await resolveBotHomeTarget(botId)
    arriveAtBotHome(botId, home)
    await openBotHomeThread(home)
    finishBotHomeArrival(botId)
  } catch (err) {
    noteBotHomeThreadFailure(botId, err)
  }
}
