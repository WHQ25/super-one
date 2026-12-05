import { useState, useEffect } from 'react'

export interface WorkflowOutputEnvelope {
  summary?: string
  agentCount?: number
  logs: string[]
  result?: unknown
}

export function useWorkflowOutput(outputFile: string | undefined, enabled: boolean): WorkflowOutputEnvelope | null {
  const [output, setOutput] = useState<WorkflowOutputEnvelope | null>(null)
  // Clear during render, not in the effect, so a re-enabled panel never shows the last output.
  if ((!enabled || !outputFile) && output !== null) setOutput(null)

  useEffect(() => {
    if (!enabled || !outputFile) return
    let cancelled = false
    Promise.resolve(window.app.readWorkflowOutput?.(outputFile)).then((o) => {
      if (!cancelled) setOutput(o ?? null)
    }).catch(() => {
      if (!cancelled) setOutput(null)
    })
    return () => { cancelled = true }
  }, [outputFile, enabled])

  return output
}
