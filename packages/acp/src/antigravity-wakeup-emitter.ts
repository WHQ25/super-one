import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentEvent } from '@superone/shared/agent-types'
import {
  parseAntigravitySubagentTranscript,
  type ParsedAntigravitySubagentTranscript,
  type SpawnedSubagentRef,
} from './antigravity-subagent-transcript'

export interface TrackedSubagent {
  toolUseId: string
  messageId: string
  description: string
  startedAtMs: number
  conversationId?: string
  outputFile?: string
  spawnStepIndex?: number
  isSwarmWorker?: boolean
  swarmName?: string
  lastRawLength: number
  emittedSavedImages?: boolean
  killed?: boolean
  completed: boolean
}

/**
 * A finished subagent that a parent `SendMessage` woke for another run. agy appends
 * that run to the same transcript, after the first run's terminal record, and
 * reports nothing else; its images belong to the turn that sent the message.
 */
export interface ResumedSubagentRun {
  /** The `SendMessage` call. */
  toolUseId: string
  messageId: string
  outputFile: string
  /** Transcript length when the call was seen; the resumed run is what follows. */
  baseline: number
  emittedImageCount: number
}

export interface SubagentSyncContext {
  brainRoots: string[]
  boundConversationIds: Set<string>
  trackedByToolUseId: Map<string, TrackedSubagent>
  resumedRuns: Map<string, ResumedSubagentRun>
  emitEvent: (event: AgentEvent) => void
}

export function syncResumedSubagentRuns(ctx: Pick<SubagentSyncContext, 'resumedRuns' | 'emitEvent'>): void {
  for (const run of ctx.resumedRuns.values()) {
    let raw: string
    try {
      raw = readFileSync(run.outputFile, 'utf8')
    } catch {
      continue
    }
    if (raw.length <= run.baseline) continue
    const parsed = parseAntigravitySubagentTranscript(raw.slice(run.baseline))
    if (parsed.savedImagePaths.length > run.emittedImageCount) {
      run.emittedImageCount = parsed.savedImagePaths.length
      // An empty summary merges into the call's result and keeps the text the model read.
      ctx.emitEvent({
        type: 'content_delta',
        messageId: run.messageId,
        delta: { type: 'tool_result', toolUseId: run.toolUseId, summary: '', savedImagePaths: parsed.savedImagePaths },
      })
    }
    if (parsed.completed) ctx.resumedRuns.delete(run.toolUseId)
  }
}

export function findAntigravityTranscriptPath(
  sessionId: string,
  brainRoots: string[],
  preferFull = false,
): string | null {
  const filenames = preferFull
    ? ['transcript_full.jsonl', 'transcript.jsonl']
    : ['transcript.jsonl', 'transcript_full.jsonl']
  for (const root of brainRoots) {
    for (const filename of filenames) {
      const candidate = join(root, sessionId, '.system_generated', 'logs', filename)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

export function emitStoppedTrackedSubagent(
  ctx: Pick<SubagentSyncContext, 'emitEvent'>,
  entry: TrackedSubagent,
  opts?: { emitToolResult?: boolean },
): void {
  entry.completed = true
  entry.killed = true
  if (opts?.emitToolResult && entry.conversationId) {
    ctx.emitEvent({
      type: 'content_delta',
      messageId: entry.messageId,
      delta: {
        type: 'tool_result',
        toolUseId: entry.toolUseId,
        summary: JSON.stringify({
          subagent_id: entry.conversationId,
          output_file: entry.outputFile ?? '',
          status: 'killed',
        }),
        ...(entry.outputFile ? { outputPath: entry.outputFile } : {}),
        isError: false,
      },
    })
  }
  ctx.emitEvent({
    type: 'task_notification',
    toolUseId: entry.toolUseId,
    taskId: entry.conversationId ?? '',
    taskStatus: 'stopped',
    outputFile: entry.outputFile ?? '',
    summary: entry.description,
  })
}

function formatSubagentSummary(
  taskId: string,
  outputFile: string | undefined,
  savedImagePaths?: string[],
): string {
  return savedImagePaths && savedImagePaths.length > 0
    ? JSON.stringify({
        subagent_id: taskId,
        output_file: outputFile ?? '',
        status: 'generated',
        savedPaths: savedImagePaths,
        provider: 'antigravity',
      })
    : JSON.stringify({ subagent_id: taskId, output_file: outputFile ?? '' })
}

function emitFailedTrackedSubagent(
  ctx: Pick<SubagentSyncContext, 'emitEvent'>,
  entry: TrackedSubagent,
  opts: {
    errorMessage?: string
    parsed?: ParsedAntigravitySubagentTranscript
    durationMs: number
  },
): void {
  entry.completed = true
  const taskId = entry.conversationId ?? entry.toolUseId
  const summary = opts.errorMessage ?? opts.parsed?.summary ?? entry.description
  const resultText = opts.errorMessage ?? opts.parsed?.resultText
  ctx.emitEvent({
    type: 'content_delta',
    messageId: entry.messageId,
    delta: {
      type: 'tool_result',
      toolUseId: entry.toolUseId,
      summary: JSON.stringify({
        subagent_id: taskId,
        output_file: entry.outputFile ?? '',
        status: 'failed',
        ...(opts.errorMessage ? { error: opts.errorMessage } : {}),
      }),
      ...(entry.outputFile ? { outputPath: entry.outputFile } : {}),
      isError: true,
    },
  })
  ctx.emitEvent({
    type: 'task_notification',
    toolUseId: entry.toolUseId,
    taskId,
    taskStatus: 'failed',
    outputFile: entry.outputFile ?? '',
    ...(summary ? { summary } : {}),
    ...(resultText ? { resultText } : {}),
    usage: {
      totalTokens: opts.parsed?.totalTokens ?? 0,
      toolUses: opts.parsed?.toolUses ?? 0,
      durationMs: opts.durationMs,
    },
  })
}

export function syncTrackedSubagentEntries(
  ctx: SubagentSyncContext,
  spawnedRefs: SpawnedSubagentRef[],
  now: number,
  killHints?: { killedAllAtStepIndex?: number; killedSwarmNames?: ReadonlySet<string> },
): void {
  for (const entry of ctx.trackedByToolUseId.values()) {
    if (entry.completed) continue

    if (!entry.conversationId && spawnedRefs.length > 0) {
      const match =
        (entry.isSwarmWorker && entry.swarmName
          ? spawnedRefs.find(
              (ref) =>
                !ctx.boundConversationIds.has(ref.conversationId) &&
                ref.swarmName === entry.swarmName,
            )
          : undefined) ??
        spawnedRefs.find(
          (ref) =>
            !ctx.boundConversationIds.has(ref.conversationId) &&
            (!entry.isSwarmWorker || !ref.swarmName || !entry.swarmName || ref.swarmName === entry.swarmName) &&
            (ref.createdAtMs === undefined || ref.createdAtMs >= entry.startedAtMs - 15_000),
        )
      if (match) {
        ctx.boundConversationIds.add(match.conversationId)
        entry.conversationId = match.conversationId
        entry.spawnStepIndex = match.stepIndex
        entry.outputFile =
          match.outputFile ||
          findAntigravityTranscriptPath(match.conversationId, ctx.brainRoots) ||
          join(ctx.brainRoots[0] ?? '', match.conversationId, '.system_generated', 'logs', 'transcript.jsonl')
        if (match.killedAtStepIndex !== undefined) {
          emitStoppedTrackedSubagent(ctx, entry, { emitToolResult: true })
          continue
        }
        ctx.emitEvent({
          type: 'task_started',
          toolUseId: entry.toolUseId,
          taskId: entry.conversationId,
          taskType: 'local_agent',
          description: entry.description,
          ...(entry.outputFile ? { outputFile: entry.outputFile } : {}),
          isBackgrounded: true,
        })
      }
    }

    const ref = entry.conversationId
      ? spawnedRefs.find((r) => r.conversationId === entry.conversationId)
      : undefined
    if (ref?.killedAtStepIndex !== undefined) {
      emitStoppedTrackedSubagent(ctx, entry, { emitToolResult: true })
      continue
    }
    if (
      !entry.conversationId &&
      entry.isSwarmWorker &&
      (killHints?.killedAllAtStepIndex !== undefined ||
        (entry.swarmName ? killHints?.killedSwarmNames?.has(entry.swarmName) : false))
    ) {
      emitStoppedTrackedSubagent(ctx, entry)
      continue
    }

    const parentFailed = ref?.failedAtStepIndex !== undefined
    let raw = ''
    if (entry.outputFile && existsSync(entry.outputFile)) {
      try {
        raw = readFileSync(entry.outputFile, 'utf8')
      } catch {
        raw = ''
      }
    }

    const hasNewRaw = Boolean(raw && raw.length !== entry.lastRawLength)
    if (!hasNewRaw && !parentFailed) continue

    const parsed = raw ? parseAntigravitySubagentTranscript(raw) : undefined
    const durationMs =
      parsed && parsed.durationMs > 0 ? parsed.durationMs : Math.max(0, now - entry.startedAtMs)
    const taskId = entry.conversationId ?? entry.toolUseId

    if (hasNewRaw && parsed) {
      entry.lastRawLength = raw.length

      if (parsed.inputTokens > 0 || parsed.outputTokens > 0) {
        ctx.emitEvent({
          type: 'subagent_usage',
          messageId: entry.messageId,
          parentToolUseId: entry.toolUseId,
          inputTokens: parsed.inputTokens,
          outputTokens: parsed.outputTokens,
        })
      }

      ctx.emitEvent({
        type: 'task_progress',
        toolUseId: entry.toolUseId,
        taskId,
        description: entry.description,
        ...(parsed.lastToolName ? { lastToolName: parsed.lastToolName } : {}),
        ...(parsed.summary ? { summary: parsed.summary } : {}),
        outputFile: entry.outputFile,
        ...(parsed.toolEntries.length > 0 ? { toolEntries: parsed.toolEntries } : {}),
        usage: { totalTokens: parsed.totalTokens, toolUses: parsed.toolUses, durationMs },
      })

      if (!parsed.completed && !entry.emittedSavedImages && parsed.savedImagePaths.length > 0) {
        entry.emittedSavedImages = true
        ctx.emitEvent({
          type: 'content_delta',
          messageId: entry.messageId,
          delta: {
            type: 'tool_result',
            toolUseId: entry.toolUseId,
            summary: formatSubagentSummary(taskId, entry.outputFile, parsed.savedImagePaths),
            outputPath: entry.outputFile,
            isError: false,
          },
        })
      }
    }

    if (parsed?.completed) {
      entry.completed = true
      ctx.emitEvent({
        type: 'content_delta',
        messageId: entry.messageId,
        delta: {
          type: 'tool_result',
          toolUseId: entry.toolUseId,
          summary: formatSubagentSummary(taskId, entry.outputFile, parsed.savedImagePaths),
          outputPath: entry.outputFile,
          isError: parsed.failed,
        },
      })
      ctx.emitEvent({
        type: 'task_notification',
        toolUseId: entry.toolUseId,
        taskId,
        taskStatus: parsed.failed ? 'failed' : 'completed',
        outputFile: entry.outputFile ?? '',
        ...(parsed.summary ? { summary: parsed.summary } : {}),
        ...(parsed.resultText ? { resultText: parsed.resultText } : {}),
        usage: { totalTokens: parsed.totalTokens, toolUses: parsed.toolUses, durationMs },
      })
      continue
    }

    if (parentFailed) {
      emitFailedTrackedSubagent(ctx, entry, {
        errorMessage: ref.errorMessage,
        parsed,
        durationMs,
      })
    }
  }
}
