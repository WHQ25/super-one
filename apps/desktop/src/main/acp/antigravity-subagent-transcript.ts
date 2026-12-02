import { cleanAntigravityStepContent } from '@superone/shared/antigravity-chunks'
import { normalizeTranscriptTool } from '@superone/shared/tool-ui'
import {
  parseAntigravityTranscriptRecords,
  stripAntigravityFileUri,
  summarizeAntigravityTranscriptToolCall,
  unwrapAntigravityTranscriptArgs,
} from './antigravity-background-task-transcript'

export * from './antigravity-background-task-transcript'

const STEP_TIMESTAMP_HEADER_RE = /^(?:Created At:\s*[^\r\n]+\r?\n(?:Completed At:\s*[^\r\n]+\r?\n)?|Completed At:\s*[^\r\n]+\r?\n)/
const GENERATED_IMAGE_SAVED_RE = /Generated image is saved at\s+([^\r\n]+?)\.?\s*$/i

export interface SpawnedSubagentRef {
  conversationId: string
  outputFile: string
  stepIndex: number
  createdAtMs?: number
  killedAtStepIndex?: number
  failedAtStepIndex?: number
  errorMessage?: string
  swarmName?: string
}

export interface ParentSubagentTranscriptState {
  spawned: SpawnedSubagentRef[]
  killedAllAtStepIndex?: number
  killedSwarmNames: ReadonlySet<string>
}

export interface ParsedAntigravitySubagentTranscript {
  totalTokens: number
  inputTokens: number
  outputTokens: number
  toolUses: number
  durationMs: number
  toolEntries: Array<{ toolName: string; description: string }>
  lastToolName?: string
  summary?: string
  resultText?: string
  savedImagePaths: string[]
  completed: boolean
  failed: boolean
}

function firstNonEmptyLine(text: string | undefined): string | undefined {
  if (typeof text !== 'string') return undefined
  const line = text.trim().split(/\r?\n/, 1)[0]?.trim()
  return line ? line.slice(0, 160) : undefined
}

const CREATED_SUBAGENTS_MARKERS = [
  'Created the following subagents:',
  'Created the following subagent:',
] as const

const KILLED_SUBAGENTS_OUTPUT_RE = /Successfully killed\s+\d+\s+subagent/i
const NO_ACTIVE_SUBAGENTS_TO_KILL_RE = /No active subagents to kill/i
const SUBAGENT_LIST_HEADER_RE = /You have\s+\d+\s+active subagent\(s\):/i
const SYSTEM_MESSAGE_WRAPPER_RE = /<SYSTEM_MESSAGE>([\s\S]*?)<\/SYSTEM_MESSAGE>/i
const SYSTEM_MESSAGE_CLOSE_TAG_RE = /\r?\n?<\/SYSTEM_MESSAGE>\s*$/
const SYSTEM_MESSAGE_SENDER_RE = /\bsender=([^\s\r\n<]+)/
const SUBAGENT_SYSTEM_ERROR_RE =
  /The subagent\b[^\r\n]*?\bwith id "([^"]+)" encountered an error(?:[^:\r\n]*:\s*([\s\S]*))?/i
const RECOVERED_SUBAGENT_LIST_STATES = new Set(['running', 'idle', 'completed', 'waiting'])

function normalizeSubagentErrorMessage(text: string | undefined): string | undefined {
  if (typeof text !== 'string') return undefined
  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized ? normalized.slice(0, 400) : undefined
}

function clearSubagentFailure(ref: SpawnedSubagentRef, stepIndex: number): void {
  if (ref.failedAtStepIndex !== undefined && stepIndex > ref.failedAtStepIndex) {
    delete ref.failedAtStepIndex
    delete ref.errorMessage
  }
}

function parseParentSystemMessageSegments(content: string): string[] {
  const wrapperMatch = SYSTEM_MESSAGE_WRAPPER_RE.exec(content)
  const body = (wrapperMatch ? wrapperMatch[1] : content).replace(SYSTEM_MESSAGE_CLOSE_TAG_RE, '').trim()
  if (!body) return []
  return body.includes('[Message]')
    ? body.split(/(?:^|\r?\n)(?=\[Message\]\s+)/).map((s) => s.trim()).filter(Boolean)
    : [body]
}

function isManageSubagentsListCall(rawName: string, args: Record<string, unknown>): boolean {
  if (rawName !== 'manage_subagents' && rawName !== 'ManageSubagents') return false
  const rawAction = typeof args.Action === 'string' ? args.Action : typeof args.action === 'string' ? args.action : ''
  return rawAction.trim().toLowerCase() === 'list'
}

function parseManageSubagentsListEntries(content: string): Array<Record<string, unknown>> {
  const headerMatch = SUBAGENT_LIST_HEADER_RE.exec(content)
  const slice = headerMatch ? content.slice(headerMatch.index + headerMatch[0].length) : content
  const firstBracket = slice.indexOf('[')
  const endBracket = slice.lastIndexOf(']')
  if (firstBracket < 0 || endBracket <= firstBracket) return []
  try {
    const parsed = JSON.parse(slice.slice(firstBracket, endBracket + 1)) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === 'object' && !Array.isArray(item)),
    )
  } catch {
    return []
  }
}

function parseStringListArg(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim())
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (Array.isArray(parsed)) {
          return parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim())
        }
      } catch {
        return []
      }
    }
  }
  return []
}

function pickSubagentKillAction(
  rawName: string,
  args: Record<string, unknown>,
):
  | { kind: 'manage_subagents'; action: 'kill' | 'kill_all'; conversationIds: string[] }
  | { kind: 'swarm_kill'; name: string }
  | null {
  const rawAction = typeof args.Action === 'string' ? args.Action : typeof args.action === 'string' ? args.action : ''
  const action = rawAction.trim().toLowerCase()
  if (rawName === 'swarm') {
    const rawWorker = typeof args.name === 'string' ? args.name : typeof args.Name === 'string' ? args.Name : ''
    const name = rawWorker.trim()
    return action === 'kill' && name ? { kind: 'swarm_kill', name } : null
  }
  if (rawName !== 'manage_subagents' && rawName !== 'ManageSubagents') return null
  if (action !== 'kill' && action !== 'kill_all') return null
  const conversationIds = parseStringListArg(args.ConversationIds ?? args.conversationIds ?? args.conversation_ids)
  return { kind: 'manage_subagents', action, conversationIds }
}

export function extractParentSubagentTranscriptState(raw: string): ParentSubagentTranscriptState {
  const spawned: SpawnedSubagentRef[] = []
  const byId = new Map<string, SpawnedSubagentRef>()
  const killedSwarmNames = new Set<string>()
  let killedAllAtStepIndex: number | undefined
  const records = parseAntigravityTranscriptRecords(raw)
  let pendingPlannerCalls: Array<{ rawName: string; args: Record<string, unknown> }> = []
  let pendingCallIdx = 0

  for (const { stepIndex, rec } of records) {
    if (rec.type === 'PLANNER_RESPONSE') {
      const rawCalls = Array.isArray(rec.tool_calls) ? rec.tool_calls : []
      pendingPlannerCalls = []
      for (const tc of rawCalls) {
        if (!tc || typeof tc !== 'object') continue
        const tcObj = tc as Record<string, unknown>
        const rawName = typeof tcObj.name === 'string' && tcObj.name ? tcObj.name : 'tool'
        const args = unwrapAntigravityTranscriptArgs(tcObj.args)
        pendingPlannerCalls.push({ rawName, args })
      }
      pendingCallIdx = 0
      continue
    }

    const matchedCall = rec.type === 'GENERIC' ? pendingPlannerCalls[pendingCallIdx] : undefined
    if (rec.type === 'GENERIC' && pendingCallIdx < pendingPlannerCalls.length) {
      pendingCallIdx += 1
    }

    const content = typeof rec.content === 'string' ? rec.content : ''
    if (rec.type === 'SYSTEM_MESSAGE') {
      for (const segment of parseParentSystemMessageSegments(content)) {
        const sender = SYSTEM_MESSAGE_SENDER_RE.exec(segment)?.[1]?.trim() ?? ''
        if (sender.toLowerCase() === 'system') {
          const errMatch = SUBAGENT_SYSTEM_ERROR_RE.exec(segment)
          const failedId = errMatch?.[1]?.trim() ?? ''
          const existing = failedId ? byId.get(failedId) : undefined
          if (existing && stepIndex >= existing.stepIndex) {
            existing.failedAtStepIndex = stepIndex
            const errMsg = normalizeSubagentErrorMessage(errMatch?.[2]) ?? normalizeSubagentErrorMessage(errMatch?.[0])
            if (errMsg) existing.errorMessage = errMsg
          }
        } else if (sender) {
          const existing = byId.get(sender)
          if (existing) clearSubagentFailure(existing, stepIndex)
        }
      }
      continue
    }

    if (rec.type === 'GENERIC' && rec.status !== 'ERROR' && matchedCall) {
      const killSpec = pickSubagentKillAction(matchedCall.rawName, matchedCall.args)
      if (killSpec?.kind === 'swarm_kill') {
        killedSwarmNames.add(killSpec.name)
      } else if (killSpec?.kind === 'manage_subagents') {
        const matchedKilled = KILLED_SUBAGENTS_OUTPUT_RE.test(content)
        const matchedNoneActive = NO_ACTIVE_SUBAGENTS_TO_KILL_RE.test(content)
        if (killSpec.action === 'kill_all' && (matchedKilled || matchedNoneActive)) {
          killedAllAtStepIndex = stepIndex
          for (const existing of spawned) {
            existing.killedAtStepIndex ??= stepIndex
          }
        } else if (killSpec.action === 'kill' && (matchedKilled || matchedNoneActive)) {
          for (const id of killSpec.conversationIds) {
            const existing = byId.get(id)
            if (existing) existing.killedAtStepIndex ??= stepIndex
          }
        }
      } else if (matchedCall.rawName === 'send_message' || matchedCall.rawName === 'SendMessage') {
        const recipient =
          typeof matchedCall.args.Recipient === 'string'
            ? matchedCall.args.Recipient.trim()
            : typeof matchedCall.args.recipient === 'string'
              ? matchedCall.args.recipient.trim()
              : ''
        const existing = recipient ? byId.get(recipient) : undefined
        if (existing) clearSubagentFailure(existing, stepIndex)
      }
    }

    if (
      rec.type === 'GENERIC' &&
      rec.status !== 'ERROR' &&
      ((matchedCall && isManageSubagentsListCall(matchedCall.rawName, matchedCall.args)) ||
        (!matchedCall && SUBAGENT_LIST_HEADER_RE.test(content)))
    ) {
      for (const item of parseManageSubagentsListEntries(content)) {
        const conversationId = typeof item.conversationId === 'string' ? item.conversationId.trim() : ''
        const existing = conversationId ? byId.get(conversationId) : undefined
        if (!existing || stepIndex < existing.stepIndex) continue
        const state = typeof item.state === 'string' ? item.state.trim().toLowerCase() : ''
        if (state === 'errored') {
          existing.failedAtStepIndex ??= stepIndex
          const detail = normalizeSubagentErrorMessage(
            typeof item.stateDetail === 'string' ? item.stateDetail : undefined,
          )
          if (detail && !existing.errorMessage) existing.errorMessage = detail
        } else if (RECOVERED_SUBAGENT_LIST_STATES.has(state)) {
          clearSubagentFailure(existing, stepIndex)
        }
      }
    }

    if (rec.type === 'GENERIC' && rec.status !== 'ERROR' && matchedCall?.rawName === 'swarm') {
      const stripped = content.replace(STEP_TIMESTAMP_HEADER_RE, '').trim()
      const firstBrace = stripped.indexOf('{')
      const endBrace = stripped.lastIndexOf('}')
      if (firstBrace >= 0 && endBrace > firstBrace) {
        try {
          const parsed = JSON.parse(stripped.slice(firstBrace, endBrace + 1)) as Record<string, unknown>
          const createdAtMs = typeof rec.created_at === 'string' ? Date.parse(rec.created_at) : Number.NaN
          const pushSwarmRef = (item: Record<string, unknown>): void => {
            const cidRaw = typeof item.conversation_id === 'string'
              ? item.conversation_id
              : typeof item.conversationId === 'string'
                ? item.conversationId
                : ''
            const conversationId = cidRaw.trim()
            if (!conversationId || byId.has(conversationId)) return
            const swarmName = typeof item.name === 'string' ? item.name.trim() : undefined
            const ref: SpawnedSubagentRef = {
              conversationId,
              outputFile: '',
              stepIndex,
              ...(Number.isFinite(createdAtMs) ? { createdAtMs } : {}),
              ...(swarmName ? { swarmName } : {}),
            }
            spawned.push(ref)
            byId.set(conversationId, ref)
          }
          if (parsed.status === 'added') {
            pushSwarmRef(parsed)
            if (Array.isArray(parsed.members)) {
              for (const m of parsed.members) {
                if (m && typeof m === 'object' && !Array.isArray(m)) {
                  pushSwarmRef(m as Record<string, unknown>)
                }
              }
            }
          }
        } catch {
          void 0
        }
      }
    }

    if (!content.includes('Created the following subagent')) continue
    try {
      let markerIdx = -1
      let markerLen = 0
      for (const marker of CREATED_SUBAGENTS_MARKERS) {
        const idx = content.indexOf(marker)
        if (idx >= 0) {
          markerIdx = idx
          markerLen = marker.length
          break
        }
      }
      if (markerIdx < 0) continue
      const jsonSlice = content.slice(markerIdx + markerLen).trim()
      const firstBrace = jsonSlice.indexOf('{')
      const firstBracket = jsonSlice.indexOf('[')
      let candidates: unknown[] = []
      if (firstBracket >= 0 && (firstBrace < 0 || firstBracket < firstBrace)) {
        const endBracket = jsonSlice.lastIndexOf(']')
        if (endBracket > firstBracket) {
          const parsedArr = JSON.parse(jsonSlice.slice(firstBracket, endBracket + 1)) as unknown
          if (Array.isArray(parsedArr)) candidates = parsedArr
        }
      } else if (firstBrace >= 0) {
        const endBrace = jsonSlice.lastIndexOf('}')
        if (endBrace > firstBrace) {
          candidates = [JSON.parse(jsonSlice.slice(firstBrace, endBrace + 1))]
        }
      }
      const createdAtMs = typeof rec.created_at === 'string' ? Date.parse(rec.created_at) : Number.NaN
      for (const item of candidates) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue
        const parsed = item as Record<string, unknown>
        const conversationId = typeof parsed.conversationId === 'string' ? parsed.conversationId.trim() : ''
        const logUri = typeof parsed.logAbsoluteUri === 'string' ? parsed.logAbsoluteUri.trim() : ''
        if (!conversationId) continue
        const outputFile = logUri ? stripAntigravityFileUri(logUri) : ''
        const ref: SpawnedSubagentRef = {
          conversationId,
          outputFile,
          stepIndex,
          ...(Number.isFinite(createdAtMs) ? { createdAtMs } : {}),
        }
        spawned.push(ref)
        byId.set(conversationId, ref)
      }
    } catch {
      continue
    }
  }

  return {
    spawned,
    ...(killedAllAtStepIndex !== undefined ? { killedAllAtStepIndex } : {}),
    killedSwarmNames,
  }
}

export function extractSpawnedSubagentsFromParentTranscript(raw: string): SpawnedSubagentRef[] {
  return extractParentSubagentTranscriptState(raw).spawned
}

export function parseAntigravitySubagentTranscript(raw: string): ParsedAntigravitySubagentTranscript {
  const lines = raw.split('\n')
  const records: Array<Record<string, unknown>> = []
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    try {
      records.push(JSON.parse(line) as Record<string, unknown>)
    } catch {
      continue
    }
  }

  let maxInputTokens = 0
  let sumOutputTokens = 0
  let toolUses = 0
  let firstTimeMs = Number.NaN
  let lastTimeMs = Number.NaN
  let lastToolName: string | undefined
  let summary: string | undefined
  let sendMessageText: string | undefined
  let postMessageText: string | undefined
  let lastContentText: string | undefined
  let lastPlannerHadSwarmWait = false
  const toolEntries: Array<{ toolName: string; description: string }> = []
  const savedImagePaths: string[] = []
  const seenImages = new Set<string>()

  const addImagePath = (candidate: string): void => {
    const cleaned = stripAntigravityFileUri(candidate).replace(/[.,;:]+$/, '')
    if (cleaned && !seenImages.has(cleaned)) {
      seenImages.add(cleaned)
      savedImagePaths.push(cleaned)
    }
  }

  for (const rec of records) {
    if (typeof rec.created_at === 'string') {
      const t = Date.parse(rec.created_at)
      if (Number.isFinite(t)) {
        if (!Number.isFinite(firstTimeMs) || t < firstTimeMs) firstTimeMs = t
        if (!Number.isFinite(lastTimeMs) || t > lastTimeMs) lastTimeMs = t
      }
    }

    if (rec.type === 'PLANNER_RESPONSE') {
      const inTok = typeof rec.input_tokens === 'number' && Number.isFinite(rec.input_tokens) ? rec.input_tokens : 0
      const cacheRead =
        typeof rec.cache_read_tokens === 'number' && Number.isFinite(rec.cache_read_tokens)
          ? rec.cache_read_tokens
          : 0
      const outTok = typeof rec.output_tokens === 'number' && Number.isFinite(rec.output_tokens) ? rec.output_tokens : 0
      const stepPrompt = inTok + cacheRead
      if (stepPrompt > maxInputTokens) maxInputTokens = stepPrompt
      sumOutputTokens += outTok

      const thinkLine = firstNonEmptyLine(typeof rec.thinking === 'string' ? rec.thinking : undefined)
      if (thinkLine) summary = thinkLine

      const cleanedContent = typeof rec.content === 'string' ? cleanAntigravityStepContent(rec.content) : ''
      if (cleanedContent) {
        lastContentText = cleanedContent
      }

      const calls = Array.isArray(rec.tool_calls) ? rec.tool_calls : []
      lastPlannerHadSwarmWait = false
      for (const tc of calls) {
        if (!tc || typeof tc !== 'object') continue
        const tcObj = tc as Record<string, unknown>
        const rawName = typeof tcObj.name === 'string' && tcObj.name ? tcObj.name : 'tool'
        const args = unwrapAntigravityTranscriptArgs(tcObj.args)
        if (rawName === 'send_message' && typeof args.Message === 'string' && args.Message.trim()) {
          sendMessageText = args.Message.trim()
        }
        if (rawName === 'post_message') {
          const msg = typeof args.text === 'string' ? args.text : typeof args.Text === 'string' ? args.Text : ''
          if (msg.trim()) postMessageText = msg.trim()
        }
        if (rawName === 'swarm_wait') {
          lastPlannerHadSwarmWait = true
        }
        const normalized = normalizeTranscriptTool(rawName, args)
        lastToolName = normalized.toolName
        toolUses += 1
        toolEntries.push({
          toolName: normalized.toolName,
          description: summarizeAntigravityTranscriptToolCall(normalized.toolName, normalized.input),
        })
      }
      continue
    }

    if (rec.type === 'GENERIC') {
      if (Array.isArray(rec.media)) {
        for (const item of rec.media) {
          if (item && typeof item === 'object') {
            const mediaObj = item as Record<string, unknown>
            const mime = typeof mediaObj.mime_type === 'string' ? mediaObj.mime_type : ''
            const uri = typeof mediaObj.uri === 'string' ? mediaObj.uri : ''
            if (uri && (!mime || mime.startsWith('image/'))) {
              addImagePath(uri)
            }
          }
        }
      }
      if (typeof rec.content === 'string') {
        const stripped = rec.content.replace(STEP_TIMESTAMP_HEADER_RE, '').trim()
        const match = GENERATED_IMAGE_SAVED_RE.exec(stripped)
        if (match?.[1]) addImagePath(match[1])
      }
    }
  }

  const lastRec = records[records.length - 1]
  const lastCalls = lastRec && Array.isArray(lastRec.tool_calls) ? lastRec.tool_calls : []
  const failed = Boolean(lastRec && lastRec.type !== 'GENERIC' && lastRec.status === 'ERROR')
  const parkedOnSwarmWait = Boolean(
    lastPlannerHadSwarmWait &&
    lastRec &&
    lastRec.type === 'GENERIC' &&
    lastRec.status === 'DONE',
  )
  const completed =
    failed ||
    parkedOnSwarmWait ||
    Boolean(
      lastRec &&
      lastRec.type === 'PLANNER_RESPONSE' &&
      lastRec.status === 'DONE' &&
      lastCalls.length === 0,
    )
  const durationMs =
    Number.isFinite(firstTimeMs) && Number.isFinite(lastTimeMs) && lastTimeMs >= firstTimeMs
      ? lastTimeMs - firstTimeMs
      : 0

  return {
    totalTokens: maxInputTokens + sumOutputTokens,
    inputTokens: maxInputTokens,
    outputTokens: sumOutputTokens,
    toolUses,
    durationMs,
    toolEntries,
    lastToolName,
    summary,
    resultText: sendMessageText ?? postMessageText ?? lastContentText,
    savedImagePaths,
    completed,
    failed,
  }
}
