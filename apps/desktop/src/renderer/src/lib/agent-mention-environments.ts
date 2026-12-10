import { useEffect, useState } from 'react'
import type { AgentMentionEnvironment } from '@superone/shared/agent-environment-mention'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'

/**
 * Other machines and their collaborators for `@agent <env> <name>`, per pane
 * host. Listing asks every connected machine, so it loads only while the
 * portal is open and is reused for a short while.
 */

const FRESH_MS = 15_000
const cache = new Map<string, { at: number; environments: AgentMentionEnvironment[] }>()
const pending = new Map<string, Promise<AgentMentionEnvironment[]>>()

const connectionOf = (projectPath: string | null | undefined) =>
  projectPath ? parseRemoteProjectKey(projectPath)?.connectionId ?? null : null

export function loadAgentMentionEnvironments(projectPath: string | null | undefined): Promise<AgentMentionEnvironment[]> {
  const connectionId = connectionOf(projectPath)
  const key = connectionId ?? ''
  const cached = cache.get(key)
  if (cached && Date.now() - cached.at < FRESH_MS) return Promise.resolve(cached.environments)
  const inflight = pending.get(key)
  if (inflight) return inflight
  const request = window.environment.listAgentMentionEnvironments(connectionId)
    .then((environments) => {
      const list = Array.isArray(environments) ? environments : []
      cache.set(key, { at: Date.now(), environments: list })
      return list
    })
    .finally(() => pending.delete(key))
  pending.set(key, request)
  return request
}

export function clearAgentMentionEnvironmentsCache(): void {
  cache.clear()
  pending.clear()
}

export interface AgentMentionEnvironmentsState {
  environments: AgentMentionEnvironment[]
  loading: boolean
  failed: boolean
}

const IDLE: AgentMentionEnvironmentsState = { environments: [], loading: false, failed: false }

export function useAgentMentionEnvironments(projectPath: string | null, enabled: boolean): AgentMentionEnvironmentsState {
  const [state, setState] = useState<AgentMentionEnvironmentsState & { key: string | null }>({ ...IDLE, key: null })
  const key = enabled ? connectionOf(projectPath) ?? '' : null
  useEffect(() => {
    if (key === null) return
    let cancelled = false
    loadAgentMentionEnvironments(projectPath).then(
      (environments) => { if (!cancelled) setState({ environments, loading: false, failed: false, key }) },
      () => { if (!cancelled) setState((prev) => ({ ...prev, loading: false, failed: true, key })) },
    )
    return () => { cancelled = true }
  }, [key, projectPath])
  if (key === null) return IDLE
  // Before the effect runs for a new host, show it as loading rather than the last host's machines.
  return state.key === key ? state : { ...IDLE, loading: true }
}
