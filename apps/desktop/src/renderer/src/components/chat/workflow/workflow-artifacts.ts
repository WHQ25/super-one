import { useMemo } from 'react'
import { workflowAgentSettled, type WorkflowAgentRecord } from '@superone/shared/environment/session-operations'
import { callSession } from '@/lib/session-client'
import { useChatStore } from '@/stores/chat'
import { useSessionScope } from '@/stores/chat-store/session-scope'

/**
 * A workflow run's files live on the host that ran the session. These reads go
 * to that host through the session's environment, so a run on a remote node
 * shows the same agents and script as a local one. A host that does not serve
 * them (an older node) reads as empty.
 */
export interface WorkflowSessionRef {
  projectPath: string
  sessionId: string
}

/** The session a workflow card belongs to: its pane's, else the active one. */
export function useWorkflowSessionRef(): WorkflowSessionRef | null {
  const scope = useSessionScope()
  const activeProject = useChatStore((s) => s.activeProject ?? null)
  const projectPath = scope?.projectPath ?? activeProject
  const activeSessionId = useChatStore((s) => (projectPath ? s.projectSessions?.[projectPath]?._activeSessionId : undefined) ?? null)
  const sessionId = scope?.sessionId ?? activeSessionId
  return useMemo(() => (projectPath && sessionId ? { projectPath, sessionId } : null), [projectPath, sessionId])
}

/**
 * A run's agents. `held` is the list already shown for this run: its finished
 * agents are not sent again, and their prompt and result are kept from it.
 * Null when the host did not answer, so a failed poll does not read as a run without agents.
 */
export async function listWorkflowAgents(
  ref: WorkflowSessionRef | null,
  transcriptDir: string,
  held: readonly WorkflowAgentRecord[] = [],
): Promise<WorkflowAgentRecord[] | null> {
  if (!ref) return null
  const have = held.filter(workflowAgentSettled).map((agent) => agent.agentId)
  const agents = await callSession(ref.projectPath, ref.sessionId, 'session.workflowAgents', {
    transcriptDir, ...(have.length > 0 ? { have } : {}),
  }).catch(() => null)
  if (!Array.isArray(agents)) return null
  const heldById = new Map(held.map((agent) => [agent.agentId, agent]))
  return agents.map(({ bodyOmitted, ...row }) => (bodyOmitted ? { ...heldById.get(row.agentId), ...row } : row))
}

export async function readWorkflowScript(ref: WorkflowSessionRef | null, path: string): Promise<string | null> {
  if (!ref) return null
  const source = await callSession(ref.projectPath, ref.sessionId, 'session.workflowScript', { path }).catch(() => null)
  return typeof source === 'string' ? source : null
}
