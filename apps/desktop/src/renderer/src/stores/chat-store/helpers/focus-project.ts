import { isAcpProtocolHarness } from '@superone/shared/acp-brand'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { logWorktreeWrite } from '@superone/shared/session-worktree-log'
import { useAppStore } from '../../app'
import { createDefaultPerSessionState, createDefaultProjectState } from '../defaults'
import { isRemoteSession } from '../index'
import type { ChatStore, PerSessionState } from '../types'
import {
  prepareRemoteSessionStub,
  restoreColdLocalSession,
  type ColdSessionRestoreResult,
} from './cold-session-restore'
import {
  captureOpenDraft,
  commitCarriedDraftMaps,
  computeCarriedDraftSessions,
  promoteDraftIfUnsent,
} from './draft-promote'
import { hydrateAcpCatalogForSession } from './harness-selection'
import { ChatStoreSet, _isBusyStatus, _parkActiveSession } from './lifecycle'
import {
  _getSessionCwd,
  _getSessionWorktreePath,
  _hydrateSessionState,
  _mergeHydratedSessionState,
} from './persistence'
import { applyCachedCodexPermissionPreset } from './prefs-cache'
import { isUnsentSession } from './session-liveness'
import { botIdFromHomeSessionId, ensureBotHomeStub } from './bot-home-session'
import { triggerPrewarm } from './store-helpers'

let focusProjectGeneration = 0

export async function focusProjectImpl(
  set: ChatStoreSet,
  get: () => ChatStore,
  projectPath: string,
  opts?: { carryOpenDraft?: boolean; targetSessionId?: string },
): Promise<void> {
  const focusGen = ++focusProjectGeneration
  const currentProject = get().activeProject
  const targetSessionId = opts?.targetSessionId
  const allowCarry = opts?.carryOpenDraft === true && !targetSessionId
  const carried =
    allowCarry && currentProject && currentProject !== projectPath
      ? captureOpenDraft(
          get(),
          currentProject,
          get().projectSessions[currentProject]?._activeSessionId ?? null,
        )
      : null

  if (currentProject && currentProject !== projectPath) {
    const project = get().projectSessions[currentProject]
    if (project) {
      const outgoingSid = project._activeSessionId
      if (!carried) {
        void promoteDraftIfUnsent(get(), currentProject, outgoingSid)
      }
      const activeSession = outgoingSid ? project._sessions[outgoingSid] : null
      const outgoingIsBotHome = Boolean(botIdFromHomeSessionId(outgoingSid))
      const isRemote = isRemoteSession(get(), currentProject, outgoingSid) || Boolean(parseRemoteProjectKey(currentProject))
      if ((activeSession && (_isBusyStatus(activeSession.status) || activeSession.awaitingAssistantReply)) && !isRemote && !outgoingIsBotHome) {
        await _parkActiveSession(currentProject, outgoingSid)
        if (focusGen !== focusProjectGeneration) return
      }
      if (outgoingSid && !outgoingIsBotHome) {
        if (!project._sessions[outgoingSid]) {
          set((s) => {
            const proj = s.projectSessions[currentProject]
            if (!proj || proj._sessions[outgoingSid]) return {}
            const stub = applyCachedCodexPermissionPreset(currentProject, createDefaultPerSessionState())
            stub.cwd = currentProject
            return {
              projectSessions: {
                ...s.projectSessions,
                [currentProject]: { ...proj, _sessions: { ...proj._sessions, [outgoingSid]: stub } },
              },
            }
          })
          _hydrateSessionState(set, currentProject, outgoingSid)
        } else if (!project._sessions[outgoingSid]._historyHydrated) {
          _hydrateSessionState(set, currentProject, outgoingSid)
        }
        set({ _previousFocusedSession: { projectPath: currentProject, sessionId: outgoingSid } })
      }
    }
  }

  const isRemoteTarget = Boolean(parseRemoteProjectKey(projectPath))
  const targetIsBotHome = Boolean(botIdFromHomeSessionId(targetSessionId))
  let coldRestored: ColdSessionRestoreResult | null = null
  if (targetSessionId && !isRemoteTarget && !targetIsBotHome && !get().projectSessions[projectPath]?._sessions[targetSessionId]) {
    coldRestored = await restoreColdLocalSession(get, projectPath, targetSessionId)
    if (focusGen !== focusProjectGeneration) return
  }

  let carriedToSid = ''
  set((s) => {
    const updates: Partial<ChatStore> = { activeProject: projectPath }
    let nextProjectSessions = s.projectSessions
    if (carried) {
      const carriedResult = computeCarriedDraftSessions(nextProjectSessions, projectPath, carried)
      nextProjectSessions = carriedResult.projectSessions
      carriedToSid = carriedResult.toSessionId
    }
    const project = nextProjectSessions[projectPath] ?? (targetSessionId ? createDefaultProjectState() : undefined)
    if (project) {
      let { unseenCompletedSessions } = project
      const activeSid = targetSessionId ?? project._activeSessionId
      let nextSessions = project._sessions
      if (targetSessionId && targetIsBotHome) {
        const stub = ensureBotHomeStub(project, projectPath, targetSessionId, s)
        nextSessions = { ...project._sessions, [targetSessionId]: stub }
      } else if (targetSessionId && isRemoteTarget) {
        const stub = prepareRemoteSessionStub(project, targetSessionId)
        nextSessions = { ...project._sessions, [targetSessionId]: stub }
      } else if (targetSessionId && coldRestored) {
        const existing = project._sessions[targetSessionId]
        const merged: PerSessionState = existing
          ? _mergeHydratedSessionState(existing, coldRestored.restoredSession)
          : coldRestored.restoredSession
        nextSessions = { ...project._sessions, [targetSessionId]: merged }
      } else {
        const nextSession = activeSid ? project._sessions[activeSid] : undefined
        if (nextSession && isUnsentSession(nextSession)) {
          logWorktreeWrite('focusProject.cwd', {
            projectPath,
            sessionId: activeSid,
            before: nextSession.cwd,
            after: _getSessionCwd(projectPath, nextSession),
            unsent: true,
          })
        }
        if (activeSid && nextSession) {
          nextSessions = {
            ...project._sessions,
            [activeSid]: { ...nextSession, cwd: _getSessionCwd(projectPath, nextSession) },
          }
        }
      }
      if (activeSid && unseenCompletedSessions.has(activeSid)) {
        unseenCompletedSessions = new Set(unseenCompletedSessions)
        unseenCompletedSessions.delete(activeSid)
      }
      updates.projectSessions = {
        ...nextProjectSessions,
        [projectPath]: {
          ...project,
          ...(targetSessionId ? { _activeSessionId: targetSessionId } : {}),
          _sessions: nextSessions,
          hasUnseenActivity: false,
          unseenCompletedSessions,
        },
      }
    } else if (nextProjectSessions !== s.projectSessions) {
      updates.projectSessions = nextProjectSessions
    }
    return updates
  })

  if (carried) {
    commitCarriedDraftMaps(carried, carriedToSid)
    if (carriedToSid) {
      void import('@/stores/mosaic').then(({ useMosaicStore }) => {
        useMosaicStore.getState().focusOrReplaceFocused(projectPath, carriedToSid)
      })
    }
  }
  const focusedSid = get().projectSessions[projectPath]?._activeSessionId
  if (focusedSid) {
    hydrateAcpCatalogForSession(set, get, projectPath, focusedSid)
  }
  const focusedSession = focusedSid ? get().projectSessions[projectPath]?._sessions[focusedSid] : null
  const focusedWorktree = _getSessionWorktreePath(focusedSession)
  logWorktreeWrite('focusProject.setActiveWorktree', {
    projectPath,
    sessionId: focusedSid ?? null,
    before: useAppStore.getState().getWorktreeState(projectPath).activePath,
    after: focusedWorktree,
    unsent: isUnsentSession(focusedSession ?? undefined),
  })
  useAppStore.getState().setActiveWorktree(projectPath, focusedWorktree)
  if (coldRestored && isAcpProtocolHarness(coldRestored.restoredProvider)) {
    triggerPrewarm(get(), projectPath)
  }
  if (focusedSid && !targetSessionId) {
    if (focusedSession?.hostSessionOwned) {
      const { followRemoteSessionEvents } = await import('@/lib/remote-session-ops')
      followRemoteSessionEvents(projectPath, focusedSid, focusedSession)
    }
    try {
      await window.agent.activateSession(projectPath, focusedSid, _getSessionCwd(projectPath, focusedSession ?? undefined))
    } catch (err) {
      console.warn('[chat] activateSession failed:', err)
    }
  }
  const switchedProject = get().projectSessions[projectPath]
  const switchedSid = switchedProject?._activeSessionId
  const switchedSession = switchedSid ? switchedProject?._sessions[switchedSid] : undefined
  const isCodexActive = (switchedSession?.sessionProvider ?? switchedSession?.preferredProvider) === 'codex'
  if (isCodexActive && switchedProject && switchedProject._codexSkills.length === 0 && !switchedProject._codexSkillsLoading) {
    void get().refreshCodexSkills(projectPath)
  }
  const isCursorActive = (switchedSession?.sessionProvider ?? switchedSession?.preferredProvider) === 'cursor'
  if (isCursorActive && switchedProject && !switchedProject._cursorSlashItemsLoading) {
    void get().refreshCursorSlashItems(projectPath)
  }
  if (isRemoteTarget) {
    void Promise.all([
      get().refreshCodexModels(false),
      get().refreshClaudeResources(false),
    ])
  }
}
