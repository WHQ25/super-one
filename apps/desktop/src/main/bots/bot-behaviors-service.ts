import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type Database from 'better-sqlite3'
import type { BotSpec } from '@superone/shared/bot'
import type { BotHomePrincipal, BotHomeRequestSource } from '@superone/shared/bot-home'
import {
  flattenPipelineNodes,
  isPipelineDeclaration,
  type BotBehaviorCatalog,
  type BotBehaviorChangeOrigin,
  type BotBehaviorDryRunResult,
  type BotBehaviorMode,
  type BotBehaviorPipelineDryRunResult,
  type BotBehaviorReleaseLock,
  type BotBehaviorRunLog,
  type BotBehaviorTestResult,
  type BotBehaviorUpdateDiagnostic,
  type BotBehaviorUserConstraint,
  type BotBehaviorVersionSelector,
  type BotBehaviorViewRef,
  type BotBehaviorsSummary,
  type BotBehaviorsView,
  type BotContextInspectResult,
  type BotDispatchInput,
  type BotDispatchResult,
  type BotPipelineDeclaration,
  type BotPipelineEventType,
  type BotPipelineInput,
  type BotPipelineManifest,
  type BotSessionListItem,
  type BotSessionReadResult,
  type BotSessionSendInput,
  type BotSessionSendResult,
} from '@superone/shared/bot-program'
import {
  BOT_PIPELINE_FILE,
  TaskBudgetController,
  activateBehaviorReleaseRefs,
  botActionsDir,
  botBehaviorsDir,
  buildBehaviorRebasePrompt,
  checkLockConstraints,
  dryRunBehaviorFile,
  dryRunBehaviorPipeline,
  ensureActionsRepo,
  ensureBehaviorRepo,
  extractRetainedCatalogFromLock,
  getBehaviorRefCommit,
  getBuiltinBehaviorCatalog,
  isBehaviorDraftDirty,
  isBehaviorRepoInitialized,
  migrateBotBehaviorRepo,
  readExtraBehaviorFiles,
  readLocalBehaviorFiles,
  readPipelineInput,
  readPipelineManifest,
  readSnapshotLock,
  resolveBehaviorRefDir,
  resolveBehaviorRuntimeDir,
  resolveBotPipeline,
  runBehaviorTestFiles,
  setVerifiedDefaultRef,
  stageBehaviorDraftCommit,
  writePipelineInput,
} from '@superone/runtime/bot'
import {
  clearBotBehaviorLogs,
  deleteBotKv,
  getBotKv,
  listBotBehaviorLogs,
  setBotKv,
} from '../db/db-bot-home'
import { executeBotBehaviorPipeline } from './bot-behavior-runtime'
import { applyAutomaticBotBehaviorUpdate, type AutomaticUpdateResult } from './bot-behavior-updater'
import { buildBotBehaviorsView } from './bot-behavior-view'
import {
  BEHAVIORS_DIAGNOSTIC_KV_KEY,
  BEHAVIORS_MODE_KV_KEY,
  BEHAVIORS_SUPPRESSED_UPDATES_KV_KEY,
  applyDeclarationToggle,
  applyStoredUserMessageDirective,
  clearStoredUserConstraint,
  computeCatalogSuppressionKey,
  computeLockFingerprint,
  configureDraftDeclarationFiles,
  discardPendingDraftConstraints,
  forkBehaviorInDraft,
  getActiveStoredConstraints,
  getPendingDraftConstraints,
  getStoredUserConstraints,
  listCatalogVersionsSummary,
  markStoredDiagnosticSurfaced,
  mergeManifestIntoDeclaration,
  promotePendingDraftConstraints,
  recordStoredUserConstraint,
  restoreUpstreamBehaviorInDraft,
  stagePendingDraftConstraint,
  type ConfigureDraftInput,
  type HostConstraintAuthority,
} from './bot-behavior-ops'
import {
  buildReleaseCandidate,
  commitPrograms,
  verifyRelease,
} from './bot-program-release'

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
  getCatalog?: () => BotBehaviorCatalog
  autoUpdateEnabled?: boolean
}

export interface PipelineExecutionHooks {
  signal?: AbortSignal
  budget?: TaskBudgetController
  invocationId?: string
  runtimeDir?: string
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

export class BotBehaviorsService {
  private readonly lastTests = new Map<string, { ok: boolean; error?: string }>()
  private readonly activeErrors = new Map<string, string>()
  private readonly releases = new Map<string, Promise<unknown>>()
  private readonly migratedBots = new Set<string>()

  constructor(private readonly deps: BotBehaviorsServiceDeps) {}

  getCatalog(): BotBehaviorCatalog {
    return this.deps.getCatalog?.() ?? getBuiltinBehaviorCatalog()
  }

  getAvailableVersions() {
    return listCatalogVersionsSummary(this.getCatalog())
  }

  getUserConstraints(botId: string): BotBehaviorUserConstraint[] {
    return getStoredUserConstraints(this.deps.db(), botId)
  }

  getActiveUserConstraints(botId: string): BotBehaviorUserConstraint[] {
    return getActiveStoredConstraints(this.deps.db(), botId)
  }

  recordUserConstraint(
    botId: string,
    input: {
      scope: BotBehaviorUserConstraint['scope']
      eventType?: BotPipelineEventType
      behaviorId?: string
      enabled?: boolean
      selector?: BotBehaviorVersionSelector
    },
    authority: HostConstraintAuthority,
  ): BotBehaviorUserConstraint {
    const record = recordStoredUserConstraint(this.deps.db(), botId, input, authority)
    this.deps.onChanged?.(botId)
    return record
  }

  clearUserConstraint(botId: string, constraintId: string, authority: HostConstraintAuthority): boolean {
    const removed = clearStoredUserConstraint(this.deps.db(), botId, constraintId, authority)
    if (removed) this.deps.onChanged?.(botId)
    return removed
  }

  applyUserMessageDirective(
    botId: string,
    input: {
      text: string
      entryId: string
      requestId: string
      principal?: BotHomePrincipal
      source?: BotHomeRequestSource
      trustedDirectUser: boolean
    },
  ) {
    const bot = this.deps.resolveBot(botId)
    const result = applyStoredUserMessageDirective(
      this.deps.db(),
      botId,
      input,
      {
        catalog: this.getCatalog(),
        ...(bot ? { behaviorsDir: botBehaviorsDir(bot.homePath) } : {}),
      },
    )
    if (result.matched) this.deps.onChanged?.(botId)
    return result
  }

  getUpdateDiagnostic(botId: string): BotBehaviorUpdateDiagnostic | null {
    const raw = getBotKv(this.deps.db(), botId, BEHAVIORS_DIAGNOSTIC_KV_KEY)
    return raw && typeof raw === 'object' ? (raw as BotBehaviorUpdateDiagnostic) : null
  }

  setUpdateDiagnostic(botId: string, diagnostic: BotBehaviorUpdateDiagnostic | null): void {
    if (!diagnostic) {
      deleteBotKv(this.deps.db(), botId, BEHAVIORS_DIAGNOSTIC_KV_KEY)
      return
    }
    setBotKv(this.deps.db(), botId, BEHAVIORS_DIAGNOSTIC_KV_KEY, diagnostic)
  }

  markUpdateDiagnosticSurfaced(botId: string, diagnosticId: string, reviewSessionId: string): void {
    markStoredDiagnosticSurfaced(this.deps.db(), botId, diagnosticId, reviewSessionId)
  }

  private getSuppressedUpdates(botId: string): string[] {
    const raw = getBotKv(this.deps.db(), botId, BEHAVIORS_SUPPRESSED_UPDATES_KV_KEY)
    return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : []
  }

  private addSuppressedUpdate(botId: string, key: string): void {
    const current = this.getSuppressedUpdates(botId)
    if (!current.includes(key)) {
      setBotKv(this.deps.db(), botId, BEHAVIORS_SUPPRESSED_UPDATES_KV_KEY, [...current.slice(-19), key])
    }
  }

  private clearSuppressedUpdates(botId: string): void {
    deleteBotKv(this.deps.db(), botId, BEHAVIORS_SUPPRESSED_UPDATES_KV_KEY)
  }

  async ensureWorkspace(botHomePath: string) {
    const repo = await ensureBehaviorRepo(botHomePath, undefined, this.getCatalog())
    const actions = await ensureActionsRepo(botHomePath)
    return {
      behaviorsDir: repo.behaviorsDir,
      actionsDir: actions.actionsDir,
      pipelinePath: join(repo.behaviorsDir, BOT_PIPELINE_FILE),
    }
  }

  private async migrateIfNeededLocked(botId: string, catalog?: BotBehaviorCatalog): Promise<void> {
    if (this.migratedBots.has(botId)) return
    const bot = this.deps.resolveBot(botId)
    if (!bot) return
    const res = await migrateBotBehaviorRepo({
      botHomePath: bot.homePath,
      mode: this.getRawMode(botId),
      catalog: catalog ?? this.getCatalog(),
      verifyBeforeActivate: async (migratedCommit) => {
        await verifyRelease(
          bot.homePath,
          migratedCommit,
          (scope, item) => {
            this.lastTests.set(this.testKey(botId, scope, item.file), { ok: item.ok, error: item.error })
          },
          { constraints: this.getActiveUserConstraints(botId) },
        )
        this.deps.checkActivation?.(botId)
      },
    })
    if (res.status === 'migrated' || res.status === 'already_migrated') {
      this.migratedBots.add(botId)
    }
  }

  async ensureMigrated(botId: string): Promise<void> {
    if (this.migratedBots.has(botId)) return
    const bot = this.deps.resolveBot(botId)
    if (!bot) return
    await this.serializeRelease(botId, () => this.migrateIfNeededLocked(botId))
  }

  private getRawMode(botId: string): BotBehaviorMode | null {
    const raw = getBotKv(this.deps.db(), botId, BEHAVIORS_MODE_KV_KEY)
    return raw === 'default' ? 'default' : raw === 'custom' ? 'custom' : null
  }

  getMode(botId: string): BotBehaviorMode {
    return this.getRawMode(botId) === 'default' ? 'default' : 'custom'
  }

  async resolveSubscribedRuntimeDir(
    botId: string,
    eventType: BotPipelineEventType,
  ): Promise<{ subscribed: boolean; runtimeDir?: string }> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) return { subscribed: false }
    const behaviorsDir = botBehaviorsDir(bot.homePath)
    if (!existsSync(behaviorsDir)) return { subscribed: false }
    const runtimeDir = await resolveBehaviorRuntimeDir(bot.homePath, this.getMode(botId))
    const manifestResult = readPipelineManifest(runtimeDir)
    if (!manifestResult.ok) return { subscribed: false }
    const steps = manifestResult.value[eventType]
    if (!steps || steps.length === 0) return { subscribed: false }
    const subscribed = flattenPipelineNodes(steps).some((node) => node.enabled !== false)
    return subscribed ? { subscribed: true, runtimeDir } : { subscribed: false }
  }

  async hasEventSubscription(botId: string, eventType: BotPipelineEventType): Promise<boolean> {
    const res = await this.resolveSubscribedRuntimeDir(botId, eventType)
    return res.subscribed
  }

  private testKey(botId: string, scope: 'behaviors' | 'actions', file: string): string {
    return `${botId}:${scope}:${file}`
  }

  private serializeRelease<T>(botId: string, work: () => Promise<T>): Promise<T> {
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

  async executePipeline(
    botId: string,
    eventType: BotPipelineEventType,
    event: unknown,
    hooks?: PipelineExecutionHooks,
  ): Promise<PipelineExecutionResult> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) return { eventType, stopped: false, runs: [] }
    if (!hooks?.runtimeDir && !isBehaviorRepoInitialized(botBehaviorsDir(bot.homePath))) {
      await this.ensureWorkspace(bot.homePath)
    }
    hooks?.signal?.throwIfAborted()
    const runtimeDir = hooks?.runtimeDir ?? (await resolveBehaviorRuntimeDir(bot.homePath, this.getMode(botId)))
    return executeBotBehaviorPipeline(this.deps, this.activeErrors, bot, runtimeDir, eventType, event, hooks)
  }

  private async getRunningLock(botHomePath: string, mode: BotBehaviorMode): Promise<BotBehaviorReleaseLock | null> {
    try {
      const runtimeDir = await resolveBehaviorRuntimeDir(botHomePath, mode)
      return readSnapshotLock(runtimeDir)
    } catch {
      return null
    }
  }

  private async withResolvedDraftDir<T>(botId: string, botHomePath: string, work: (dir: string) => Promise<T>): Promise<T> {
    const behaviorsDir = botBehaviorsDir(botHomePath)
    const input = readPipelineInput(behaviorsDir)
    if (!input.ok || !isPipelineDeclaration(input.value)) return work(behaviorsDir)
    const runningLock = await this.getRunningLock(botHomePath, this.getMode(botId))
    const resolved = resolveBotPipeline({
      declaration: input.value,
      catalog: this.getCatalog(),
      retainedCatalog: extractRetainedCatalogFromLock(runningLock),
      localFiles: readLocalBehaviorFiles(behaviorsDir),
      requireMessageReceived: false,
    })
    if (!resolved.ok) throw Object.assign(new Error(resolved.error.message), { resolutionError: resolved.error })
    const tmp = mkdtempSync(join(tmpdir(), 'superone-behavior-draft-'))
    try {
      const extraFiles = readExtraBehaviorFiles(behaviorsDir, new Set(Object.keys(resolved.value.lock.dependencies)))
      for (const [relPath, content] of Object.entries({ ...extraFiles, ...resolved.value.files })) {
        const abs = join(tmp, relPath)
        mkdirSync(dirname(abs), { recursive: true })
        writeFileSync(abs, content, 'utf8')
      }
      return await work(tmp)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }

  private async buildViewLocked(botId: string, ref?: BotBehaviorViewRef): Promise<BotBehaviorsView> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    const { behaviorsDir, actionsDir } = await this.ensureWorkspace(bot.homePath)
    await this.migrateIfNeededLocked(botId)
    return buildBotBehaviorsView({
      db: this.deps.db(),
      botId,
      homePath: bot.homePath,
      behaviorsDir,
      actionsDir,
      mode: this.getMode(botId),
      catalog: this.getCatalog(),
      constraints: this.getActiveUserConstraints(botId),
      diagnostic: this.getUpdateDiagnostic(botId),
      activeError: this.activeErrors.get(botId),
      lastTests: this.lastTests,
      ref,
    })
  }

  async getView(botId: string, ref?: BotBehaviorViewRef): Promise<BotBehaviorsView> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    await this.ensureWorkspace(bot.homePath)
    await this.ensureMigrated(botId)
    return this.buildViewLocked(botId, ref)
  }

  async getSummary(botId: string): Promise<BotBehaviorsSummary> {
    const view = await this.getView(botId)
    return {
      enabledBehaviors: view.behaviors.filter((b) => b.enabled).length,
      totalBehaviors: view.behaviors.length,
      actions: view.actions.length,
      skills: view.skillCount,
      hasError: Boolean(
        view.pipelineError ||
          view.activeError ||
          view.updateDiagnostic ||
          view.behaviors.some((b) => b.lastStatus === 'failed'),
      ),
    }
  }

  async savePipeline(botId: string, pipeline: BotPipelineInput): Promise<BotBehaviorsView> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    const { behaviorsDir } = await this.ensureWorkspace(bot.homePath)
    if (isPipelineDeclaration(pipeline)) {
      writePipelineInput(behaviorsDir, pipeline)
    } else {
      const current = readPipelineInput(behaviorsDir)
      if (current.ok && isPipelineDeclaration(current.value)) {
        const runningLock = await this.getRunningLock(bot.homePath, this.getMode(botId))
        const merged = mergeManifestIntoDeclaration(
          current.value,
          pipeline,
          behaviorsDir,
          this.getCatalog(),
          extractRetainedCatalogFromLock(runningLock),
        )
        writePipelineInput(behaviorsDir, merged)
      } else {
        writePipelineInput(behaviorsDir, pipeline)
      }
    }
    this.activeErrors.delete(botId)
    this.deps.onChanged?.(botId)
    return this.getView(botId)
  }

  async toggleBehaviorNode(
    botId: string,
    eventType: BotPipelineEventType,
    behaviorId: string,
    enabled: boolean,
    authority?: HostConstraintAuthority,
  ): Promise<BotBehaviorsView> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    const { behaviorsDir } = await this.ensureWorkspace(bot.homePath)
    const runningLock = await this.getRunningLock(bot.homePath, this.getMode(botId))
    const nextInput = applyDeclarationToggle(behaviorsDir, eventType, behaviorId, enabled, this.getCatalog(), runningLock)
    writePipelineInput(behaviorsDir, nextInput)
    if (authority?.hostAuthorized) {
      stagePendingDraftConstraint(this.deps.db(), botId, {
        eventType,
        behaviorId,
        enabled,
        sourceRef: authority.sourceRef,
        reason: authority.reason,
        createdAt: new Date().toISOString(),
      })
    }
    this.activeErrors.delete(botId)
    this.deps.onChanged?.(botId)
    return this.getView(botId, { kind: 'draft' })
  }

  discardDraftToggleConstraints(botId: string): void {
    discardPendingDraftConstraints(this.deps.db(), botId)
  }

  async configureDraft(botId: string, input: ConfigureDraftInput): Promise<{ declaration: BotPipelineDeclaration; effectivePipeline: BotPipelineManifest; lock: BotBehaviorReleaseLock }> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    const { behaviorsDir } = await this.ensureWorkspace(bot.homePath)
    const runningLock = await this.getRunningLock(bot.homePath, this.getMode(botId))
    const result = configureDraftDeclarationFiles(
      behaviorsDir,
      input,
      this.getCatalog(),
      runningLock,
      this.getActiveUserConstraints(botId),
    )
    this.activeErrors.delete(botId)
    this.deps.onChanged?.(botId)
    return result
  }

  async forkBehavior(botId: string, targetId: string): Promise<{ behaviorId: string; files: string[]; upstreamVersion: string; upstreamDigest: string }> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    const { behaviorsDir } = await this.ensureWorkspace(bot.homePath)
    const runningLock = await this.getRunningLock(bot.homePath, this.getMode(botId))
    const result = forkBehaviorInDraft(behaviorsDir, targetId, this.getCatalog(), runningLock)
    this.deps.onChanged?.(botId)
    return result
  }

  async useUpstreamBehavior(
    botId: string,
    targetId: string,
    version: BotBehaviorVersionSelector = 'latest',
  ): Promise<{ declaration: BotPipelineDeclaration; lock: BotBehaviorReleaseLock; backupPath?: string }> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    const { behaviorsDir } = await this.ensureWorkspace(bot.homePath)
    const runningLock = await this.getRunningLock(bot.homePath, this.getMode(botId))
    const result = restoreUpstreamBehaviorInDraft(
      behaviorsDir,
      targetId,
      version,
      this.getCatalog(),
      runningLock,
      this.getActiveUserConstraints(botId),
    )
    this.deps.onChanged?.(botId)
    return result
  }

  async runTests(botId: string, scope: 'behaviors' | 'actions', file?: string): Promise<BotBehaviorTestResult> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    await this.ensureWorkspace(bot.homePath)
    const result =
      scope === 'behaviors'
        ? await this.withResolvedDraftDir(botId, bot.homePath, (baseDir) =>
            runBehaviorTestFiles({ botHomePath: bot.homePath, baseDir, scope, file }),
          )
        : await runBehaviorTestFiles({ botHomePath: bot.homePath, scope, file })
    for (const item of result.files) {
      this.lastTests.set(this.testKey(botId, scope, item.file), { ok: item.ok, ...(item.error ? { error: item.error } : {}) })
    }
    this.deps.onChanged?.(botId)
    return result
  }

  async dryRun(
    botId: string,
    input: { scope: 'behaviors' | 'actions'; file: string; event?: unknown; state?: Record<string, unknown>; initialKv?: Record<string, unknown> },
  ): Promise<BotBehaviorDryRunResult> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    await this.ensureWorkspace(bot.homePath)
    const botInfo = {
      botId: bot.botId,
      homePath: bot.homePath,
      behaviorsDir: botBehaviorsDir(bot.homePath),
      actionsDir: botActionsDir(bot.homePath),
      ...(bot.userPath ? { userPath: bot.userPath } : {}),
      ...(bot.machinePath ? { machinePath: bot.machinePath } : {}),
      hasDecisionModel: Boolean(bot.spec.decisionModel || bot.spec.decisionModels?.length),
    }
    if (input.scope === 'behaviors') {
      return this.withResolvedDraftDir(botId, bot.homePath, (baseDir) =>
        dryRunBehaviorFile({ botHomePath: bot.homePath, baseDir, ...input, botInfo }),
      )
    }
    return dryRunBehaviorFile({ botHomePath: bot.homePath, ...input, botInfo })
  }

  async dryRunPipeline(
    botId: string,
    input: { eventType: BotPipelineEventType; event?: unknown; state?: Record<string, unknown>; initialKv?: Record<string, unknown> },
  ): Promise<BotBehaviorPipelineDryRunResult> {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    await this.ensureWorkspace(bot.homePath)
    return this.withResolvedDraftDir(botId, bot.homePath, (baseDir) =>
      dryRunBehaviorPipeline({
        botHomePath: bot.homePath,
        baseDir,
        ...input,
        botInfo: {
          botId: bot.botId,
          homePath: bot.homePath,
          behaviorsDir: botBehaviorsDir(bot.homePath),
          actionsDir: botActionsDir(bot.homePath),
          ...(bot.userPath ? { userPath: bot.userPath } : {}),
          ...(bot.machinePath ? { machinePath: bot.machinePath } : {}),
          hasDecisionModel: Boolean(bot.spec.decisionModel || bot.spec.decisionModels?.length),
        },
      }),
    )
  }

  getLogs(
    botId: string,
    options?: { behavior?: string; eventType?: BotPipelineEventType; status?: BotBehaviorRunLog['status']; limit?: number },
  ): BotBehaviorRunLog[] {
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    const limit = Math.max(1, Math.min(50, options?.limit ?? 20))
    const behaviorFilter = options?.behavior?.trim()
    const raw = listBotBehaviorLogs(this.deps.db(), botId, { limit: 200 })
    return raw
      .filter((log) => {
        if (behaviorFilter && log.behaviorId !== behaviorFilter && log.behaviorFile !== behaviorFilter) return false
        if (options?.eventType && log.eventType !== options.eventType) return false
        if (options?.status && log.status !== options.status) return false
        return true
      })
      .slice(0, limit)
  }

  clearLogs(botId: string, behaviorFile?: string): void {
    clearBotBehaviorLogs(this.deps.db(), botId, behaviorFile)
    if (!behaviorFile) this.activeErrors.delete(botId)
    this.deps.onChanged?.(botId)
  }

  setMode(botId: string, mode: BotBehaviorMode, sessionId?: string): Promise<BotBehaviorsView> {
    return this.serializeRelease(botId, async () => {
      this.deps.checkActivation?.(botId, sessionId)
      const bot = this.deps.resolveBot(botId)
      if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
      const { behaviorsDir } = await this.ensureWorkspace(bot.homePath)
      const constraints = this.getActiveUserConstraints(botId)
      const recordTest = (scope: 'behaviors' | 'actions', item: { file: string; ok: boolean; error?: string }) => {
        this.lastTests.set(this.testKey(botId, scope, item.file), { ok: item.ok, error: item.error })
      }
      if (mode === 'default') {
        const upstreamHash = await getBehaviorRefCommit(behaviorsDir, 'refs/heads/upstream')
        if (upstreamHash) {
          await verifyRelease(bot.homePath, upstreamHash, recordTest, { constraints })
          this.deps.checkActivation?.(botId, sessionId)
          const rechecked = this.getActiveUserConstraints(botId)
          const dir = await resolveBehaviorRefDir(bot.homePath, { kind: 'revision', hash: upstreamHash })
          const manifest = readPipelineManifest(dir)
          if (manifest.ok) {
            const err = checkLockConstraints(manifest.value, readSnapshotLock(dir), rechecked)
            if (err) throw Object.assign(new Error(err.message), { resolutionError: err })
          }
          await setVerifiedDefaultRef(behaviorsDir, upstreamHash)
        }
      } else {
        const deployedHash = await getBehaviorRefCommit(behaviorsDir, 'refs/heads/deployed')
        if (deployedHash) {
          await verifyRelease(bot.homePath, deployedHash, recordTest, { constraints })
          this.deps.checkActivation?.(botId, sessionId)
        }
      }
      setBotKv(this.deps.db(), botId, BEHAVIORS_MODE_KV_KEY, mode === 'default' ? 'default' : 'custom')
      this.deps.onChanged?.(botId)
      return this.buildViewLocked(botId)
    })
  }

  commit(botId: string, message?: string): Promise<BotBehaviorsView> {
    return this.serializeRelease(botId, async () => {
      const bot = this.deps.resolveBot(botId)
      if (!bot) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
      const { behaviorsDir } = await this.ensureWorkspace(bot.homePath)
      const input = readPipelineInput(behaviorsDir)
      if (!input.ok) throw new Error(`${BOT_PIPELINE_FILE}: ${input.error}`)
      const { commitHash } = await commitPrograms(bot.homePath, message, this.getCatalog())
      this.activeErrors.delete(botId)
      this.deps.onChanged?.(botId)
      return this.buildViewLocked(botId, { kind: 'revision', hash: commitHash })
    })
  }

  private activate(
    botId: string,
    input: { hash?: string; message?: string; sessionId?: string; origin?: BotBehaviorChangeOrigin; reason?: string },
  ) {
    return this.serializeRelease(botId, async () => {
      const bot = this.deps.resolveBot(botId)
      if (!bot) throw new Error(`Bot not found: ${botId}`)
      this.deps.checkActivation?.(botId, input.sessionId)
      let candidate: string | undefined = input.hash
      const recordTest = (scope: 'behaviors' | 'actions', item: { file: string; ok: boolean; error?: string }) => {
        this.lastTests.set(this.testKey(botId, scope, item.file), { ok: item.ok, error: item.error })
      }
      let activatedHash: string
      try {
        const { behaviorsDir } = await this.ensureWorkspace(bot.homePath)
        const expectedDeployed = await getBehaviorRefCommit(behaviorsDir, 'refs/heads/deployed')
        const previousLock = expectedDeployed
          ? await resolveBehaviorRefDir(bot.homePath, { kind: 'revision', hash: expectedDeployed })
              .then((dir) => readSnapshotLock(dir))
              .catch(() => null)
          : null
        const retainedCatalog = extractRetainedCatalogFromLock(previousLock)
        const isUserDeploy = !input.sessionId && (input.origin ?? 'user') === 'user'

        if (input.hash !== undefined) {
          if (!/^[a-f0-9]{40}$/i.test(input.hash)) throw new Error('A full behavior commit hash is required')
          const constraints = this.getActiveUserConstraints(botId)
          const built = await buildReleaseCandidate({
            homePath: bot.homePath,
            source: { kind: 'snapshot', commitHash: input.hash, message: input.message },
            catalog: this.getCatalog(),
            retainedCatalog,
            previousLock,
            constraints,
            origin: input.origin ?? 'rollback',
            reason: input.reason ?? 'Rollback to recorded revision',
          })
          candidate = built.commitHash
          await verifyRelease(bot.homePath, built.commitHash, recordTest, { constraints })
          await activateBehaviorReleaseRefs(behaviorsDir, {
            deployedCommit: built.commitHash,
            expectedDeployed,
            assertActive: () => {
              this.deps.checkActivation?.(botId, input.sessionId)
              const liveConstraints = this.getActiveUserConstraints(botId)
              const constraintErr = checkLockConstraints(built.effectivePipeline, built.lock, liveConstraints)
              if (constraintErr) throw Object.assign(new Error(constraintErr.message), { resolutionError: constraintErr })
              if (input.sessionId) this.deps.onPublishing?.(botId, input.sessionId, built.commitHash)
            },
          })
          const prevFingerprint = computeLockFingerprint(previousLock)
          if (prevFingerprint) {
            this.addSuppressedUpdate(botId, prevFingerprint)
          }
          this.addSuppressedUpdate(botId, computeCatalogSuppressionKey(built.commitHash, this.getCatalog()))
          activatedHash = built.commitHash
        } else {
          const origin: BotBehaviorChangeOrigin = input.origin ?? (input.sessionId ? 'agent' : 'user')
          const dirty = await isBehaviorDraftDirty(behaviorsDir)
          const currentMain = await getBehaviorRefCommit(behaviorsDir, 'refs/heads/main')
          const staged =
            !dirty && currentMain
              ? { commitHash: currentMain, parent: currentMain, hasChanges: false }
              : await stageBehaviorDraftCommit(behaviorsDir, input.message ?? 'Deploy behaviors')
          const filterConstraintsForDeploy = (active: BotBehaviorUserConstraint[]): BotBehaviorUserConstraint[] => {
            if (!isUserDeploy) return active
            const pendingToggles = getPendingDraftConstraints(this.deps.db(), botId)
            if (pendingToggles.length === 0) return active
            return active.filter(
              (c) =>
                !(
                  c.scope === 'event_node' &&
                  pendingToggles.some((p) => p.eventType === c.eventType && p.behaviorId === c.behaviorId)
                ),
            )
          }
          const constraintsForCheck = filterConstraintsForDeploy(this.getActiveUserConstraints(botId))
          const built = await buildReleaseCandidate({
            homePath: bot.homePath,
            source: { kind: 'commit', commitHash: staged.commitHash, fromSnapshot: false, message: input.message },
            catalog: this.getCatalog(),
            retainedCatalog,
            previousLock,
            constraints: constraintsForCheck,
            origin,
            reason: input.reason ?? input.message,
            parents: [staged.commitHash, ...(expectedDeployed ? [expectedDeployed] : [])],
          })
          candidate = built.commitHash
          await verifyRelease(bot.homePath, built.commitHash, recordTest, { constraints: constraintsForCheck })
          await activateBehaviorReleaseRefs(behaviorsDir, {
            deployedCommit: built.commitHash,
            expectedDeployed,
            expectedMain: staged.parent,
            ...(staged.hasChanges ? { mainCommit: staged.commitHash } : {}),
            assertActive: () => {
              this.deps.checkActivation?.(botId, input.sessionId)
              const liveConstraints = filterConstraintsForDeploy(this.getActiveUserConstraints(botId))
              const constraintErr = checkLockConstraints(built.effectivePipeline, built.lock, liveConstraints)
              if (constraintErr) {
                throw Object.assign(new Error(constraintErr.message), { resolutionError: constraintErr })
              }
              if (input.sessionId) this.deps.onPublishing?.(botId, input.sessionId, built.commitHash)
            },
          })
          if (isUserDeploy) {
            promotePendingDraftConstraints(this.deps.db(), botId, built.effectivePipeline, {
              hostAuthorized: true,
              source: 'ui_toggle',
              reason: input.reason ?? input.message ?? 'Deployed UI toggle',
            })
          }
          activatedHash = built.commitHash
          this.clearSuppressedUpdates(botId)
        }
      } catch (error) {
        this.deps.onVerification?.(botId, input.sessionId, candidate, false)
        throw error
      }
      this.deps.onVerification?.(botId, input.sessionId, activatedHash, true)
      this.setUpdateDiagnostic(botId, null)
      this.activeErrors.delete(botId)
      this.deps.onChanged?.(botId)
      return this.buildViewLocked(botId)
    })
  }

  deploy(botId: string, message?: string, sessionId?: string, options?: { origin?: BotBehaviorChangeOrigin; reason?: string }) {
    return this.activate(botId, { message, sessionId, origin: options?.origin, reason: options?.reason })
  }

  rollback(botId: string, commitHash: string, sessionId?: string, options?: { reason?: string }) {
    return this.activate(botId, { hash: commitHash, sessionId, origin: 'rollback', reason: options?.reason })
  }

  applyAutomaticUpdate(
    botId: string,
    options?: { catalog?: BotBehaviorCatalog; force?: boolean; reason?: string },
  ): Promise<AutomaticUpdateResult> {
    return applyAutomaticBotBehaviorUpdate(
      {
        resolveBot: (id) => this.deps.resolveBot(id),
        checkActivation: this.deps.checkActivation,
        getCatalog: () => this.getCatalog(),
        ensureWorkspace: (homePath) => this.ensureWorkspace(homePath),
        isMigrated: (id) => this.migratedBots.has(id),
        markMigrated: (id) => this.migratedBots.add(id),
        getRawMode: (id) => this.getRawMode(id),
        getMode: (id) => this.getMode(id),
        getActiveUserConstraints: (id) => this.getActiveUserConstraints(id),
        getUpdateDiagnostic: (id) => this.getUpdateDiagnostic(id),
        setUpdateDiagnostic: (id, diag) => this.setUpdateDiagnostic(id, diag),
        getSuppressedUpdates: (id) => this.getSuppressedUpdates(id),
        recordTest: (id, scope, item) => {
          this.lastTests.set(this.testKey(id, scope, item.file), { ok: item.ok, error: item.error })
        },
        clearActiveError: (id) => {
          this.activeErrors.delete(id)
        },
        onChanged: this.deps.onChanged,
        serializeRelease: (id, work) => this.serializeRelease(id, work),
      },
      botId,
      options,
    )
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
