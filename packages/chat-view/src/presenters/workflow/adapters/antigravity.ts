import { extractJsonStringValue } from '@superone/shared/partial-json'
import {
  extractPythonPhaseTitles,
  extractWorkflowScript,
  extractWorkflowScriptPath,
  parseJsonObject,
  parseWorkflowScript,
  strField,
  stripFileUri,
} from '../helpers'
import { looksLikePythonWorkflow } from '../script-language'
import { parseAntigravityWorkflowLog } from '@superone/shared/workflow-log'
import type {
  WorkflowHarnessAdapter,
  WorkflowLaunchInfo,
  WorkflowParsedInput,
  WorkflowParsedLog,
} from '../types'

export { parseAntigravityWorkflowLog }

const TASK_ID_RE = /\btask id:\s*(\S+)/i
const TASK_LOGS_RE = /(?:^|\r?\n)Task logs are available at:\s*([^\r\n]+)/i
const BG_ACK_RE = /Tool is running as a background task with task id:/i

function parseAntigravityInput(input: string): WorkflowParsedInput {
  const script = extractWorkflowScript(input)
  const scriptPath = extractWorkflowScriptPath(input)
  const obj = parseJsonObject(input)
  const name = (obj ? strField(obj, 'Name', 'name') : extractJsonStringValue(input, 'name') ?? undefined) ?? ''
  const description = (
    obj
      ? strField(obj, 'Description', 'description')
      : extractJsonStringValue(input, 'Description') ?? extractJsonStringValue(input, 'description') ?? undefined
  ) ?? ''
  if (script) {
    const parsed = parseWorkflowScript(script)
    const phases = parsed.phases.length > 0 ? parsed.phases : extractPythonPhaseTitles(script)
    return {
      name: parsed.name || name,
      description: parsed.description || description,
      script,
      scriptPath,
      phases,
    }
  }
  return { name, description, script, scriptPath, phases: [] }
}

function parseAntigravityLaunch(summary?: string): WorkflowLaunchInfo {
  if (!summary) return {}
  const taskId = summary.match(TASK_ID_RE)?.[1]
  const rawLog = summary.match(TASK_LOGS_RE)?.[1]
  const logPath = rawLog ? stripFileUri(rawLog) : undefined
  const isBackgroundLaunchAck = BG_ACK_RE.test(summary)
  if (!taskId && !logPath && !isBackgroundLaunchAck) return {}
  return {
    harness: 'antigravity',
    taskId,
    logPath,
    ...(isBackgroundLaunchAck ? { isBackgroundLaunchAck: true } : {}),
  }
}

export const antigravityWorkflowAdapter: WorkflowHarnessAdapter = {
  id: 'antigravity',
  defaultLanguage: 'python',
  supportsJsReplay: false,
  supportsStaticGraph: true,
  usesAuthoritativeAgentJsonl: () => false,
  matches(input: string, summary?: string): boolean {
    if (summary) {
      if (TASK_LOGS_RE.test(summary) || BG_ACK_RE.test(summary)) return true
      if (/(?:^|\n)-\s+\[(?:phase|agent:)/i.test(summary)) return true
    }
    const obj = parseJsonObject(input)
    if (obj && ('Script' in obj || 'ScriptPath' in obj || 'Description' in obj || 'WaitMsBeforeAsync' in obj)) {
      return true
    }
    if (!obj && /"(?:Script|ScriptPath|Description|WaitMsBeforeAsync)"\s*:/.test(input)) {
      return true
    }
    const scriptPath = extractWorkflowScriptPath(input)
    if (scriptPath?.toLowerCase().endsWith('.py')) return true
    const script = extractWorkflowScript(input)
    return Boolean(script && looksLikePythonWorkflow(script))
  },
  parseInput: parseAntigravityInput,
  parseLaunch: parseAntigravityLaunch,
  resolveScriptCandidates({ scriptPath }): string[] {
    return scriptPath ? [scriptPath] : []
  },
  parseInlineResult(summary?: string): WorkflowParsedLog | null {
    if (!summary || BG_ACK_RE.test(summary)) return null
    return parseAntigravityWorkflowLog(summary)
  },
  parseLogFile: parseAntigravityWorkflowLog,
}
