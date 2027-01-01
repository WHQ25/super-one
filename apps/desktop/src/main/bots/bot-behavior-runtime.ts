import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  isPipelineParallel,
  normalizePipelineNode,
  type BotBehaviorDryRunTraceEntry,
  type BotBehaviorRunLog,
  type BotDispatchInput,
  type BotPipelineEventType,
  type BotPipelineNode,
  type BotPipelineStep,
  type BotSessionSendInput,
} from '@superone/shared/bot-program'
import {
  BOT_PIPELINE_FILE,
  TaskBudgetController,
  behaviorEntryPath,
  behaviorEntryRelPath,
  botActionsDir,
  botBehaviorsDir,
  executeBotScript,
  listScriptEntries,
  normalizeBehaviorDecision,
  readPipelineManifest,
  snapshotRevision,
} from '@superone/runtime/bot'
import {
  appendBotBehaviorLog,
  deleteBotKv,
  getBotKv,
  listBotKv,
  setBotKv,
} from '../db/db-bot-home'
import { isReservedHostBotKvKey } from './bot-behavior-ops'
import { releasedActions, resolveActionPath } from './bot-program-release'
import { redactSecrets, redactText } from './bot-redaction'
import type {
  BotBehaviorBotMeta,
  BotBehaviorsServiceDeps,
  PipelineExecutionHooks,
  PipelineExecutionResult,
} from './bot-behaviors-service'

function decisionInput<T extends { context?: string }>(input: T): T {
  return typeof input.context === 'string' ? { ...input, context: redactSecrets(input.context) } : input
}

function buildBehaviorExecutionContext(
  deps: BotBehaviorsServiceDeps,
  bot: BotBehaviorBotMeta,
  eventType: BotPipelineEventType,
  event: unknown,
  trace: BotBehaviorDryRunTraceEntry[],
  state: Record<string, unknown>,
  hooks: PipelineExecutionHooks | undefined,
  runtimeDir: string,
  actionsRevision?: string,
): Record<string, unknown> {
  const db = deps.db()
  const workspaceActionsDir = botActionsDir(bot.homePath)
  const assertActive = () => {
    hooks?.signal?.throwIfAborted()
    hooks?.budget?.assertActive()
  }
  const extraDecisions = deps.decisionMethods?.(bot, hooks ?? {})
  const decision = <T, R>(name: string, fn: (input: T) => R) => (input: T) => {
    assertActive()
    trace.push({ kind: 'decision', target: name })
    return fn(input)
  }
  const taskAccess = deps.taskAccess?.(bot.botId)
  return {
    state: Object.freeze({ ...state }),
    bot: {
      info: async () => ({
        botId: bot.botId,
        homePath: bot.homePath,
        behaviorsDir: botBehaviorsDir(bot.homePath),
        actionsDir: workspaceActionsDir,
        ...(bot.userPath ? { userPath: bot.userPath } : {}),
        ...(bot.machinePath ? { machinePath: bot.machinePath } : {}),
        hasDecisionModel: Boolean(bot.spec.decisionModel || bot.spec.decisionModels?.length),
      }),
    },
    kv: {
      get: async (key: string) => {
        if (isReservedHostBotKvKey(key)) return undefined
        const val = getBotKv(db, bot.botId, key)
        trace.push({ kind: 'kv.get', target: key })
        return val
      },
      set: async (key: string, value: unknown) => {
        assertActive()
        if (isReservedHostBotKvKey(key)) {
          throw new Error(`Reserved host control key "${key}" cannot be modified by scripts.`)
        }
        db.transaction(() => {
          setBotKv(db, bot.botId, key, value)
          hooks?.onEffect?.(true)
        })()
        trace.push({ kind: 'kv.set', target: key })
      },
      delete: async (key: string) => {
        assertActive()
        if (isReservedHostBotKvKey(key)) {
          throw new Error(`Reserved host control key "${key}" cannot be deleted by scripts.`)
        }
        db.transaction(() => {
          deleteBotKv(db, bot.botId, key)
          hooks?.onEffect?.(true)
        })()
        trace.push({ kind: 'kv.delete', target: key })
      },
      list: async (prefix?: string) => {
        const entries = listBotKv(db, bot.botId, prefix)
        const filtered: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(entries)) {
          if (!isReservedHostBotKvKey(k)) filtered[k] = v
        }
        return filtered
      },
    },
    decisions: {
      models: async () => [bot.spec.decisionModel, ...(bot.spec.decisionModels ?? [])].filter(Boolean),
      ...(extraDecisions && {
        models: decision('models', extraDecisions.models),
        ask: decision('ask', extraDecisions.ask),
        chooseMany: decision('chooseMany', extraDecisions.chooseMany),
        score: decision('score', extraDecisions.score),
        box: decision('box', extraDecisions.box),
      }),
      boolean: decision('boolean', (input: { prompt: string; context?: string }) =>
        deps.decisionBoolean?.(bot, decisionInput(input), hooks) ?? { answer: null, unresolved: true }),
      choose: decision('choose', (input: { prompt: string; choices: string[]; context?: string }) =>
        deps.decisionChoose?.(bot, decisionInput(input), hooks) ?? { choice: null, unresolved: true }),
    },
    actions: {
      list: async (options?: { revision?: string }) => {
        const dir = releasedActions(runtimeDir, options?.revision ?? actionsRevision)
        return listScriptEntries(dir).map((entry) => entry.file.replace(/\.(ts|mts|cts|js|mjs|cjs)$/i, ''))
      },
      call: async (name: string, payload: unknown, options?: { revision?: string }) => {
        assertActive()
        const rev = options?.revision ?? actionsRevision
        const dir = releasedActions(runtimeDir, rev)
        const { absPath } = resolveActionPath(dir, name)
        hooks?.onEffect?.(true)
        trace.push({ kind: 'action.call', target: rev ? `${name}@${rev}` : name })
        return executeBotScript({
          file: absPath,
          event: payload,
          state,
          cwd: bot.homePath,
          signal: hooks?.signal,
          context: (_, signal) =>
            buildBehaviorExecutionContext(deps, bot, eventType, event, trace, state, { ...hooks, signal }, runtimeDir, rev),
        })
      },
    },
    home: {
      read: async (input?: { limit?: number }) => {
        trace.push({ kind: 'home.read', target: 'read' })
        if (!deps.homeRead) return { entries: [] }
        const res = await deps.homeRead({ bot, limit: input?.limit })
        if (Array.isArray(res)) return { entries: res }
        return {
          entries: res.entries,
          ...(res.reactions && res.reactions.length > 0 ? { reactions: res.reactions } : {}),
        }
      },
      post: async (payload: unknown) => {
        assertActive()
        hooks?.onEffect?.()
        trace.push({ kind: 'home.post', target: 'post' })
        if (hooks?.homePost) return hooks.homePost(payload)
        if (!deps.homePost) return { status: 'skipped', reason: 'home_post_unavailable' }
        return deps.homePost({ bot, event, payload })
      },
    },
    tasks: {
      list: (options?: { limit?: number; parentInvocationId?: string; batchId?: string }) => {
        trace.push({ kind: 'tasks.list', target: 'list' })
        return taskAccess?.list(options) ?? []
      },
      inspect: (taskId: string) => {
        trace.push({ kind: 'tasks.inspect', target: taskId })
        return taskAccess?.inspect(taskId) ?? null
      },
      cancel: async (taskId: string) => {
        assertActive()
        if (!taskAccess) throw new Error('Task cancellation unavailable')
        trace.push({ kind: 'tasks.cancel', target: taskId })
        hooks?.onEffect?.(true)
        return taskAccess.cancel(taskId)
      },
    },
    sessions: {
      dispatch: async (payload: BotDispatchInput) => {
        assertActive()
        const key = hooks?.nextDispatchKey?.() ?? randomUUID()
        trace.push({ kind: 'sessions.dispatch', target: String(payload?.tasks?.length ?? 0) })
        if (hooks?.sessionsDispatch) return hooks.sessionsDispatch(payload, key, hooks.signal)
        if (!deps.dispatchTasks) throw new Error('Task dispatch unavailable')
        return deps.dispatchTasks(bot.botId, payload, key, hooks?.signal)
      },
      list: async (input?: { role?: string; parentSessionId?: string; readyToSettle?: boolean; limit?: number }) => {
        trace.push({ kind: 'sessions.list', target: input?.role ?? 'home' })
        if (!deps.sessionsList) return []
        return deps.sessionsList({
          bot,
          ...(input?.role ? { role: input.role } : {}),
          ...(input?.readyToSettle === true ? { readyToSettle: true } : {}),
          ...(input?.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
          ...(input?.limit !== undefined ? { limit: input.limit } : {}),
        })
      },
      settle: async (sessionId: string, minIdleMs = 0, readyToSettleAt?: string) => {
        assertActive()
        trace.push({ kind: 'sessions.settle', target: sessionId, detail: { minIdleMs, readyToSettleAt } })
        const settled = deps.sessionSettle?.(bot.botId, sessionId, minIdleMs, readyToSettleAt) ?? false
        if (settled) hooks?.onEffect?.(true)
        return settled
      },
      inspect: async (sessionId: string) => {
        trace.push({ kind: 'sessions.inspect', target: sessionId })
        if (!deps.sessionInspect) return null
        return deps.sessionInspect({ bot, sessionId })
      },
      read: async (sessionId: string, input?: { roles?: string[]; limit?: number; includeFirst?: boolean }) => {
        trace.push({ kind: 'sessions.read', target: sessionId })
        if (!deps.sessionRead) return null
        return deps.sessionRead({
          bot,
          sessionId,
          ...(input?.roles ? { roles: input.roles } : {}),
          ...(input?.limit !== undefined ? { limit: input.limit } : {}),
          ...(input?.includeFirst !== undefined ? { includeFirst: input.includeFirst } : {}),
        })
      },
      send: async (payload: BotSessionSendInput) => {
        assertActive()
        hooks?.onEffect?.()
        trace.push({ kind: 'sessions.send', target: payload?.target?.kind ?? 'new' })
        if (hooks?.sessionsSend) return hooks.sessionsSend(payload)
        if (!deps.sessionsSend) throw new Error('Session dispatch unavailable')
        return deps.sessionsSend({ bot, event, payload })
      },
      spawn: async (input: { title?: string; prompt: string; sources?: string[]; ack?: { key: string; value: unknown } }) => {
        assertActive()
        hooks?.onEffect?.()
        trace.push({ kind: 'sessions.spawn', target: 'spawn' })
        if (!deps.sessionSpawn) throw new Error('Learning sessions unavailable')
        return deps.sessionSpawn({
          bot,
          title: input?.title,
          prompt: input?.prompt ?? '',
          eventType,
          hooks,
          event,
          sources: input.sources,
          ack: input.ack,
        })
      },
      notify: async (input: { sessionId: string; message: string; sources?: string[] }) => {
        assertActive()
        hooks?.onEffect?.()
        trace.push({ kind: 'sessions.notify', target: input?.sessionId ?? 'notify' })
        if (!deps.sessionNotify) throw new Error('Session notifications unavailable')
        return deps.sessionNotify({
          bot,
          sessionId: input?.sessionId ?? '',
          message: input?.message ?? '',
          sources: input?.sources,
        })
      },
    },
  }
}

async function runBehaviorNode(
  deps: BotBehaviorsServiceDeps,
  activeErrors: Map<string, string>,
  bot: BotBehaviorBotMeta,
  behaviorsDir: string,
  eventType: BotPipelineEventType,
  node: BotPipelineNode,
  event: unknown,
  state: Record<string, unknown>,
  hooks?: PipelineExecutionHooks,
): Promise<{ log: BotBehaviorRunLog; decision?: ReturnType<typeof normalizeBehaviorDecision> }> {
  const started = Date.now()
  const trace: BotBehaviorDryRunTraceEntry[] = []
  const rel = behaviorEntryRelPath(node.id)
  const absPath = behaviorEntryPath(behaviorsDir, node.id)
  try {
    hooks?.signal?.throwIfAborted()
    if (!existsSync(absPath)) throw new Error(`Behavior file not found: behaviors/${rel}`)
    let dispatchIndex = 0
    const eventKey = (event as { eventId?: string })?.eventId ?? randomUUID()
    const nextDispatchKey = () => JSON.stringify([eventKey, node.id, dispatchIndex++])
    const raw = await executeBotScript({
      file: absPath,
      type: eventType,
      event,
      state,
      cwd: bot.homePath,
      signal: hooks?.signal,
      context: (revision, signal) =>
        buildBehaviorExecutionContext(
          deps,
          bot,
          eventType,
          event,
          trace,
          state,
          { ...hooks, signal, nextDispatchKey },
          behaviorsDir,
          revision,
        ),
    })
    const decision = normalizeBehaviorDecision(raw)
    const status: BotBehaviorRunLog['status'] = decision.action === 'stop' ? 'stopped' : 'completed'
    const log: BotBehaviorRunLog = {
      id: `blog_${randomUUID()}`,
      botId: bot.botId,
      eventType,
      behaviorId: node.id,
      behaviorFile: rel,
      revisionId: snapshotRevision(behaviorsDir),
      status,
      action: decision.action,
      durationMs: Date.now() - started,
      ...(trace.length > 0 ? { trace } : {}),
      createdAt: new Date().toISOString(),
    }
    appendBotBehaviorLog(deps.db(), log)
    return { log, decision }
  } catch (err) {
    const error = redactText(err instanceof Error ? err.message : String(err))
    activeErrors.set(bot.botId, `${rel}: ${error}`)
    const log: BotBehaviorRunLog = {
      id: `blog_${randomUUID()}`,
      botId: bot.botId,
      eventType,
      behaviorId: node.id,
      behaviorFile: rel,
      revisionId: snapshotRevision(behaviorsDir),
      status: 'failed',
      durationMs: Date.now() - started,
      error,
      ...(trace.length > 0 ? { trace } : {}),
      createdAt: new Date().toISOString(),
    }
    appendBotBehaviorLog(deps.db(), log)
    return { log }
  }
}

export async function executeBotBehaviorPipeline(
  deps: BotBehaviorsServiceDeps,
  activeErrors: Map<string, string>,
  bot: BotBehaviorBotMeta,
  runtimeDir: string,
  eventType: BotPipelineEventType,
  event: unknown,
  hooks?: PipelineExecutionHooks,
): Promise<PipelineExecutionResult> {
  hooks?.signal?.throwIfAborted()
  hooks?.onRevision?.(snapshotRevision(runtimeDir))
  const manifestResult = readPipelineManifest(runtimeDir)
  if (!manifestResult.ok) {
    const error = redactText(`${BOT_PIPELINE_FILE}: ${manifestResult.error}`)
    activeErrors.set(bot.botId, error)
    const log: BotBehaviorRunLog = {
      id: `blog_${randomUUID()}`,
      botId: bot.botId,
      eventType,
      behaviorId: 'pipeline',
      behaviorFile: BOT_PIPELINE_FILE,
      revisionId: snapshotRevision(runtimeDir),
      status: 'failed',
      durationMs: 0,
      error,
      createdAt: new Date().toISOString(),
    }
    appendBotBehaviorLog(deps.db(), log)
    deps.onChanged?.(bot.botId)
    return { eventType, stopped: false, pipelineError: true, error, runs: [log] }
  }

  const runSequence = async (
    steps: BotPipelineStep[],
    inheritedState: Record<string, unknown>,
  ): Promise<{ runs: BotBehaviorRunLog[]; stopped: boolean; firstError?: string }> => {
    const runs: BotBehaviorRunLog[] = []
    let currentState = inheritedState
    let firstError: string | undefined
    for (const step of steps) {
      if (isPipelineParallel(step)) {
        const settled = await Promise.all(step.parallel.map((branch) => runSequence(branch, currentState)))
        let stopped = false
        for (const branch of settled) {
          runs.push(...branch.runs)
          if (branch.stopped) stopped = true
          if (!firstError && branch.firstError) firstError = branch.firstError
        }
        return { runs, stopped, ...(firstError ? { firstError } : {}) }
      }
      const node = normalizePipelineNode(step)
      if (node.enabled === false) continue
      const { log, decision } = await runBehaviorNode(
        deps,
        activeErrors,
        bot,
        runtimeDir,
        eventType,
        node,
        event,
        currentState,
        hooks,
      )
      runs.push(log)
      if (log.status === 'failed') return { runs, stopped: false, firstError: log.error ?? 'Behavior failed' }
      if (decision?.action === 'stop') return { runs, stopped: true, ...(firstError ? { firstError } : {}) }
      if (decision?.action === 'continue' && decision.state) currentState = { ...currentState, ...decision.state }
    }
    return { runs, stopped: false, ...(firstError ? { firstError } : {}) }
  }

  const steps = manifestResult.value[eventType]
  if (!steps || steps.length === 0) return { eventType, stopped: false, runs: [] }

  const eventBudget = !hooks?.budget && bot.spec.budget ? new TaskBudgetController(bot.spec.budget) : undefined
  if (eventBudget) {
    const signal = hooks?.signal ? AbortSignal.any([hooks.signal, eventBudget.signal]) : eventBudget.signal
    hooks = { ...hooks, budget: eventBudget, signal }
  }
  const result = await runSequence(steps, {}).finally(() => eventBudget?.dispose())

  if (!result.firstError && activeErrors.has(bot.botId) && result.runs.every((r) => r.status !== 'failed')) {
    activeErrors.delete(bot.botId)
  }
  if (result.runs.length > 0) deps.onChanged?.(bot.botId)
  return {
    eventType,
    stopped: result.stopped,
    ...(result.firstError ? { error: result.firstError } : {}),
    runs: result.runs,
  }
}
