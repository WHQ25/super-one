import { redactSecrets, redactText } from './bot-redaction'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  actionsChanged,
  commitPrograms,
  releasedActions,
  resolveActionPath,
  verifyRelease,
} from './bot-program-release'
import type Database from 'better-sqlite3'
import type { BotSpec } from '@superone/shared/bot'
import type {
  BotActionItemView,
  BotBehaviorDryRunResult,
  BotBehaviorDryRunTraceEntry,
  BotBehaviorItemView,
  BotBehaviorMode,
  BotBehaviorPipelineDryRunResult,
  BotBehaviorRunLog,
  BotBehaviorTestResult,
  BotBehaviorViewRef,
  BotBehaviorsSummary,
  BotBehaviorsView,
  BotContextInspectResult,
  BotDispatchInput,
  BotDispatchResult,
  BotPipelineEventType,
  BotPipelineManifest,
  BotPipelineNode,
  BotPipelineStep,
  BotSessionListItem,
  BotSessionReadResult,
  BotSessionSendInput,
  BotSessionSendResult,
} from '@superone/shared/bot-program'
import { flattenPipelineNodes, isPipelineParallel, normalizePipelineNode } from '@superone/shared/bot-program'
import {
  TaskBudgetController,
  BOT_PIPELINE_EVENTS,
  BOT_PIPELINE_FILE,
  behaviorEntryPath,
  behaviorEntryRelPath,
  botActionsDir,
  botBehaviorsDir,
  buildBehaviorRebasePrompt,
  dryRunBehaviorFile,
  dryRunBehaviorPipeline,
  ensureActionsRepo,
  ensureBehaviorRepo,
  executeBotScript,
  snapshotRevision,
  getBehaviorRepoStatus,
  listScriptEntries,
  normalizeBehaviorDecision,
  readPipelineManifest,
  resolveActionView,
  resolveBehaviorEventView,
  resolveBehaviorRefDir,
  resolveBehaviorRuntimeDir,
  rollbackBehaviorRepo,
  runBehaviorTestFiles,
  writePipelineManifest,
} from '@superone/runtime/bot'
import {
  appendBotBehaviorLog,
  clearBotBehaviorLogs,
  deleteBotKv,
  getBotKv,
  listBotBehaviorLogs,
  listBotKv,
  setBotKv,
} from '../db/db-bot-home'

export interface BotBehaviorBotMeta {
  botId: string
  homePath: string
  spec: BotSpec
  userPath?: string
  machinePath?: string
}

export interface BotBehaviorReactionSummary {
  id?: string
  sessionId?: string
  messageId?: string
  emoji: string
  sentiment?: string
  messageExcerpt?: string
  createdAt?: string
}

export type BotBehaviorHomeReadResult =
  | Array<{ role: string; text: string }>
  | { entries: Array<{ role: string; text: string }>; reactions?: BotBehaviorReactionSummary[] }

export interface BotBehaviorsServiceDeps {
  db: () => Database.Database
  resolveBot: (botId: string) => BotBehaviorBotMeta | null
  decisionMethods?: typeof import('./bot-decisions').decisionMethods
  dispatchTasks?: (botId: string, payload: BotDispatchInput, key: string, signal?: AbortSignal) => Promise<BotDispatchResult>
  taskAccess?: (botId: string) => {
    list: (options?: { limit?: number; parentInvocationId?: string; batchId?: string }) => unknown
    inspect: (taskId: string) => unknown
    cancel: (taskId: string) => Promise<unknown>
  }
  decisionBoolean?: (
    bot: BotBehaviorBotMeta,
    input: { prompt: string; context?: string },
    options?: Pick<PipelineExecutionHooks, 'budget' | 'signal'>,
  ) => Promise<{ answer: boolean | null; unresolved: boolean }>
  decisionChoose?: (
    bot: BotBehaviorBotMeta,
    input: { prompt: string; choices: string[]; context?: string },
    options?: Pick<PipelineExecutionHooks, 'budget' | 'signal'>,
  ) => Promise<{ choice: string | null; unresolved: boolean }>
  homePost?: (input: { bot: BotBehaviorBotMeta; event: unknown; payload: unknown }) => Promise<unknown>
  homeRead?: (input: {
    bot: BotBehaviorBotMeta
    limit?: number
  }) => Promise<BotBehaviorHomeReadResult> | BotBehaviorHomeReadResult
  sessionsList?: (input: {
    bot: BotBehaviorBotMeta
    role?: string
    parentSessionId?: string
    readyToSettle?: boolean
    limit?: number
  }) => Promise<BotSessionListItem[]> | BotSessionListItem[]
  sessionSettle?: (botId: string, sessionId: string, minIdleMs: number, readyToSettleAt?: string) => boolean
  sessionInspect?: (input: {
    bot: BotBehaviorBotMeta
    sessionId: string
  }) => Promise<BotContextInspectResult | null>
  sessionRead?: (input: {
    bot: BotBehaviorBotMeta
    sessionId: string
    roles?: string[]
    limit?: number
    includeFirst?: boolean
  }) => Promise<BotSessionReadResult | null>
  sessionsSend?: (input: {
    bot: BotBehaviorBotMeta
    event: unknown
    payload: BotSessionSendInput
  }) => Promise<BotSessionSendResult>
  sessionSpawn?: (input: {
    bot: BotBehaviorBotMeta
    title?: string
    prompt: string
    eventType?: BotPipelineEventType
    event: unknown
    hooks?: PipelineExecutionHooks
    sources?: string[]
    ack?: { key: string; value: unknown }
  }) => Promise<{ sessionId?: string; summary?: string }>
  sessionNotify?: (input: {
    bot: BotBehaviorBotMeta
    sessionId: string
    message: string
    sources?: string[]
  }) => Promise<{ delivered: boolean; sessionId: string }>
  startRebaseSession?: (input: {
    bot: BotBehaviorBotMeta
    behaviorsDir: string
    prompt: string
  }) => Promise<{ sessionId?: string }>
  onPublishing?: (botId: string, sessionId: string, hash: string) => void
  onVerification?: (botId: string, sessionId: string | undefined, revision: string | undefined, passed: boolean) => void
  checkActivation?: (botId: string, sessionId?: string) => void
  onChanged?: (botId: string) => void
}

const BEHAVIORS_MODE_KV_KEY = 'behaviors.mode'

export interface PipelineExecutionHooks {
  signal?: AbortSignal
  budget?: TaskBudgetController
  invocationId?: string
  onRevision?: (revision: string) => void
  onEffect?: (durable?: boolean) => void
  homePost?: (payload: unknown) => Promise<unknown>
  sessionsDispatch?: (payload: BotDispatchInput, key: string, signal?: AbortSignal) => Promise<BotDispatchResult>
  nextDispatchKey?: () => string
  sessionsSend?: (payload: BotSessionSendInput) => Promise<BotSessionSendResult>
}

export interface PipelineExecutionResult {
  eventType: BotPipelineEventType
  stopped: boolean
  pipelineError?: boolean
  error?: string
  runs: BotBehaviorRunLog[]
}

function countAgentSkills(homePath: string): number {
  const dir = join(homePath, '.agents', 'skills')
  if (!existsSync(dir)) return 0
  try {
    return readdirSync(dir, { withFileTypes: true }).filter(
      (entry) => entry.isDirectory() && !entry.name.startsWith('.'),
    ).length
  } catch {
    return 0
  }
}

// A decision can use another provider. Keep the routing budget intact while
// masking recognizable credentials in the request and its history.
function decisionInput<T extends { context?: string }>(input: T): T {
  return typeof input.context === 'string' ? { ...input, context: redactSecrets(input.context) } : input
}

export class BotBehaviorsService {
  private readonly lastTests = new Map<string, { ok: boolean; error?: string }>()
  private readonly activeErrors = new Map<string, string>()

  constructor(private readonly deps: BotBehaviorsServiceDeps) {}

  async ensureWorkspace(botHomePath: string) {
    const repo = await ensureBehaviorRepo(botHomePath)
    const actions = await ensureActionsRepo(botHomePath)
    return {
      behaviorsDir: repo.behaviorsDir,
      actionsDir: actions.actionsDir,
      pipelinePath: join(repo.behaviorsDir, BOT_PIPELINE_FILE),
    }
  }

  getMode(botId: string): BotBehaviorMode {
    const raw = getBotKv(this.deps.db(), botId, BEHAVIORS_MODE_KV_KEY)
    return raw === 'default' ? 'default' : 'custom'
  }

  async hasEventSubscription(botId: string, eventType: BotPipelineEventType): Promise<boolean> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) return false
    const behaviorsDir = botBehaviorsDir(bot.homePath)
    if (!existsSync(behaviorsDir)) return false
    const runtimeDir = await resolveBehaviorRuntimeDir(bot.homePath, this.getMode(botId))
    const manifestResult = readPipelineManifest(runtimeDir)
    if (!manifestResult.ok) return false
    const steps = manifestResult.value[eventType]
    if (!steps || steps.length === 0) return false
    return flattenPipelineNodes(steps).some((node) => node.enabled !== false)
  }

  private testKey(botId: string, scope: 'behaviors' | 'actions', file: string): string {
    return `${botId}:${scope}:${file}`
  }

  private buildContext(
    bot: BotBehaviorBotMeta,
    eventType: BotPipelineEventType,
    event: unknown,
    trace: BotBehaviorDryRunTraceEntry[],
    state: Record<string, unknown>,
    hooks: PipelineExecutionHooks | undefined,
    runtimeDir: string,
    actionsRevision?: string,
  ): Record<string, unknown> {
    const db = this.deps.db()
    const workspaceActionsDir = botActionsDir(bot.homePath)
    const assertActive = () => {
      hooks?.signal?.throwIfAborted()
      hooks?.budget?.assertActive()
    }
    const extraDecisions = this.deps.decisionMethods?.(bot, hooks ?? {})
    const decision = <T, R>(name: string, fn: (input: T) => R) => (input: T) => {
      assertActive()
      trace.push({ kind: 'decision', target: name })
      return fn(input)
    }
    const taskAccess = this.deps.taskAccess?.(bot.botId)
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
          const val = getBotKv(db, bot.botId, key)
          trace.push({ kind: 'kv.get', target: key })
          return val
        },
        set: async (key: string, value: unknown) => {
          assertActive()
          db.transaction(() => {
            setBotKv(db, bot.botId, key, value)
            hooks?.onEffect?.(true)
          })()
          trace.push({ kind: 'kv.set', target: key })
        },
        delete: async (key: string) => {
          assertActive()
          db.transaction(() => {
            deleteBotKv(db, bot.botId, key)
            hooks?.onEffect?.(true)
          })()
          trace.push({ kind: 'kv.delete', target: key })
        },
        list: async (prefix?: string) => listBotKv(db, bot.botId, prefix),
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
          this.deps.decisionBoolean?.(bot, decisionInput(input), hooks) ?? { answer: null, unresolved: true }),
        choose: decision('choose', (input: { prompt: string; choices: string[]; context?: string }) =>
          this.deps.decisionChoose?.(bot, decisionInput(input), hooks) ?? { choice: null, unresolved: true }),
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
              this.buildContext(bot, eventType, event, trace, state, { ...hooks, signal }, runtimeDir, rev),
          })
        },
      },
      home: {
        read: async (input?: { limit?: number }) => {
          trace.push({ kind: 'home.read', target: 'read' })
          if (!this.deps.homeRead) return { entries: [] }
          const res = await this.deps.homeRead({ bot, limit: input?.limit })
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
          if (!this.deps.homePost) return { status: 'skipped', reason: 'home_post_unavailable' }
          return this.deps.homePost({ bot, event, payload })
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
          if (!this.deps.dispatchTasks) throw new Error('Task dispatch unavailable')
          return this.deps.dispatchTasks(bot.botId, payload, key, hooks?.signal)
        },
        list: async (input?: { role?: string; parentSessionId?: string; readyToSettle?: boolean; limit?: number }) => {
          trace.push({ kind: 'sessions.list', target: input?.role ?? 'home' })
          if (!this.deps.sessionsList) return []
          return this.deps.sessionsList({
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
          const settled = this.deps.sessionSettle?.(bot.botId, sessionId, minIdleMs, readyToSettleAt) ?? false
          if (settled) hooks?.onEffect?.(true)
          return settled
        },
        inspect: async (sessionId: string) => {
          trace.push({ kind: 'sessions.inspect', target: sessionId })
          if (!this.deps.sessionInspect) return null
          return this.deps.sessionInspect({ bot, sessionId })
        },
        read: async (sessionId: string, input?: { roles?: string[]; limit?: number; includeFirst?: boolean }) => {
          trace.push({ kind: 'sessions.read', target: sessionId })
          if (!this.deps.sessionRead) return null
          return this.deps.sessionRead({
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
          if (!this.deps.sessionsSend) throw new Error('Session dispatch unavailable')
          return this.deps.sessionsSend({ bot, event, payload })
        },
        spawn: async (input: {
          title?: string
          prompt: string
          sources?: string[]
          ack?: { key: string; value: unknown }
        }) => {
          assertActive()
          hooks?.onEffect?.()
          trace.push({ kind: 'sessions.spawn', target: 'spawn' })
          if (!this.deps.sessionSpawn) throw new Error('Learning sessions unavailable')
          return this.deps.sessionSpawn({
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
        notify: async (input: {
          sessionId: string
          message: string
          sources?: string[]
        }) => {
          assertActive()
          hooks?.onEffect?.()
          trace.push({ kind: 'sessions.notify', target: input?.sessionId ?? 'notify' })
          if (!this.deps.sessionNotify) throw new Error('Session notifications unavailable')
          return this.deps.sessionNotify({
            bot,
            sessionId: input?.sessionId ?? '',
            message: input?.message ?? '',
            sources: input?.sources,
          })
        },
      },
    }
  }

  private async runNode(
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
          this.buildContext(bot, eventType, event, trace, state, { ...hooks, signal, nextDispatchKey }, behaviorsDir, revision),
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
      appendBotBehaviorLog(this.deps.db(), log)
      return { log, decision }
    } catch (err) {
      const error = redactText(err instanceof Error ? err.message : String(err))
      this.activeErrors.set(bot.botId, `${rel}: ${error}`)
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
      appendBotBehaviorLog(this.deps.db(), log)
      return { log }
    }
  }

  async executePipeline(
    botId: string,
    eventType: BotPipelineEventType,
    event: unknown,
    hooks?: PipelineExecutionHooks,
  ): Promise<PipelineExecutionResult> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) return { eventType, stopped: false, runs: [] }
    await this.ensureWorkspace(bot.homePath)
    hooks?.signal?.throwIfAborted()
    const runtimeDir = await resolveBehaviorRuntimeDir(bot.homePath, this.getMode(botId))
    hooks?.signal?.throwIfAborted()
    hooks?.onRevision?.(snapshotRevision(runtimeDir))
    const manifestResult = readPipelineManifest(runtimeDir)
    if (!manifestResult.ok) {
      const error = redactText(`${BOT_PIPELINE_FILE}: ${manifestResult.error}`)
      this.activeErrors.set(botId, error)
      const log: BotBehaviorRunLog = {
        id: `blog_${randomUUID()}`,
        botId,
        eventType,
        behaviorId: 'pipeline',
        behaviorFile: BOT_PIPELINE_FILE,
        revisionId: snapshotRevision(runtimeDir),
        status: 'failed',
        durationMs: 0,
        error,
        createdAt: new Date().toISOString(),
      }
      appendBotBehaviorLog(this.deps.db(), log)
      this.deps.onChanged?.(botId)
      return { eventType, stopped: false, pipelineError: true, error, runs: [log] }
    }

    interface BranchResult {
      runs: BotBehaviorRunLog[]
      stopped: boolean
      firstError?: string
    }

    const runSequence = async (
      steps: BotPipelineStep[],
      inheritedState: Record<string, unknown>,
    ): Promise<BranchResult> => {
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
        const { log, decision } = await this.runNode(bot, runtimeDir, eventType, node, event, currentState, hooks)
        runs.push(log)
        if (log.status === 'failed') return { runs, stopped: false, firstError: log.error ?? 'Behavior failed' }
        if (decision?.action === 'stop') {
          return { runs, stopped: true, ...(firstError ? { firstError } : {}) }
        }
        if (decision?.action === 'continue' && decision.state) {
          currentState = { ...currentState, ...decision.state }
        }
      }
      return { runs, stopped: false, ...(firstError ? { firstError } : {}) }
    }

    const steps = manifestResult.value[eventType]
    if (!steps || steps.length === 0) {
      return { eventType, stopped: false, runs: [] }
    }

    const eventBudget = !hooks?.budget && bot.spec.budget ? new TaskBudgetController(bot.spec.budget) : undefined
    if (eventBudget) {
      const signal = hooks?.signal ? AbortSignal.any([hooks.signal, eventBudget.signal]) : eventBudget.signal
      hooks = { ...hooks, budget: eventBudget, signal }
    }
    const result = await runSequence(steps, {}).finally(() => eventBudget?.dispose())

    if (!result.firstError && this.activeErrors.has(botId) && result.runs.every((r) => r.status !== 'failed')) {
      this.activeErrors.delete(botId)
    }
    if (result.runs.length > 0) this.deps.onChanged?.(botId)
    return {
      eventType,
      stopped: result.stopped,
      ...(result.firstError ? { error: result.firstError } : {}),
      runs: result.runs,
    }
  }

  async getView(botId: string, ref?: BotBehaviorViewRef): Promise<BotBehaviorsView> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    const { behaviorsDir, actionsDir } = await this.ensureWorkspace(bot.homePath)
    const mode = this.getMode(botId)
    const repo = await getBehaviorRepoStatus(behaviorsDir, mode)
    if (actionsChanged(bot.homePath)) repo.dirty = repo.undeployedChanges = true
    const selectedRef: BotBehaviorViewRef =
      ref ??
      (mode === 'default'
        ? { kind: 'default' }
        : repo.dirty
          ? { kind: 'draft' }
          : repo.deployedCommit
            ? { kind: 'revision', hash: repo.deployedCommit }
            : repo.revisions[0]
              ? { kind: 'revision', hash: repo.revisions[0].hash }
              : { kind: 'draft' })
    let displayDir = behaviorsDir
    try {
      displayDir = await resolveBehaviorRefDir(bot.homePath, selectedRef)
    } catch {
      displayDir = behaviorsDir
    }
    const isDraftView = selectedRef.kind === 'draft'
    const manifestResult = readPipelineManifest(displayDir)
    const pipeline: BotPipelineManifest = manifestResult.ok
      ? manifestResult.value
      : {}
    const logs = listBotBehaviorLogs(this.deps.db(), botId, { limit: 200 })
    const latestByEventAndId = new Map<string, BotBehaviorRunLog>()
    for (const log of logs) {
      const key = `${log.eventType}:${log.behaviorId}`
      if (!latestByEventAndId.has(key)) latestByEventAndId.set(key, log)
    }
    const behaviors: BotBehaviorItemView[] = []
    for (const eventType of BOT_PIPELINE_EVENTS) {
      for (const node of flattenPipelineNodes(pipeline[eventType] ?? [])) {
        const rel = behaviorEntryRelPath(node.id)
        const eventView = resolveBehaviorEventView(displayDir, node.id, eventType)
        const testRel = eventView.testFile
        const latest = latestByEventAndId.get(`${eventType}:${node.id}`)
        const testState = testRel ? this.lastTests.get(this.testKey(botId, 'behaviors', testRel)) : undefined
        behaviors.push({
          id: node.id,
          file: rel,
          ...(eventView.name ? { name: eventView.name } : {}),
          ...(eventView.description ? { description: eventView.description } : {}),
          ...(eventView.actionsRevision ? { actionsRevision: eventView.actionsRevision } : {}),
          ...(eventView.timeoutMs !== undefined ? { timeoutMs: eventView.timeoutMs } : {}),
          absPath: behaviorEntryPath(behaviorsDir, node.id),
          handlerFile: eventView.handlerFile,
          handlerAbsPath: join(isDraftView ? behaviorsDir : displayDir, eventView.handlerFile),
          ...(eventView.source !== undefined ? { source: eventView.source } : {}),
          eventType,
          enabled: node.enabled !== false,
          ...(testRel
            ? {
                testFile: testRel,
                testAbsPath: join(isDraftView ? behaviorsDir : displayDir, testRel),
                ...(eventView.testSource !== undefined ? { testSource: eventView.testSource } : {}),
              }
            : {}),
          ...(latest
            ? {
                lastStatus: latest.status,
                lastRunAt: latest.createdAt,
                lastDurationMs: latest.durationMs,
                ...(latest.error ? { lastError: latest.error } : {}),
                ...(latest.action ? { lastAction: latest.action } : {}),
              }
            : {}),
          ...(testState
            ? { lastTestOk: testState.ok, ...(testState.error ? { lastTestError: testState.error } : {}) }
            : {}),
        })
      }
    }
    const actions: BotActionItemView[] = listScriptEntries(actionsDir).map((item) => {
      const testState = item.testFile ? this.lastTests.get(this.testKey(botId, 'actions', item.testFile)) : undefined
      const detail = resolveActionView(actionsDir, item.file, item.testFile)
      return {
        name: item.file.replace(/\.(ts|mts|cts|js|mjs|cjs)$/i, ''),
        ...(detail.displayName ? { displayName: detail.displayName } : {}),
        ...(detail.description ? { description: detail.description } : {}),
        file: item.file,
        absPath: join(actionsDir, item.file),
        ...(detail.source !== undefined ? { source: detail.source } : {}),
        ...(item.testFile
          ? {
              testFile: item.testFile,
              testAbsPath: join(actionsDir, item.testFile),
              ...(detail.testSource !== undefined ? { testSource: detail.testSource } : {}),
            }
          : {}),
        ...(testState
          ? { lastTestOk: testState.ok, ...(testState.error ? { lastTestError: testState.error } : {}) }
          : {}),
      }
    })
    return {
      botId,
      homePath: bot.homePath,
      behaviorsDir,
      actionsDir,
      pipelinePath: join(displayDir, BOT_PIPELINE_FILE),
      pipeline,
      ...(manifestResult.ok ? {} : { pipelineError: manifestResult.error }),
      ...(this.activeErrors.get(botId) ? { activeError: this.activeErrors.get(botId) } : {}),
      behaviors,
      actions,
      logs,
      skillCount: countAgentSkills(bot.homePath),
      repo,
      selectedRef,
    }
  }

  async getSummary(botId: string): Promise<BotBehaviorsSummary> {
    const view = await this.getView(botId)
    return {
      enabledBehaviors: view.behaviors.filter((b) => b.enabled).length,
      totalBehaviors: view.behaviors.length,
      actions: view.actions.length,
      skills: view.skillCount,
      hasError: Boolean(
        view.pipelineError || view.activeError || view.behaviors.some((b) => b.lastStatus === 'failed'),
      ),
    }
  }

  async savePipeline(botId: string, pipeline: BotPipelineManifest): Promise<BotBehaviorsView> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    const { behaviorsDir } = await this.ensureWorkspace(bot.homePath)
    writePipelineManifest(behaviorsDir, pipeline)
    this.activeErrors.delete(botId)
    this.deps.onChanged?.(botId)
    return this.getView(botId)
  }

  async runTests(botId: string, scope: 'behaviors' | 'actions', file?: string): Promise<BotBehaviorTestResult> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    await this.ensureWorkspace(bot.homePath)
    const result = await runBehaviorTestFiles({ botHomePath: bot.homePath, scope, file })
    for (const item of result.files) {
      this.lastTests.set(this.testKey(botId, scope, item.file), {
        ok: item.ok,
        ...(item.error ? { error: item.error } : {}),
      })
    }
    this.deps.onChanged?.(botId)
    return result
  }

  async dryRun(
    botId: string,
    input: {
      scope: 'behaviors' | 'actions'
      file: string
      event?: unknown
      state?: Record<string, unknown>
      initialKv?: Record<string, unknown>
    },
  ): Promise<BotBehaviorDryRunResult> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    await this.ensureWorkspace(bot.homePath)
    return dryRunBehaviorFile({
      botHomePath: bot.homePath,
      scope: input.scope,
      file: input.file,
      event: input.event,
      state: input.state,
      initialKv: input.initialKv,
      botInfo: {
        botId: bot.botId,
        homePath: bot.homePath,
        behaviorsDir: botBehaviorsDir(bot.homePath),
        actionsDir: botActionsDir(bot.homePath),
        ...(bot.userPath ? { userPath: bot.userPath } : {}),
        ...(bot.machinePath ? { machinePath: bot.machinePath } : {}),
        hasDecisionModel: Boolean(bot.spec.decisionModel || bot.spec.decisionModels?.length),
      },
    })
  }

  async dryRunPipeline(
    botId: string,
    input: {
      eventType: BotPipelineEventType
      event?: unknown
      state?: Record<string, unknown>
      initialKv?: Record<string, unknown>
    },
  ): Promise<BotBehaviorPipelineDryRunResult> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    await this.ensureWorkspace(bot.homePath)
    return dryRunBehaviorPipeline({
      botHomePath: bot.homePath,
      eventType: input.eventType,
      event: input.event,
      state: input.state,
      initialKv: input.initialKv,
      botInfo: {
        botId: bot.botId,
        homePath: bot.homePath,
        behaviorsDir: botBehaviorsDir(bot.homePath),
        actionsDir: botActionsDir(bot.homePath),
        ...(bot.userPath ? { userPath: bot.userPath } : {}),
        ...(bot.machinePath ? { machinePath: bot.machinePath } : {}),
        hasDecisionModel: Boolean(bot.spec.decisionModel || bot.spec.decisionModels?.length),
      },
    })
  }

  getLogs(
    botId: string,
    options?: {
      behavior?: string
      eventType?: BotPipelineEventType
      status?: BotBehaviorRunLog['status']
      limit?: number
    },
  ): BotBehaviorRunLog[] {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    const limit = Math.max(1, Math.min(50, options?.limit ?? 20))
    const behaviorFilter = options?.behavior?.trim()
    const raw = listBotBehaviorLogs(this.deps.db(), botId, { limit: 200 })
    const filtered = raw.filter((log) => {
      if (behaviorFilter && log.behaviorId !== behaviorFilter && log.behaviorFile !== behaviorFilter) return false
      if (options?.eventType && log.eventType !== options.eventType) return false
      if (options?.status && log.status !== options.status) return false
      return true
    })
    return filtered.slice(0, limit)
  }

  clearLogs(botId: string, behaviorFile?: string): void {
    clearBotBehaviorLogs(this.deps.db(), botId, behaviorFile)
    if (!behaviorFile) this.activeErrors.delete(botId)
    this.deps.onChanged?.(botId)
  }

  async setMode(botId: string, mode: BotBehaviorMode, sessionId?: string): Promise<BotBehaviorsView> {
    this.deps.checkActivation?.(botId, sessionId)
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    setBotKv(this.deps.db(), botId, BEHAVIORS_MODE_KV_KEY, mode === 'default' ? 'default' : 'custom')
    this.deps.onChanged?.(botId)
    return this.getView(botId)
  }

  commit(botId: string, message?: string): Promise<BotBehaviorsView> {
    return this.serializeRelease(botId, async () => {
      const bot = this.deps.resolveBot(botId)
      if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
      const { behaviorsDir } = await this.ensureWorkspace(bot.homePath)
      const manifestResult = readPipelineManifest(behaviorsDir)
      if (!manifestResult.ok) throw new Error(`${BOT_PIPELINE_FILE}: ${manifestResult.error}`)
      const { commitHash } = await commitPrograms(bot.homePath, message)
      this.activeErrors.delete(botId)
      this.deps.onChanged?.(botId)
      return this.getView(botId, { kind: 'revision', hash: commitHash })
    })
  }

  private readonly releases = new Map<string, Promise<unknown>>()

  private serializeRelease<T>(botId: string, work: () => Promise<T>) {
    const previous = this.releases.get(botId)
    const task = Promise.resolve(previous)
      .catch(() => {})
      .then(work)
      .finally(() => {
        if (this.releases.get(botId) === task) this.releases.delete(botId)
      })
    this.releases.set(botId, task)
    return task
  }

  private activate(botId: string, input: { hash?: string; message?: string; sessionId?: string }) {
    return this.serializeRelease(botId, async () => {
      const bot = this.deps.resolveBot(botId)
      if (!bot) throw new Error(`Bot not found: ${botId}`)
      this.deps.checkActivation?.(botId, input.sessionId)
      let candidate = input.hash
      const check = async (hash: string) => {
        if (!/^[a-f0-9]{40}$/i.test(hash)) throw new Error('A full behavior commit hash is required')
        candidate = hash
        await verifyRelease(bot.homePath, hash, (scope, item) => {
          this.lastTests.set(this.testKey(botId, scope, item.file), { ok: item.ok, error: item.error })
        })
      }
      let hash: string
      try {
        const { behaviorsDir } = await this.ensureWorkspace(bot.homePath)
        if (input.hash !== undefined) await check(input.hash)
        hash = input.hash ?? (await commitPrograms(bot.homePath, input.message, check)).commitHash
        await rollbackBehaviorRepo(behaviorsDir, hash, () => {
          this.deps.checkActivation?.(botId, input.sessionId)
          if (input.sessionId) this.deps.onPublishing?.(botId, input.sessionId, hash)
        })
      } catch (error) {
        this.deps.onVerification?.(botId, input.sessionId, candidate, false)
        throw error
      }
      this.deps.onVerification?.(botId, input.sessionId, hash, true)
      this.activeErrors.delete(botId)
      this.deps.onChanged?.(botId)
      return this.getView(botId)
    })
  }

  deploy(botId: string, message?: string, sessionId?: string) {
    return this.activate(botId, { message, sessionId })
  }

  rollback(botId: string, commitHash: string, sessionId?: string) {
    return this.activate(botId, { hash: commitHash, sessionId })
  }

  async startRebase(botId: string): Promise<{ started: boolean; sessionId?: string; message?: string }> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    const { behaviorsDir } = await this.ensureWorkspace(bot.homePath)
    if (!this.deps.startRebaseSession) {
      return { started: false, message: 'Rebase agent session is not available.' }
    }
    const prompt = await buildBehaviorRebasePrompt(behaviorsDir)
    const res = await this.deps.startRebaseSession({ bot, behaviorsDir, prompt })
    return { started: true, ...(res.sessionId ? { sessionId: res.sessionId } : {}) }
  }
}
