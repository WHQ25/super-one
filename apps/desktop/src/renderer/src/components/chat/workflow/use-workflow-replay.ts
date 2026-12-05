import { useState, useEffect } from 'react'
import { replayWorkflowDag, type ReplayResult, type ReplayAgentRecord, type ChildWorkflow } from './workflow-replay'

export function useWorkflowReplay(
  script: string | undefined,
  records: ReplayAgentRecord[],
  childScripts: Map<string, ChildWorkflow>,
): ReplayResult | null {
  const [result, setResult] = useState<ReplayResult | null>(null)
  // Clear during render, not in the effect, so a later replay never starts from the last result.
  if ((!script || records.length === 0) && result !== null) setResult(null)

  useEffect(() => {
    if (!script || records.length === 0) return
    let cancelled = false
    replayWorkflowDag(script, records, childScripts)
      .then((r) => {
        if (!cancelled) setResult(r)
      })
      .catch(() => {
        if (!cancelled) setResult(null)
      })
    return () => {
      cancelled = true
    }
  }, [script, records, childScripts])

  return result
}
