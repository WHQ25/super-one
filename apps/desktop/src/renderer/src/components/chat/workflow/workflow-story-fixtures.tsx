import { useEffect } from 'react'
import { useChatStore } from '@/stores/chat'
import { mockIpc } from '../../../../../../.storybook/mock-ipc'

/** The session host's answers for a run's files (`session.workflowAgents`, `session.workflowScript`). */
export function mockWorkflowFiles(files: { agents?: unknown[]; script?: (path: string) => string | null }): void {
  mockIpc('environment', 'callSession', async (_connectionId: unknown, _sessionId: unknown, method: unknown, input: unknown) => {
    if (method === 'session.workflowAgents') return files.agents ?? []
    if (method === 'session.workflowScript') return files.script?.((input as { path: string }).path) ?? null
    return null
  })
}

export interface SeedTaskProgressValue {
  completed: boolean
  status?: 'completed' | 'failed' | 'stopped'
  description: string
  lastToolName?: string
  toolUses: number
  totalTokens: number
  durationMs?: number
  workflowAgents?: Array<{ agentId?: string; label: string; toolCount: number; state?: string; phase?: string }>
}

/** Seed `taskProgress[toolUseId]` on the active story session so workflow blocks see live progress. */
export function SeedTaskProgress({
  toolUseId,
  progress,
}: {
  toolUseId: string
  progress: SeedTaskProgressValue | null
}) {
  useEffect(() => {
    const apply = (): void => {
      useChatStore.setState((s) => {
        const projectId = s.activeProject
        if (!projectId) return s
        const project = s.projectSessions[projectId]
        if (!project) return s
        const sid = project._activeSessionId
        if (!sid) return s
        const session = project._sessions[sid]
        if (!session) return s
        const taskProgress = { ...session.taskProgress }
        if (progress) taskProgress[toolUseId] = progress as never
        else delete taskProgress[toolUseId]
        return {
          projectSessions: {
            ...s.projectSessions,
            [projectId]: {
              ...project,
              _sessions: { ...project._sessions, [sid]: { ...session, taskProgress } },
            },
          },
        }
      })
    }
    apply()
    const t = setTimeout(apply, 0)
    return () => clearTimeout(t)
  }, [toolUseId, progress])
  return null
}
