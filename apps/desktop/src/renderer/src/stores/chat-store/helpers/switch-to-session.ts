import { useAppStore } from '@/stores/app'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import type { ChatStore } from '../types'
import { hasCachedFirstSend } from './session-liveness'

type NavigationState = Pick<ChatStore, 'activeProject' | 'projectSessions' | 'switchSession'>

/** Project keys identify their host independently of the sidebar's selection. */
export async function switchToProjectSession(get: () => NavigationState, projectPath: string, sessionId: string, projectId?: string): Promise<void> {
  const state = get()
  if (projectPath === state.activeProject) {
    if (sessionId === state.projectSessions[projectPath]?._activeSessionId) return
    await state.switchSession(sessionId, 'switchToSession')
    return
  }
  // Keep the sidebar and main chat in sync, including remote → local return.
  const connectionId = parseRemoteProjectKey(projectPath)?.connectionId ?? 'local'
  const cached = state.projectSessions[projectPath]?._sessions?.[sessionId]
  await useAppStore.getState().selectProject(projectPath, {
    connectionId,
    targetSessionId: sessionId,
    ...(projectId ? { projectId } : {}),
    ...(connectionId !== 'local' && hasCachedFirstSend(cached) ? { useCachedProject: true } : {}),
  })
  const fresh = get()
  if (fresh.activeProject !== projectPath) throw new Error('Session project could not be opened')
  await fresh.switchSession(sessionId, 'switchToSession')
}
