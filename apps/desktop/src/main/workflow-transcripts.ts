import { readFile } from 'node:fs/promises'

export { listWorkflowAgentsSync } from '@superone/runtime/stream/delivery/workflow-agents'
export {
  deriveAntigravityBrainRootFromLogPath,
  extractAntigravityPrompt,
  resolveAntigravityWorkflowAgentTranscripts,
  summarizeAntigravityAgentTranscript,
  type WorkflowAgentTranscriptSummary,
} from '@superone/acp/antigravity-workflow-transcripts'

export interface WorkflowOutputEnvelope {
  summary?: string
  agentCount?: number
  logs: string[]
  result?: unknown
}

export async function readWorkflowOutput(filePath: string): Promise<WorkflowOutputEnvelope | null> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch {
    return null
  }
  try {
    const o = JSON.parse(raw) as Record<string, unknown>
    if (!o || typeof o !== 'object') return null
    const logs = Array.isArray(o.logs)
      ? o.logs.map((l) => (typeof l === 'string' ? l : (l as { message?: string })?.message ?? JSON.stringify(l)))
      : []
    return {
      summary: typeof o.summary === 'string' ? o.summary : undefined,
      agentCount: typeof o.agentCount === 'number' ? o.agentCount : undefined,
      logs,
      result: o.result,
    }
  } catch {
    return null
  }
}
