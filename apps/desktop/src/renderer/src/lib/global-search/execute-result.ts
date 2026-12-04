import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { useFileTreeStore } from '@/stores/file-tree'
import { useSourceControlStore } from '@/stores/source-control'
import { openFileTab } from '@/lib/activity/activity-panel-api'
import type { GlobalSearchResultItem } from './types'

export async function executeGlobalSearchResult(item: GlobalSearchResultItem): Promise<void> {
  const app = useAppStore.getState()

  if (item.kind === 'setting') {
    app.openSettingsSection(item.tab, item.sectionId ?? null)
    return
  }

  if (item.kind === 'session-title' || item.kind === 'session-content') {
    app.setOpenRoomId(null)
    app.setSidebarWorkspace('sessions')
    app.navigateTo('main')
    await useChatStore.getState().switchToSession(item.folderPath, item.sessionId)
    return
  }

  if (item.kind === 'file') {
    app.setOpenRoomId(null)
    app.setSidebarWorkspace('sessions')
    app.navigateTo('main')
    if (app.currentFolder !== item.projectPath) {
      await app.selectProject(item.projectPath, {
        connectionId: item.connectionId,
        projectId: item.projectId,
      })
    }
    if (item.isDirectory) {
      app.setShowSidebar(true)
      app.setSidebarTab('files')
      useFileTreeStore.getState().revealPath(item.projectPath, item.path)
    } else {
      useSourceControlStore.getState().selectFile(item.path)
      openFileTab(item.path)
    }
    return
  }

  if (item.kind === 'bot') {
    const home = await window.app.bots.openHome(item.botId)
    app.setOpenRoomId(null)
    app.navigateTo('main')
    await useChatStore.getState().switchToSession(home.projectPath, home.sessionId)
    return
  }

  if (item.kind === 'bot-room') {
    app.setOpenRoomId(item.roomId)
    app.navigateTo('main')
    return
  }

  if (item.kind === 'bot-message') {
    if (item.targetKind === 'room' && item.roomId) {
      app.setOpenRoomId(item.roomId)
      app.navigateTo('main')
      return
    }
    if (item.targetKind === 'bot' && item.projectPath && item.sessionId) {
      app.setOpenRoomId(null)
      app.navigateTo('main')
      await useChatStore.getState().switchToSession(item.projectPath, item.sessionId)
    }
  }
}
