import { readFileSync } from 'node:fs'
import type { AgentEvent } from '@superone/shared/agent-types'
import { isSubagentToolName } from '@superone/shared/tool-ui'
import {
  clearSettledWakeupBackgroundTasks,
  createBackgroundTaskTrackerState,
  disposeBackgroundTaskTracker,
  noteBackgroundTaskMappedEvents,
  pruneStaleUnboundBackgroundTasks,
  syncBackgroundTasks,
  type BackgroundTaskTrackerState,
} from './antigravity-background-task'
import { resolveAntigravityBrainRoots } from './antigravity-profile'
import {
  extractParentSubagentTranscriptState,
  type SpawnedSubagentRef,
} from './antigravity-subagent-transcript'
import {
  emitStoppedTrackedSubagent,
  findAntigravityTranscriptPath,
  syncResumedSubagentRuns,
  syncTrackedSubagentEntries,
  type SubagentSyncContext,
  type TrackedSubagent,
} from './antigravity-wakeup-emitter'

export * from './antigravity-subagent-transcript'
export * from './antigravity-background-task'

const POLL_INTERVAL_MS = 250

interface SessionSubagentState extends SubagentSyncContext {
  parentSessionId: string
  bgTasks: BackgroundTaskTrackerState
  activeMessageId: string
  timer: ReturnType<typeof setInterval> | null
}

const sessionStates = new Map<string, SessionSubagentState>()

function stopPollingTimer(state: SessionSubagentState): void {
  if (!state.timer) return
  clearInterval(state.timer)
  state.timer = null
}

function syncSessionSubagents(state: SessionSubagentState): void {
  const now = Date.now()
  const parentTranscriptPath = findAntigravityTranscriptPath(state.parentSessionId, state.brainRoots, true)
  let parentRaw = ''
  let spawnedRefs: SpawnedSubagentRef[] = []
  let killedAllAtStepIndex: number | undefined
  let killedSwarmNames: ReadonlySet<string> | undefined
  if (parentTranscriptPath) {
    try {
      parentRaw = readFileSync(parentTranscriptPath, 'utf8')
      if (state.trackedByToolUseId.size > 0) {
        const subState = extractParentSubagentTranscriptState(parentRaw)
        spawnedRefs = subState.spawned
        killedAllAtStepIndex = subState.killedAllAtStepIndex
        killedSwarmNames = subState.killedSwarmNames
      }
    } catch {
      void 0
    }
  }

  syncTrackedSubagentEntries(state, spawnedRefs, now, {
    ...(killedAllAtStepIndex !== undefined ? { killedAllAtStepIndex } : {}),
    ...(killedSwarmNames ? { killedSwarmNames } : {}),
  })
  syncResumedSubagentRuns(state)

  const bgSummary = parentRaw
    ? syncBackgroundTasks(state.bgTasks, parentRaw, state.emitEvent, {
        fallbackMessageId: state.activeMessageId,
        brainRoots: state.brainRoots,
      })
    : { anyActiveNonDaemon: false }

  if (hasActiveSubagent(state) || bgSummary.anyActiveNonDaemon) {
    if (!state.timer) {
      // agy reports subagent and background-task progress only in files, so
      // poll them while any are active; the timer stops once all have finished.
      state.timer = setInterval(() => syncSessionSubagents(state), POLL_INTERVAL_MS)
      state.timer.unref?.()
    }
  } else {
    stopPollingTimer(state)
  }
}

function hasActiveSubagent(state: SessionSubagentState): boolean {
  return state.resumedRuns.size > 0 || [...state.trackedByToolUseId.values()].some((e) => !e.completed)
}

/** A run whose first result already landed; a `SendMessage` to it starts another one. */
function noteSendMessage(state: SessionSubagentState, messageId: string, toolUseId: string, input: string): void {
  if (state.resumedRuns.has(toolUseId)) return
  let to: unknown
  try {
    to = (JSON.parse(input) as Record<string, unknown>).to
  } catch {
    return
  }
  // A conversation id names a brain directory; anything else is not a subagent.
  if (typeof to !== 'string' || !/^[\w-]+$/.test(to)) return
  // A run still in progress reports its own images on its Agent block.
  for (const entry of state.trackedByToolUseId.values()) {
    if (entry.conversationId === to && !entry.completed) return
  }
  const outputFile = findAntigravityTranscriptPath(to, state.brainRoots)
  if (!outputFile) return
  let baseline: number
  try {
    baseline = readFileSync(outputFile, 'utf8').length
  } catch {
    return
  }
  // The newest message is the one the subagent is answering.
  for (const run of state.resumedRuns.values()) {
    if (run.outputFile === outputFile) state.resumedRuns.delete(run.toolUseId)
  }
  state.resumedRuns.set(toolUseId, { toolUseId, messageId, outputFile, baseline, emittedImageCount: 0 })
}

function getOrCreateSessionState(
  parentSessionId: string,
  messageId: string,
  emitEvent: (event: AgentEvent) => void,
  customBrainRoots?: string[],
): SessionSubagentState {
  let state = sessionStates.get(parentSessionId)
  if (!state) {
    state = {
      parentSessionId,
      brainRoots: customBrainRoots ?? resolveAntigravityBrainRoots(),
      emitEvent,
      boundConversationIds: new Set(),
      trackedByToolUseId: new Map(),
      resumedRuns: new Map(),
      bgTasks: createBackgroundTaskTrackerState(),
      activeMessageId: messageId,
      timer: null,
    }
    sessionStates.set(parentSessionId, state)
    return state
  }
  if (state.activeMessageId !== messageId) {
    pruneStaleUnboundBackgroundTasks(state.bgTasks)
  }
  state.emitEvent = emitEvent
  state.activeMessageId = messageId
  if (customBrainRoots) state.brainRoots = customBrainRoots
  return state
}

export function noteAntigravitySubagentEvents(
  parentSessionId: string,
  messageId: string,
  mappedEvents: ReadonlyArray<AgentEvent>,
  emitEvent: (event: AgentEvent) => void,
  customBrainRoots?: string[],
): void {
  const hasRelevantEvent = mappedEvents.some(
    (ev) =>
      ev.type === 'content_delta' &&
      ((ev.delta.type === 'tool_use' &&
        (isSubagentToolName(ev.delta.toolName) ||
          ev.delta.toolName === 'SendMessage' ||
          ev.delta.toolName === 'Bash' ||
          ev.delta.toolName === 'Workflow' ||
          ev.delta.toolName.toLowerCase() === 'schedule')) ||
        ev.delta.type === 'tool_result'),
  )
  const existingState = sessionStates.get(parentSessionId)
  if (!hasRelevantEvent && !existingState) return

  const state = getOrCreateSessionState(parentSessionId, messageId, emitEvent, customBrainRoots)

  let notedSubagent = false
  for (const event of mappedEvents) {
    if (event.type !== 'content_delta') continue
    // A message that was not delivered wakes nothing.
    if (event.delta.type === 'tool_result' && event.delta.isError) state.resumedRuns.delete(event.delta.toolUseId)
    if (event.delta.type !== 'tool_use') continue
    if (event.delta.toolName === 'SendMessage') {
      noteSendMessage(state, messageId, event.delta.toolUseId, event.delta.input)
      continue
    }
    if (!isSubagentToolName(event.delta.toolName)) continue

    notedSubagent = true
    if (state.trackedByToolUseId.has(event.delta.toolUseId)) continue

    let description = 'Subagent'
    let isSwarmWorker = false
    let swarmName: string | undefined
    try {
      const parsedIn = JSON.parse(event.delta.input) as Record<string, unknown>
      if (typeof parsedIn.description === 'string' && parsedIn.description.trim()) {
        description = parsedIn.description.trim()
      } else if (typeof parsedIn.subagent_type === 'string' && parsedIn.subagent_type.trim()) {
        description = parsedIn.subagent_type.trim()
      }
      isSwarmWorker = parsedIn.isSwarmWorker === true
      if (isSwarmWorker) {
        const rawName =
          typeof parsedIn.name === 'string' && parsedIn.name.trim()
            ? parsedIn.name.trim()
            : typeof parsedIn.Name === 'string' && parsedIn.Name.trim()
              ? parsedIn.Name.trim()
              : typeof parsedIn.subagent_type === 'string' && parsedIn.subagent_type.trim()
                ? parsedIn.subagent_type.trim()
                : undefined
        swarmName = rawName
      }
    } catch {
      void 0
    }

    const entry: TrackedSubagent = {
      toolUseId: event.delta.toolUseId,
      messageId,
      description,
      startedAtMs: Date.now(),
      ...(isSwarmWorker ? { isSwarmWorker: true, ...(swarmName ? { swarmName } : {}) } : {}),
      lastRawLength: 0,
      completed: false,
    }
    state.trackedByToolUseId.set(event.delta.toolUseId, entry)

    emitEvent({
      type: 'task_started',
      taskId: '',
      toolUseId: event.delta.toolUseId,
      description,
      isBackgrounded: true,
    })
  }

  const notedBg = noteBackgroundTaskMappedEvents(
    state.bgTasks,
    messageId,
    mappedEvents,
    state.emitEvent,
    state.brainRoots,
  )
  if (notedSubagent || notedBg || hasActiveSubagent(state)) {
    syncSessionSubagents(state)
  }
}

export function markAntigravityForegroundTurnEnded(parentSessionId: string): void {
  const state = sessionStates.get(parentSessionId)
  if (!state) return
  syncSessionSubagents(state)
  clearSettledWakeupBackgroundTasks(state.bgTasks, state.emitEvent, state.brainRoots)
  stopPollingTimer(state)
}

export function cancelAntigravitySubagentWakeupWait(parentSessionId: string): boolean {
  const state = sessionStates.get(parentSessionId)
  if (!state) return false
  let hadActive = false
  for (const entry of state.trackedByToolUseId.values()) {
    if (!entry.completed) {
      hadActive = true
      emitStoppedTrackedSubagent(state, entry)
    }
  }
  clearSettledWakeupBackgroundTasks(state.bgTasks, state.emitEvent, state.brainRoots)
  stopPollingTimer(state)
  return hadActive
}

export function disposeAntigravitySubagentTracker(parentSessionId?: string): void {
  if (parentSessionId) {
    const state = sessionStates.get(parentSessionId)
    if (state) {
      stopPollingTimer(state)
      disposeBackgroundTaskTracker(state.bgTasks)
    }
    sessionStates.delete(parentSessionId)
    return
  }
  for (const state of sessionStates.values()) {
    stopPollingTimer(state)
    disposeBackgroundTaskTracker(state.bgTasks)
  }
  sessionStates.clear()
}
