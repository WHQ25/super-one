import { create } from 'zustand'
import {
  botSessionPanelId,
  getDockApi,
  openBotHomeTab,
  openBotSessionTab,
} from '@/lib/activity/activity-panel-api'
import { setActivityPanelShown } from '@/lib/layout-actions'
import { resolveBotHomeTarget } from '@/lib/open-bot-home'
import { useChatStore } from './chat'
import { switchToProjectSession } from './chat-store/helpers/switch-to-session'

export interface MaximizedBotSessionReturn {
  botId: string
  botName: string
  homePath: string
  homeSessionId?: string
  workProjectPath: string
  workSessionId: string
  workTitle: string
}

interface BotSessionMaximizeState {
  returnTarget: MaximizedBotSessionReturn | null
  setReturnTarget: (target: MaximizedBotSessionReturn | null) => void
}

export const useBotSessionMaximizeStore = create<BotSessionMaximizeState>((set) => ({
  returnTarget: null,
  setReturnTarget: (returnTarget) => set({ returnTarget }),
}))

export async function maximizeBotWorkSession(target: MaximizedBotSessionReturn): Promise<void> {
  useBotSessionMaximizeStore.getState().setReturnTarget(target)
  getDockApi()?.panels.find((p) => p.id === botSessionPanelId(target.workSessionId))?.api.close()
  setActivityPanelShown(false)
  await switchToProjectSession(() => useChatStore.getState(), target.workProjectPath, target.workSessionId)
}

export async function restoreFromMaximizedBotSession(): Promise<void> {
  const target = useBotSessionMaximizeStore.getState().returnTarget
  if (!target) return
  useBotSessionMaximizeStore.getState().setReturnTarget(null)
  if (window.app?.bots?.homeOpen) {
    const home = await resolveBotHomeTarget(target.botId)
    await switchToProjectSession(() => useChatStore.getState(), home.projectPath, home.sessionId)
  } else if (target.homeSessionId) {
    await switchToProjectSession(() => useChatStore.getState(), target.homePath, target.homeSessionId)
  } else {
    const home = await window.app.bots.openHome(target.botId)
    await switchToProjectSession(() => useChatStore.getState(), home.projectPath, home.sessionId)
  }
  openBotHomeTab(target.botId, target.botName, { reveal: true, activate: false })
  openBotSessionTab(target.workProjectPath, target.workSessionId, target.workTitle, { reveal: true, activate: true })
  setActivityPanelShown(true)
}
