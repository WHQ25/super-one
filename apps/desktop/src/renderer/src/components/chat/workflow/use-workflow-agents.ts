import { useState, useEffect, useEffectEvent } from 'react'
import type { WorkflowAgentRow } from '@superone/shared/agent-types'
import type { WorkflowNormalizedAgent } from '@superone/chat-view/presenters/workflow-utils'
import { listWorkflowAgents, useWorkflowSessionRef } from './workflow-artifacts'

export type WorkflowAgentInfo = WorkflowNormalizedAgent

const NO_AGENTS: WorkflowAgentInfo[] = []

export function useWorkflowAgents(transcriptDir: string | undefined, enabled: boolean, refreshKey?: unknown): WorkflowAgentInfo[] {
  const [loaded, setLoaded] = useState<{ dir: string; agents: WorkflowAgentInfo[] } | null>(null)
  const session = useWorkflowSessionRef()
  const active = enabled && !!transcriptDir
  // Clear during render, not in the effect, so a re-enabled panel never shows the last list.
  if (!active && loaded) setLoaded(null)
  // The effect re-runs per refresh, not per list; it reads the rows shown for this run.
  const readHeld = useEffectEvent(() => (loaded && loaded.dir === transcriptDir ? loaded.agents : NO_AGENTS))

  useEffect(() => {
    if (!enabled || !transcriptDir) return
    let cancelled = false
    // A poll the host did not answer keeps the rows already shown for this run.
    void listWorkflowAgents(session, transcriptDir, readHeld()).then((agents) => {
      if (!cancelled && agents) setLoaded({ dir: transcriptDir, agents })
    })
    return () => { cancelled = true }
  }, [transcriptDir, enabled, refreshKey, session])

  return loaded && loaded.dir === transcriptDir ? loaded.agents : NO_AGENTS
}

export function mergeLiveWorkflowAgents(
  diskAgents: WorkflowAgentInfo[],
  liveRows: WorkflowAgentRow[] | undefined,
): WorkflowAgentInfo[] {
  if (!liveRows?.length) return diskAgents
  if (diskAgents.length === 0) {
    return liveRows.map((a, i) => ({
      agentId: a.agentId ?? `live-${a.label}-${i}`,
      jsonlPath: '',
      label: a.label,
      toolCount: a.toolCount,
      tokens: a.tokens,
      phase: a.phase,
      state: a.state,
    }))
  }
  return diskAgents.map((a) => {
    const live = liveRows.find((r) => (r.agentId && r.agentId === a.agentId) || r.label === a.label)
    if (!live) return a
    return {
      ...a,
      phase: a.phase ?? live.phase,
      state: live.state ?? a.state,
      tokens: a.tokens ?? live.tokens,
      toolCount: a.toolCount || live.toolCount,
    }
  })
}
