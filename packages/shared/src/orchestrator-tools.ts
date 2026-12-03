export const ORCHESTRATOR_DISPATCH_TOOL = 'OrchestratorDispatch'
export const ORCHESTRATOR_REPORT_TOOL = 'OrchestratorReport'

export function isOrchestratorDispatchToolName(name: string | undefined | null): boolean {
  return name === ORCHESTRATOR_DISPATCH_TOOL
}

export function isOrchestratorReportToolName(name: string | undefined | null): boolean {
  return name === ORCHESTRATOR_REPORT_TOOL
}

function parseInputObject(input: string | Record<string, unknown>): Record<string, unknown> {
  if (typeof input !== 'string') return input
  try {
    const parsed = JSON.parse(input)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export function extractOrchestratorPlan(input: string | Record<string, unknown>): string {
  const params = parseInputObject(input)
  const raw = params.plan ?? params.Plan ?? params.prompt ?? params.Prompt
  return typeof raw === 'string' ? raw.trim() : ''
}

export function extractOrchestratorReport(input: string | Record<string, unknown>): string {
  const params = parseInputObject(input)
  const raw = params.reason ?? params.Reason ?? params.report ?? params.Report ?? params.summary
  return typeof raw === 'string' ? raw.trim() : ''
}

export function orchestratorSummaryFromText(text: string, maxChars = 120): string {
  if (!text) return ''
  const lines = text.split(/\r?\n/)
  for (const rawLine of lines) {
    const cleaned = rawLine
      .trim()
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/[*_`]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!cleaned) continue
    if (/^status report:?$/i.test(cleaned)) continue
    return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1)}…` : cleaned
  }
  return ''
}

export function orchestratorTaskDisplayInput(
  input: string,
  subagentType: string,
  toolSummary?: string,
): {
  name: string
  teamName: string
  description: string
  subagentType: string
  prompt: string
  model?: string
  runInBackground: boolean
  isSwarmWorker: boolean
} {
  const params = parseInputObject(input)
  const plan = extractOrchestratorPlan(params)
  const explicitDesc = typeof params.description === 'string' ? params.description.trim() : ''
  const description = explicitDesc || orchestratorSummaryFromText(plan) || toolSummary?.trim() || ''
  return {
    name: '',
    teamName: '',
    description,
    subagentType,
    prompt: plan,
    runInBackground: false,
    isSwarmWorker: false,
  }
}
