import { redactVoiceText, VoiceCleanupPendingError } from '@superone/shared/realtime-voice'
import { isCodexAccountProvider } from '@superone/shared/codex-accounts'
import type {
  AgentEvent,
  ChatMessage,
  CodexRunResult,
  CodexThreadItem,
  CodexVoiceOption,
  CodexVoiceSettings,
  RealtimeTimelineResult,
  RealtimeTranscriptRole,
  RealtimeVoiceStartRequest,
} from '@superone/shared/agent-types'
import { isRealtimeDelegationText } from '@superone/shared/realtime-timeline'
import { restoreHostWakeSource } from '@superone/shared/host-wake'
import {
  buildCodexRealtimeStartParams,
  createRealtimeStartClock,
  mapCodexRealtimeNotification,
} from '@superone/shared/realtime-voice-codex'
import {
  asRecord,
  readString,
  resolvePermissionProfile,
  type AppServerConnection,
  type CodexProjectAuth,
} from './app-server-connection'
import type { NotificationDispatcher, NotificationInbox } from './codex-notification-dispatcher'
import type { CodexSession } from './codex-session'
import { syncCodexThreadSelection } from './codex-thread-selection'
import {
  deriveFinalResponse,
  mapThreadItemFromAppServer,
  rejectPendingApprovals,
  streamTurnEvents,
  withThreadConnection,
  type CodexRunStreamCallbacks,
} from './codex-turn'

export { buildCodexRealtimeStartParams, createRealtimeStartClock, mapCodexRealtimeNotification }

export interface CodexRealtimeHandle {
  readonly threadId: string
  stop(): Promise<void>
  closed: Promise<void>
  delegatedTurns: Promise<void>
}

export class CodexRealtimeCleanupError extends VoiceCleanupPendingError {
  constructor(readonly handle: CodexRealtimeHandle) {
    super('Voice cleanup pending: reconnect the desktop before retrying.')
  }
}

export interface CodexRealtimeDelegatedTurnHandler {
  callbacks: CodexRunStreamCallbacks
  onCompleted(result: CodexRunResult): void
  onError(error: Error): void
}

const PREVIEW_HOST = 'persistent.oaistatic.com'

// The renderer plays samples directly, so only plain HTTPS URLs on ChatGPT's sample host pass.
function previewUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === PREVIEW_HOST && !url.username && !url.password && !url.port
      ? url.href
      : undefined
  } catch {
    return undefined
  }
}

export function mapCodexVoiceSettings(response: Record<string, unknown>): CodexVoiceSettings {
  const voices: CodexVoiceOption[] = []
  const seen = new Set<string>()
  for (const entry of Array.isArray(response.voices) ? response.voices : []) {
    const record = asRecord(entry)
    const voice = readString(record?.voice)
    if (!voice || seen.has(voice)) continue
    seen.add(voice)
    const accent = readString(record?.accent)?.trim()
    const url = previewUrl(record?.previewUrl)
    voices.push({
      voice,
      name: readString(record?.name)?.trim() || voice,
      ...(accent ? { accent } : {}),
      ...(url ? { previewUrl: url } : {}),
    })
  }
  if (voices.length === 0) throw new Error('Codex returned no account voices.')
  return { selected: readString(response.selected) ?? '', voices }
}

/** Requires ChatGPT sign-in; the app-server rejects other auth modes. */
export async function readCodexVoiceSettings(
  request: AppServerConnection['request'],
  spokenLanguage: string,
): Promise<CodexVoiceSettings> {
  return mapCodexVoiceSettings(await request('account/voiceSettings/read', { spokenLanguage }))
}

export async function writeCodexVoiceSettings(request: AppServerConnection['request'], voice: string): Promise<void> {
  await request('account/voiceSettings/write', { voice })
}

function transcriptRole(value: unknown): RealtimeTranscriptRole {
  return value === 'assistant' ? 'assistant' : 'user'
}

function mapTimelineRealtimeSegment(entry: unknown): RealtimeTimelineResult['segments'][number] | null {
  const record = asRecord(entry)
  if (readString(record?.type) !== 'realtime') return null
  const item = asRecord(record?.item)
  if (readString(item?.type) !== 'transcriptSegment') return null
  const id = readString(item?.id)
  const realtimeSessionId = readString(item?.realtimeSessionId)
  const text = typeof item?.text === 'string' ? item.text : ''
  if (!id || !realtimeSessionId || !text) return null
  const role = transcriptRole(item?.role)
  const position = typeof record?.position === 'number' ? record.position : undefined
  return {
    id,
    realtimeSessionId,
    role,
    text,
    provenance: role === 'assistant' ? 'realtime-assistant' : 'realtime-user',
    ...(position === undefined ? {} : { position }),
  }
}

function mapTimelineThreadMessages(entries: unknown[], threadId: string | null): ChatMessage[] {
  const turns = new Map<string, {
    position: number
    completionPosition: number | null
    delegationPosition: number | null
    order: number
    status: ChatMessage['status']
    users: ChatMessage[]
    items: CodexThreadItem[]
    delegated: boolean
  }>()
  const realtimeMessages: Array<{ position: number; order: number; messages: ChatMessage[] }> = []

  const turnFor = (turnId: string, position: number, order: number) => {
    const existing = turns.get(turnId)
    if (existing) {
      existing.position = Math.min(existing.position, position)
      existing.order = Math.min(existing.order, order)
      return existing
    }
    const created = {
      position,
      completionPosition: null,
      delegationPosition: null,
      order,
      status: 'streaming' as const,
      users: [],
      items: [],
      delegated: false,
    }
    turns.set(turnId, created)
    return created
  }

  for (const [order, entry] of entries.entries()) {
    const record = asRecord(entry)
    const type = readString(record?.type)
    const position = typeof record?.position === 'number' ? record.position : Number.MAX_SAFE_INTEGER
    if (type === 'realtime') {
      const segment = mapTimelineRealtimeSegment(entry)
      if (!segment) continue
      realtimeMessages.push({
        position,
        order,
        messages: [{
          id: `codex-realtime-${segment.id}`,
          role: segment.role,
          status: 'complete',
          content: [{ type: 'text', text: segment.text }],
          createdAt: '',
          providerId: 'codex',
          metadata: {
            codexTimeline: {
              provenance: segment.provenance
                ?? (segment.role === 'assistant' ? 'realtime-assistant' : 'realtime-user'),
              position,
              realtimeSessionId: segment.realtimeSessionId,
              sourceItemId: segment.id,
            },
          },
        }],
      })
      continue
    }

    const turnId = readString(record?.turnId)
    if (!record || !turnId || (type !== 'item' && type !== 'turnStarted' && type !== 'turnCompleted')) continue
    const turn = turnFor(turnId, position, order)

    if (type === 'turnCompleted') {
      const status = readString(record.status)
      turn.status = status === 'failed' ? 'error' : status === 'interrupted' ? 'interrupted' : 'complete'
      turn.completionPosition = position
      continue
    }
    if (type !== 'item') continue

    const item = asRecord(record.item)
    if (readString(item?.type) === 'userMessage') {
      const id = readString(item?.clientId) ?? readString(item?.id)
      if (!id) continue
      const text = (Array.isArray(item?.content) ? item.content : [])
        .map((input) => {
          const inputRecord = asRecord(input)
          return readString(inputRecord?.type) === 'text' ? readString(inputRecord?.text) : null
        })
        .filter((part): part is string => part !== null)
        .join('\n')
      // The delegation envelope is the only record of what the voice agent actually
      // asked Codex to do — it originates inside the thread, so nothing else carries
      // it. Kept here and hidden by the renderer's voice view, which already says the
      // same thing in speech; the backing-thread view shows it verbatim.
      const delegation = isRealtimeDelegationText(text)
      if (delegation) {
        turn.delegated = true
        turn.delegationPosition = position
      }
      turn.users.push(restoreHostWakeSource({
        id,
        role: 'user',
        status: 'complete',
        content: [{ type: 'text', text }],
        createdAt: '',
        providerId: 'codex',
        metadata: {
          codexTimeline: {
            provenance: delegation ? 'realtime-delegated' : 'codex',
            position: delegation ? position : turn.position,
            turnId,
          },
        },
      }))
      continue
    }

    const mapped = mapThreadItemFromAppServer(item)
    if (mapped) turn.items.push(mapped)
  }

  const positionedTurns = [...turns.entries()].map(([turnId, turn]) => {
    const displayPosition = turn.delegated
      ? turn.completionPosition ?? turn.delegationPosition ?? turn.position
      : turn.position
    const messages = (() => {
      if (turn.items.length === 0) return turn.users
      const finalResponse = deriveFinalResponse(turn.items)
      const assistant: ChatMessage = {
        id: `codex-timeline-${turnId}`,
        role: 'assistant',
        status: turn.status,
        content: finalResponse ? [{ type: 'text', text: finalResponse }] : [],
        createdAt: '',
        providerId: 'codex',
        metadata: {
          codex: {
            threadId,
            turnId,
            usage: null,
            items: turn.items,
          },
          codexTimeline: {
            provenance: turn.delegated ? 'realtime-delegated' : 'codex',
            position: displayPosition,
            turnId,
          },
        },
      }
      return [...turn.users, assistant]
    })()
    return {
      position: displayPosition,
      order: turn.order,
      messages,
    }
  })

  return [...realtimeMessages, ...positionedTurns]
    .sort((left, right) => left.position - right.position || left.order - right.order)
    .flatMap(({ messages }) => messages)
}

export function mapCodexRealtimeTimeline(
  response: Record<string, unknown>,
  threadId: string | null = null,
): RealtimeTimelineResult {
  const entries = Array.isArray(response.data) ? response.data : []
  const hasTimeline = entries.some((entry) => readString(asRecord(entry)?.type) === 'realtime')
  // thread/timeline/list returns the newest entries first. Render and persist the
  // timeline chronologically so replacing the live transcript does not flip it.
  const chronologicalEntries = entries
    .map((entry, index) => {
      const position = asRecord(entry)?.position
      return { entry, index, position: typeof position === 'number' ? position : index }
    })
    .sort((left, right) => left.position - right.position || left.index - right.index)
    .map(({ entry }) => entry)
  const segments = chronologicalEntries
    .map(mapTimelineRealtimeSegment)
    .filter((segment): segment is NonNullable<typeof segment> => segment !== null)
  return {
    segments,
    threadMessages: mapTimelineThreadMessages(chronologicalEntries, threadId),
    activeRealtimeSessionId: readString(response.activeRealtimeSessionAtPageStart),
    hasTimeline,
  }
}

async function pumpRealtime(
  inbox: NotificationInbox,
  dispatcher: NotificationDispatcher,
  threadId: string,
  emit: (event: AgentEvent) => void,
  cancellation: { cancelled: boolean },
): Promise<void> {
  const stampStart = createRealtimeStartClock()
  try {
    while (true) {
      const notification = await inbox.next()
      const event = mapCodexRealtimeNotification(notification)
      if (event) emit(stampStart(event))
      if (notification.method === 'thread/realtime/closed') return
    }
  } catch (error) {
    if (!cancellation.cancelled) {
      emit({ type: 'realtime_error', error: redactVoiceText(error instanceof Error ? error.message : String(error)) })
    }
  } finally {
    dispatcher.unregisterRealtimeInbox(threadId)
  }
}

async function pumpRealtimeDelegatedTurns(
  connection: AppServerConnection,
  inbox: NotificationInbox,
  dispatcher: NotificationDispatcher,
  session: CodexSession,
  threadId: string,
  realtimeClosed: Promise<void>,
  handler: CodexRealtimeDelegatedTurnHandler,
): Promise<void> {
  const controller = new AbortController()
  let turnActive = false
  let realtimeEnded = false
  session.runningController = controller
  const callbacks: CodexRunStreamCallbacks = {
    ...handler.callbacks,
    onTurnStarted: (info) => {
      turnActive = true
      handler.callbacks.onTurnStarted?.(info)
    },
    onTurnCompleted: (info) => {
      turnActive = false
      handler.callbacks.onTurnCompleted?.(info)
    },
  }

  void realtimeClosed.then(() => {
    realtimeEnded = true
    // Realtime close and its final delegated turn can arrive in the same batch.
    // Give the dispatcher one task to route that turn before deciding the pump is idle.
    setTimeout(() => {
      if (!turnActive && callbacks.hasQueuedMessages?.() !== true) controller.abort()
    }, 0)
  })

  try {
    while (!controller.signal.aborted) {
      turnActive = false
      const streamed = await streamTurnEvents(connection, session, null, controller, callbacks, {
        notificationInbox: inbox,
      })
      handler.onCompleted({
        threadId: streamed.threadId,
        ...(streamed.turnId ? { turnId: streamed.turnId } : {}),
        finalResponse: deriveFinalResponse(streamed.items),
        usage: streamed.usage,
        turnUsage: streamed.turnUsage,
        items: streamed.items,
      })
      if (realtimeEnded && callbacks.hasQueuedMessages?.() !== true) break
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      handler.onError(error instanceof Error ? error : new Error(String(error)))
    }
  } finally {
    dispatcher.unregisterRealtimeTurnInbox(threadId)
    session.activeTurnId = null
    session.steerFn = null
    session.interruptFn = null
    rejectPendingApprovals(session, 'Codex realtime turn interrupted', { threadId, signal: controller.signal })
    if (session.runningController === controller) session.runningController = null
  }
}

async function awaitRealtimeClosure(closed: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([closed, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Voice cleanup pending: upstream did not close.')), 10_000)
    })])
  } finally { clearTimeout(timer) }
}

export async function startCodexRealtime(
  session: CodexSession,
  auth: CodexProjectAuth,
  projectPath: string,
  cwd: string,
  request: RealtimeVoiceStartRequest,
  emit: (event: AgentEvent) => void,
  delegatedTurnHandler: CodexRealtimeDelegatedTurnHandler,
): Promise<CodexRealtimeHandle> {
  if (session.apiProviderId && !isCodexAccountProvider(session.apiProviderId)) {
    throw new Error('Realtime voice currently supports the official Codex account only.')
  }
  return withThreadConnection(
    session,
    auth,
    undefined,
    projectPath,
    cwd,
    resolvePermissionProfile(session.permissionPreset),
    async ({ connection, threadId }) => {
      const dispatcher = session.notificationDispatcher
      if (!dispatcher) throw new Error('Codex notification dispatcher unavailable')
      await syncCodexThreadSelection(connection, threadId, session)
      const inbox = dispatcher.registerRealtimeInbox(threadId)
      const turnInbox = dispatcher.registerRealtimeTurnInbox(threadId)
      const cancellation = { cancelled: false }
      const closed = pumpRealtime(inbox, dispatcher, threadId, emit, cancellation)
      const delegatedTurns = pumpRealtimeDelegatedTurns(
        connection,
        turnInbox,
        dispatcher,
        session,
        threadId,
        closed,
        delegatedTurnHandler,
      )
      const handle: CodexRealtimeHandle = {
        threadId, closed, delegatedTurns,
        stop: async () => {
          await connection.request('thread/realtime/stop', { threadId })
          await awaitRealtimeClosure(closed)
        },
      }
      try {
        await connection.request(
          'thread/realtime/start',
          buildCodexRealtimeStartParams(threadId, request),
        )
      } catch (error) {
        // A timed-out start may have succeeded upstream. Fence a new attempt until
        // stop/closure is confirmed; never reset the backing thread or its task.
        try {
          await connection.request('thread/realtime/stop', { threadId })
          await awaitRealtimeClosure(closed)
        } catch {
          throw new CodexRealtimeCleanupError(handle)
        }
        cancellation.cancelled = true
        dispatcher.unregisterRealtimeInbox(threadId)
        void delegatedTurns
        throw error
      }
      return handle
    },
  )
}

export async function listCodexRealtimeTimeline(
  session: CodexSession,
  auth: CodexProjectAuth,
  projectPath: string,
  cwd: string,
): Promise<RealtimeTimelineResult> {
  if (session.apiProviderId && !isCodexAccountProvider(session.apiProviderId)) return { segments: [], threadMessages: [], activeRealtimeSessionId: null, hasTimeline: false }
  return withThreadConnection(
    session,
    auth,
    undefined,
    projectPath,
    cwd,
    resolvePermissionProfile(session.permissionPreset),
    async ({ connection, threadId }) => listCodexRealtimeTimelinePages(connection.request, threadId),
  )
}

export async function listCodexRealtimeTimelinePages(
  request: AppServerConnection['request'],
  threadId: string,
): Promise<RealtimeTimelineResult> {
  const data: unknown[] = []
  const seenCursors = new Set<string>()
  let cursor: unknown = undefined
  let activeRealtimeSessionAtPageStart: unknown = null
  let firstPage = true

  do {
    const response = await request('thread/timeline/list', {
      threadId,
      limit: 200,
      ...(cursor === undefined ? {} : { cursor }),
    })
    if (firstPage) {
      activeRealtimeSessionAtPageStart = response.activeRealtimeSessionAtPageStart
      firstPage = false
    }
    if (Array.isArray(response.data)) data.push(...response.data)
    cursor = response.nextCursor ?? null
    if (cursor !== null) {
      const cursorKey = JSON.stringify(cursor)
      if (seenCursors.has(cursorKey)) throw new Error('Codex timeline returned a repeated cursor.')
      seenCursors.add(cursorKey)
    }
  } while (cursor !== null)

  return mapCodexRealtimeTimeline({ data, activeRealtimeSessionAtPageStart }, threadId)
}
