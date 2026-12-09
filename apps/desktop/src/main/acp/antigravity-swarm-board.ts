import { existsSync, readFileSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import {
  AgentIpcChannels,
  type SwarmBoardMember,
  type SwarmBoardMessage,
  type SwarmBoardMeta,
  type SwarmBoardPlan,
  type SwarmBoardPlanRevision,
  type SwarmBoardPlanThread,
  type SwarmBoardSnapshot,
} from '@superone/shared/agent-types'
import { resolveAntigravityBrainRoots } from '@superone/acp/antigravity-profile'
import {
  parseAntigravityTranscriptRecords,
  summarizeAntigravityTranscriptToolCall,
  unwrapAntigravityTranscriptArgs,
} from '@superone/acp/antigravity-background-task-transcript'
import { normalizeTranscriptTool } from '@superone/shared/tool-ui'

function findSwarmDir(sessionId: string, brainRoots: string[]): string | null {
  if (!sessionId || /[/\\]/.test(sessionId)) return null
  const cleanId = sessionId.trim()
  for (const root of brainRoots) {
    const dir = join(root, cleanId, '.system_generated', 'swarm')
    if (
      existsSync(join(dir, 'swarm.json')) ||
      existsSync(join(dir, 'members.json')) ||
      existsSync(join(dir, 'board.jsonl')) ||
      existsSync(join(dir, 'plan.json'))
    ) {
      return dir
    }
  }
  return null
}

function readJsonFile<T>(path: string): T | null {
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}

function extractMentions(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const re = /(?:^|[\s(])@([a-z0-9_-]+|all)\b/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const name = match[1]?.toLowerCase()
    if (name && !seen.has(name)) {
      seen.add(name)
      out.push(name)
    }
  }
  return out
}

function isDoneMessage(text: string): boolean {
  return /(?:^|\s)\[done\]/i.test(text)
}

const PLAN_WRITE_TOOLS = new Set(['write_file', 'write_to_file', 'write'])
const PLAN_EDIT_TOOLS = new Set(['edit_file', 'replace_file_content', 'multi_replace_file_content', 'edit'])

function normalizePathSlashes(filePath: string): string {
  return filePath.replace(/\\/g, '/').trim()
}

function isPlanJsonTarget(rawPath: unknown, expectedPlanPath: string): boolean {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return false
  const normalized = normalizePathSlashes(rawPath)
  return (
    normalized === normalizePathSlashes(expectedPlanPath) ||
    normalized.endsWith('/.system_generated/swarm/plan.json')
  )
}

function sanitizePlanObject(value: unknown): SwarmBoardPlan | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const obj = value as Record<string, unknown>
  const out: SwarmBoardPlan = {}
  if (obj.goal && typeof obj.goal === 'object' && !Array.isArray(obj.goal)) {
    const g = obj.goal as Record<string, unknown>
    const title = typeof g.title === 'string' ? g.title : undefined
    const line = typeof g.line === 'string' ? g.line : undefined
    if (title || line) {
      out.goal = { ...(title ? { title } : {}), ...(line ? { line } : {}) }
    }
  }
  if (obj.tasks && typeof obj.tasks === 'object' && !Array.isArray(obj.tasks)) {
    const tasks: Record<string, string> = {}
    for (const [k, v] of Object.entries(obj.tasks as Record<string, unknown>)) {
      if (typeof v === 'string') tasks[k] = v
    }
    if (Object.keys(tasks).length > 0) out.tasks = tasks
  }
  if (Array.isArray(obj.threads)) {
    const threads: SwarmBoardPlanThread[] = []
    for (const item of obj.threads) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const t = item as Record<string, unknown>
      const title = typeof t.title === 'string' ? t.title.trim() : ''
      if (!title || !Array.isArray(t.tasks)) continue
      const id = typeof t.id === 'string' && t.id.trim() ? t.id.trim() : title
      const tasks = t.tasks.filter((task): task is string => typeof task === 'string' && task.trim().length > 0)
      threads.push({
        id,
        title,
        ...(typeof t.goal === 'string' && t.goal.trim() ? { goal: t.goal.trim() } : {}),
        tasks,
      })
    }
    if (threads.length > 0) out.threads = threads
  }
  if (!out.goal && !out.tasks && !out.threads) return null
  return out
}

function applyPlanEdits(currentText: string, args: Record<string, unknown>): string {
  let next = currentText
  const applyPair = (target: unknown, replacement: unknown) => {
    if (typeof target !== 'string' || typeof replacement !== 'string' || !target) return
    next = next.split(target).join(replacement)
  }
  const edits = Array.isArray(args.Edits)
    ? args.Edits
    : Array.isArray(args.ReplacementChunks)
      ? args.ReplacementChunks
      : null
  if (edits) {
    for (const edit of edits) {
      if (!edit || typeof edit !== 'object') continue
      const entry = edit as Record<string, unknown>
      applyPair(entry.Target ?? entry.TargetContent, entry.Replacement ?? entry.ReplacementContent)
    }
    return next
  }
  applyPair(
    args.Target ?? args.TargetContent ?? args.old_string,
    args.Replacement ?? args.ReplacementContent ?? args.new_string,
  )
  return next
}

function findCoordinatorTranscriptPath(conversationIds: string[], brainRoots: string[]): string | null {
  for (const rawId of conversationIds) {
    const cleanId = rawId.trim()
    if (!cleanId || /[/\\]/.test(cleanId)) continue
    for (const root of brainRoots) {
      const logsDir = join(root, cleanId, '.system_generated', 'logs')
      const fullPath = join(logsDir, 'transcript_full.jsonl')
      if (existsSync(fullPath)) return fullPath
      const compactPath = join(logsDir, 'transcript.jsonl')
      if (existsSync(compactPath)) return compactPath
    }
  }
  return null
}

function readPlanHistory(
  conversationIds: string[],
  planPath: string,
  currentPlan: SwarmBoardPlan | null,
  brainRoots: string[],
): SwarmBoardPlanRevision[] {
  const revisions: SwarmBoardPlanRevision[] = []
  let lastSerialized = ''
  const pushRevision = (plan: SwarmBoardPlan, createdAt?: string, stepIndex?: number) => {
    const serialized = JSON.stringify(plan)
    if (serialized === lastSerialized) return
    lastSerialized = serialized
    revisions.push({
      plan,
      ...(createdAt ? { createdAt } : {}),
      ...(stepIndex !== undefined ? { stepIndex } : {}),
    })
  }

  const transcriptPath = findCoordinatorTranscriptPath(conversationIds, brainRoots)
  if (transcriptPath) {
    try {
      const records = parseAntigravityTranscriptRecords(readFileSync(transcriptPath, 'utf8'))
      let currentRawText: string | null = null
      for (const { stepIndex, rec } of records) {
        if (rec.type !== 'PLANNER_RESPONSE') continue
        const calls = Array.isArray(rec.tool_calls) ? rec.tool_calls : []
        const createdAt = typeof rec.created_at === 'string' ? rec.created_at : undefined
        for (const call of calls) {
          if (!call || typeof call !== 'object') continue
          const tc = call as Record<string, unknown>
          const toolName = typeof tc.name === 'string' ? tc.name.trim().toLowerCase() : ''
          if (!PLAN_WRITE_TOOLS.has(toolName) && !PLAN_EDIT_TOOLS.has(toolName)) continue
          const args = unwrapAntigravityTranscriptArgs(tc.args)
          const targetPath = args.Path ?? args.TargetFile ?? args.file_path ?? args.path
          if (!isPlanJsonTarget(targetPath, planPath)) continue

          if (PLAN_WRITE_TOOLS.has(toolName)) {
            const rawContent = args.Content ?? args.CodeContent ?? args.content
            if (typeof rawContent === 'string') {
              currentRawText = rawContent
            } else if (rawContent && typeof rawContent === 'object') {
              currentRawText = JSON.stringify(rawContent)
            } else {
              continue
            }
          } else if (currentRawText !== null) {
            currentRawText = applyPlanEdits(currentRawText, args)
          } else {
            continue
          }

          try {
            const parsed = sanitizePlanObject(JSON.parse(currentRawText))
            if (parsed) pushRevision(parsed, createdAt, stepIndex)
          } catch {
            continue
          }
        }
      }
    } catch {
      void 0
    }
  }

  const sanitizedCurrent = sanitizePlanObject(currentPlan)
  if (sanitizedCurrent) {
    pushRevision(sanitizedCurrent)
  }
  return revisions
}

function readWorkerCurrentAction(conversationId: string, brainRoots: string[]): string | undefined {
  if (!conversationId || /[/\\]/.test(conversationId)) return undefined
  for (const root of brainRoots) {
    const transcriptPath = join(root, conversationId, '.system_generated', 'logs', 'transcript.jsonl')
    if (!existsSync(transcriptPath)) continue
    try {
      const raw = readFileSync(transcriptPath, 'utf8')
      const lines = raw.trim().split('\n')
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i]?.trim()
        if (!line) continue
        try {
          const rec = JSON.parse(line) as Record<string, unknown>
          if (rec.type === 'PLANNER_RESPONSE') {
            const calls = Array.isArray(rec.tool_calls) ? rec.tool_calls : []
            const lastCall = calls[calls.length - 1]
            if (lastCall && typeof lastCall === 'object') {
              const tc = lastCall as Record<string, unknown>
              const rawName = typeof tc.name === 'string' ? tc.name : ''
              if (rawName === 'swarm_wait') return undefined
              const args = unwrapAntigravityTranscriptArgs(tc.args)
              const normalized = normalizeTranscriptTool(rawName, args)
              const summary = summarizeAntigravityTranscriptToolCall(normalized.toolName, normalized.input)
              return summary ? `${normalized.toolName} ${summary}` : normalized.toolName
            }
            return undefined
          }
          if (rec.type === 'GENERIC' && rec.status === 'DONE') {
            continue
          }
          break
        } catch {
          continue
        }
      }
    } catch {
      return undefined
    }
  }
  return undefined
}

export function readAntigravitySwarmBoard(
  sessionId: string,
  customBrainRoots?: string[],
): SwarmBoardSnapshot | null {
  const brainRoots = customBrainRoots ?? resolveAntigravityBrainRoots()
  const swarmDir = findSwarmDir(sessionId, brainRoots)
  if (!swarmDir) return null

  const rawSwarm = readJsonFile<Record<string, unknown>>(join(swarmDir, 'swarm.json'))
  const planPath = join(swarmDir, 'plan.json')
  const rawPlan = readJsonFile<SwarmBoardPlan>(planPath)
  const rawMembers = readJsonFile<{
    title?: string
    members?: Record<string, Record<string, unknown>>
  }>(join(swarmDir, 'members.json'))

  const coordinatorConvId =
    typeof rawMembers?.members?.coordinator?.conversation_id === 'string'
      ? rawMembers.members.coordinator.conversation_id
      : ''
  const planHistory = readPlanHistory(
    coordinatorConvId && coordinatorConvId !== sessionId ? [coordinatorConvId, sessionId] : [sessionId],
    planPath,
    rawPlan,
    brainRoots,
  )

  const messages: SwarmBoardMessage[] = []
  const boardPath = join(swarmDir, 'board.jsonl')
  if (existsSync(boardPath)) {
    try {
      const lines = readFileSync(boardPath, 'utf8').split('\n')
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const rec = JSON.parse(trimmed) as Record<string, unknown>
          if (typeof rec.seq !== 'number' || typeof rec.agent !== 'string' || typeof rec.text !== 'string') {
            continue
          }
          messages.push({
            seq: rec.seq,
            agent: rec.agent,
            text: rec.text,
            ...(typeof rec.time === 'string' ? { time: rec.time } : {}),
            ...(typeof rec.kind === 'string' ? { kind: rec.kind } : {}),
            ...(typeof rec.channel === 'string' ? { channel: rec.channel } : {}),
            mentions: extractMentions(rec.text),
            isDone: isDoneMessage(rec.text),
          })
        } catch {
          continue
        }
      }
    } catch {
      void 0
    }
  }

  const lastPostByAgent = new Map<string, SwarmBoardMessage>()
  for (const msg of messages) {
    lastPostByAgent.set(msg.agent, msg)
  }

  const members: SwarmBoardMember[] = []
  const rawMemberMap = rawMembers?.members ?? {}
  for (const [name, info] of Object.entries(rawMemberMap)) {
    if (!info || typeof info !== 'object') continue
    const conversationId = typeof info.conversation_id === 'string' ? info.conversation_id : ''
    const role = info.role === 'coordinator' ? 'coordinator' : 'worker'
    const killed = info.killed === true
    const wakeMode = typeof info.wake_mode === 'string' ? info.wake_mode : undefined
    const phase = typeof info.phase === 'string' ? info.phase : undefined
    const isWorking = !killed && wakeMode === 'working' && phase === 'RUNNING'
    const lastPost = lastPostByAgent.get(name)
    const currentAction = isWorking ? readWorkerCurrentAction(conversationId, brainRoots) : undefined
    const taskDescription = rawPlan?.tasks?.[name]

    members.push({
      name,
      conversationId,
      role,
      ...(typeof info.model === 'string'
        ? { model: info.model }
        : typeof info.applied_model === 'string'
          ? { model: info.applied_model }
          : {}),
      ...(phase ? { phase } : {}),
      ...(wakeMode ? { wakeMode } : {}),
      ...(typeof info.wait_since === 'number' ? { waitSince: info.wait_since } : {}),
      ...(typeof info.last_read_seq === 'number' ? { lastReadSeq: info.last_read_seq } : {}),
      killed,
      isWorking,
      ...(taskDescription ? { taskDescription } : {}),
      ...(currentAction ? { currentAction } : {}),
      ...(lastPost ? { lastPostText: lastPost.text, lastPostSeq: lastPost.seq } : {}),
    })
  }

  const headSeq = messages.reduce((max, m) => Math.max(max, m.seq), 0)
  const title =
    (typeof rawMembers?.title === 'string' && rawMembers.title.trim()) ||
    rawPlan?.goal?.title ||
    'Swarm Board'
  const isLive = members.some((m) => m.isWorking)

  const meta: SwarmBoardMeta | undefined = rawSwarm
    ? {
        ...(typeof rawSwarm.version === 'number' ? { version: rawSwarm.version } : {}),
        ...(typeof rawSwarm.backend === 'string' ? { backend: rawSwarm.backend } : {}),
        swarmId: typeof rawSwarm.swarm_id === 'string' ? rawSwarm.swarm_id : sessionId,
        ...(typeof rawSwarm.created_at === 'string' ? { createdAt: rawSwarm.created_at } : {}),
      }
    : undefined

  return {
    sessionId,
    title,
    isLive,
    ...(meta ? { meta } : {}),
    ...(rawPlan ? { plan: rawPlan } : {}),
    ...(planHistory.length > 0 ? { planHistory } : {}),
    members,
    messages,
    headSeq,
  }
}

interface SwarmWatchEntry {
  wc: WebContents
  watchKey: string
  notifySessionId: string
  watcher: FSWatcher | null
  debounceTimer: ReturnType<typeof setTimeout> | null
}

const watchesByWc = new WeakMap<WebContents, Map<string, SwarmWatchEntry>>()

function notifySwarmWatch(entry: SwarmWatchEntry): void {
  if (entry.debounceTimer) clearTimeout(entry.debounceTimer)
  entry.debounceTimer = setTimeout(() => {
    entry.debounceTimer = null
    if (entry.wc.isDestroyed()) return
    entry.wc.send(AgentIpcChannels.SWARM_BOARD_CHANGED, entry.notifySessionId)
  }, 150)
}

function stopWatchEntry(entry: SwarmWatchEntry): void {
  if (entry.debounceTimer) {
    clearTimeout(entry.debounceTimer)
    entry.debounceTimer = null
  }
  if (entry.watcher) {
    try {
      entry.watcher.close()
    } catch {
      void 0
    }
    entry.watcher = null
  }
}

export function setSwarmBoardWatch(
  wc: WebContents,
  diskSessionId: string,
  watching: boolean,
  notifySessionId = diskSessionId,
): void {
  const watchKey = `${notifySessionId}:${diskSessionId}`
  let map = watchesByWc.get(wc)
  if (!watching) {
    const existing = map?.get(watchKey)
    if (existing) {
      stopWatchEntry(existing)
      map?.delete(watchKey)
    }
    return
  }
  if (!map) {
    map = new Map()
    watchesByWc.set(wc, map)
    wc.once('destroyed', () => {
      const entries = watchesByWc.get(wc)
      if (!entries) return
      for (const e of entries.values()) stopWatchEntry(e)
      entries.clear()
    })
  }
  if (map.has(watchKey)) return

  const swarmDir = findSwarmDir(diskSessionId, resolveAntigravityBrainRoots())
  const entry: SwarmWatchEntry = { wc, watchKey, notifySessionId, watcher: null, debounceTimer: null }
  if (swarmDir) {
    try {
      entry.watcher = watch(swarmDir, () => notifySwarmWatch(entry))
    } catch {
      entry.watcher = null
    }
  }
  map.set(watchKey, entry)
}
