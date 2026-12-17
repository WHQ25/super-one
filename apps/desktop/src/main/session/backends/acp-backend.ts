import type {
  AgentEvent,
  ContextUsageInfo,
  McpServerInfo,
  PermissionMode,
  QuestionAnnotations,
  RewindFilesResult,
  SandboxInfo,
  SendMessageRequest,
} from '@superone/shared/agent-types'
import { acpAgentIdForHarness, isAntigravityAcpAgent } from '@superone/shared/acp-brand'
import { buildAnsweredQuestionInput } from '@superone/shared/ask-user-question'
import { MonitorSessionHold } from '@superone/shared/monitor-session-hold'
import { isAcpEffortConfigId } from '@superone/shared/effort-labels'
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import { botCliEnvForSession, botToolsBinPath } from '../../bots/bot-tools-scope'
import log from '../../logger'
import {
  recordAntigravityFromUsage,
  recordGrokFromUsage,
  subtractDelta,
  type UsageStepDelta,
} from '../../usage-stats-service'
import { resolveComputerUseGrant, rejectComputerUseGrant } from '../../computer-use/grant-request'
import { asEffortLevel, asGrokReasoningEffort } from '@superone/acp/xai-config'
import {
  extractModelConfig,
  extractModelsFromAgentModelsField,
  extractReasoningEffortConfig,
  mergeModelConfig,
  modesFromConfigOptions,
  type AcpModeConfig,
  type AcpModelConfig,
} from '@superone/acp/config-map'
import {
  upsertAcpAgentConfig,
  upsertAcpAgentModels,
  upsertAcpAgentModes,
  upsertAcpAgentSlashCommands,
} from '../../acp/acp-model-cache'
import { discoverAntigravitySlashCommands } from '@superone/acp/antigravity-slash-commands'
import {
  antigravityPermissionLaunchProfile,
  type AntigravityPermissionLaunchProfile,
} from '@superone/acp/antigravity-launch'
import {
  buildAntigravityModelCatalogError,
  isAntigravityUnknownModelError,
  isDegradedAntigravityModelCatalog,
  resolveCachedAntigravityModelFallback,
} from '@superone/acp/antigravity-model-guard'
import type { AcpRuntime } from '@superone/acp/acp-runtime'
import { readAcpResourcesCache } from '../../acp/acp-resources-storage'
import {
  createDesktopAcpRuntime,
  desktopAcpMcpSources,
  type DesktopAcpRuntimeOptions,
} from '../../acp/desktop-acp-runtime'
import type { FolderTrustRequest } from '@superone/acp/folder-trust'
import { describeAcpRequestFailure } from '@superone/acp/acp-request-error'
import { notifySessionRecapReceived } from '../../acp/acp-recap-focus'
import { mapPermissionDecision, mapPermissionRequest, type PendingPermissionOptions } from '@superone/acp/permission-map'
import { antigravityPermissionRequestOptions } from '@superone/acp/antigravity-protocol'
import { decideAcpPermission } from '../../acp/acp-permission-preapprove'
import { gateTerminalTabsCall } from '../../mcp/terminal-tabs-harness-gate'
import { gateAutomationCall } from '../../mcp/automation-harness-gate'
import { noteParentMainThreadCall } from '../../mcp/main-thread-session-guard'
import {
  buildAskUserQuestionRequest,
  buildMcpElicitPermissionRequest,
  buildPlanApprovalRequest,
  consentGateToAskUserQuestion,
  formatGrokAskUserResponse,
  formatGrokExitPlanModeResponse,
  formatGrokMcpElicitResponse,
  formatGrokScheduledTaskPrompt,
  type GrokAskUserAnswer,
  type GrokAskUserQuestionParams,
  type GrokConsentGate,
  type GrokExitPlanModeAnswer,
  type GrokExitPlanModeParams,
  type GrokMcpElicitAnswer,
  type GrokMcpElicitComplete,
  type GrokMcpElicitParams,
  type GrokScheduledTaskInject,
} from '@superone/acp/acp-xai-extensions'
import {
  TaskNotificationFlush,
  TaskNotificationQueue,
  taskNotificationRequest,
  type TaskNotificationOptions,
} from '../task-notification-queue'
import { QueuedUserMessageQueue } from '../queued-user-message-queue'
import { AntigravityGoalTracker } from '@superone/acp/antigravity-goal-tracker'
import type { AntigravityGeminiApiProviderConfig } from '@superone/acp/antigravity-profile'
import { antigravityAccountStore } from '@superone/acp/antigravity-account-store'
import type { BackendCommand, BackendStartOptions, SendDelivery, SessionBackend, TaskNotificationInjectResult } from '../types'
import {
  isGrokGoalClear,
  isGrokGoalSlash,
  parseGrokCompactSlash,
  rewindPreviewFromPoints,
  rewindResultFromExecute,
  type GrokRewindMode,
} from '@superone/acp/acp-xai-session-ops'
import {
  parseGrokMcpInitProgress,
  parseGrokMcpServerStatus,
  parseGrokMcpServersUpdated,
  parseGrokMcpToolsChanged,
  upsertMcpServer,
} from '@superone/acp/acp-xai-mcp-status'
import { buildAcpSessionMcpServers } from '@superone/acp/acp-mcp'
import { acceptedElicitationContent } from '@superone/shared/schema-form'

export interface AcpBackendConfig {
  agentId?: string
  accountId?: string
  geminiApiProvider?: AntigravityGeminiApiProviderConfig
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
}

export type AcpRuntimeFactory = (opts: DesktopAcpRuntimeOptions) => Promise<AcpRuntime>

function readConfig(raw: unknown): AcpBackendConfig {
  if (raw && typeof raw === 'object') return raw as AcpBackendConfig
  return {}
}

let runtimeFactory: AcpRuntimeFactory = createDesktopAcpRuntime

export function setAcpRuntimeFactory(factory: AcpRuntimeFactory | null): void {
  runtimeFactory = factory ?? createDesktopAcpRuntime
}

function sameDirSet(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = [...new Set(a ?? [])].sort()
  const right = [...new Set(b ?? [])].sort()
  return left.length === right.length && left.every((dir, i) => dir === right[i])
}

const ACP_BACKGROUND_IDLE_TASK_TYPES = new Set(['goal'])

function strField(o: Record<string, unknown>, camel: string, snake: string): string | undefined {
  const a = o[camel]
  if (typeof a === 'string' && a.trim()) return a.trim()
  const b = o[snake]
  if (typeof b === 'string' && b.trim()) return b.trim()
  return undefined
}

/** run_id / subagent_id from a Grok launch tool_result — fills the gap before ExtNotification. */
function liveTaskIdsFromToolResultSummary(summary: string | undefined): string[] {
  if (!summary) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(summary)
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return []
  const o = parsed as Record<string, unknown>
  if (o.validate_only === true || o.validateOnly === true) return []
  const ids: string[] = []
  const runId = strField(o, 'run_id', 'runId')
  if (runId) ids.push(runId)
  const subagentId = strField(o, 'subagent_id', 'subagentId')
  if (subagentId && subagentId !== runId) ids.push(subagentId)
  return ids
}

export class AcpBackend implements SessionBackend {
  readonly kind: 'acp-grok' | 'acp-antigravity'

  constructor(kind: 'acp-grok' | 'acp-antigravity' = 'acp-grok') {
    this.kind = kind
  }

  private pinnedConfig(raw: unknown): AcpBackendConfig {
    return { ...readConfig(raw), agentId: acpAgentIdForHarness(this.kind) }
  }

  hasActiveRuntime(): boolean {
    return Boolean(this.runtime || this.ensureRuntimePromise)
  }

  runtimeAccountId(): string | null {
    return this.runtime ? this.runtimeAccountIdAtSpawn : null
  }

  async releaseRuntime(_reason: 'idle'): Promise<void> {
    if (this.activePrompt || this.pendingQueued.size > 0) return
    if (this.getPendingInteractions().length > 0) return
    if (this.hasActiveBackgroundTasks()) return
    await this.teardownRuntime()
  }

  /**
   * Grok workflows / subagents / monitors / scheduled loops keep `grok agent
   * stdio` alive. Without this, SessionManager's idle reaper session/load's the
   * actor and Grok marks the workflow `interrupted`.
   */
  hasActiveBackgroundTasks(): boolean {
    return (
      this.liveBackgroundTaskIds.size > 0 ||
      this.cronTaskIds.size > 0 ||
      this.agentWakeMessageId !== null ||
      Boolean(this.runtime?.hasActiveBackgroundWork?.())
    )
  }

  private started = false
  private disposed = false
  private readonly antigravityGoalTracker = new AntigravityGoalTracker()

  private emitWithGoalTracker(event: AgentEvent): void {
    if (!isAntigravityAcpAgent(this.config.agentId)) {
      this.emit(event)
      return
    }
    for (const out of this.antigravityGoalTracker.reconcile(event)) {
      this.emit(out)
    }
  }
  private startOpts: BackendStartOptions | null = null
  private config: AcpBackendConfig = {}
  private runtime: AcpRuntime | null = null
  private activePrompt: Promise<void> | null = null
  private readonly pendingQueued = new QueuedUserMessageQueue({
    isBusy: () => this.isTurnBusy(),
    isAlive: () => this.started && !this.disposed,
    emit: (event) => this.emit(event),
    send: (request, delivery) => this.send(request, delivery),
    warn: (message, err) => log.warn(`[AcpBackend] ${message}:`, err),
  })
  private readonly pendingTaskNotifications = new TaskNotificationQueue()
  /** Overridden by Session → Session.send / _sendChain for idle flushes. */
  private taskNotificationSender: (content: string, opts?: TaskNotificationOptions) => Promise<void> = (content, opts) =>
    this.send(taskNotificationRequest(content, opts))
  private readonly taskNotificationFlush = new TaskNotificationFlush(
    this.pendingTaskNotifications,
    {
      isBusy: () => Boolean(this.activePrompt),
      isAlive: () => this.started && !this.disposed,
      send: (content, opts) => this.taskNotificationSender(content, opts),
    },
    {
      logLabel: 'AcpBackend',
      warn: (message) => log.warn(message),
    },
  )
  private terminalPermissionAbort = new AbortController()
  private interrupted = false
  private currentMessageId: string | null = null
  private agentWakeMessageId: string | null = null
  private committedProviderSessionId: string | null = null
  /** Assistant bubble the live `session/prompt` is currently streaming into. */
  private liveAssistantId: string | null = null
  /** Ids minted for this prompt (primary + sealed/folded segments). */
  private readonly promptMessageIds = new Set<string>()
  /** After steer-insert, extra runtime `message_start`s fold into the live segment. */
  private interjectSplit = false

  private eventListeners = new Set<(e: AgentEvent) => void>()
  private providerSessionIdListeners = new Set<(id: string) => void>()
  private permissionModeAppliedListeners = new Set<(mode: PermissionMode) => void>()

  private pendingPermissions = new Map<string, {
    resolve: (response: RequestPermissionResponse) => void
    options: PendingPermissionOptions[]
    event: AgentEvent
  }>()

  private pendingQuestions = new Map<string, {
    resolve: (answer: GrokAskUserAnswer) => void
    event: AgentEvent
  }>()

  private pendingPlanApprovals = new Map<string, {
    resolve: (answer: GrokExitPlanModeAnswer) => void
    event: AgentEvent
  }>()

  private pendingElicitations = new Map<string, {
    resolve: (answer: GrokMcpElicitAnswer) => void
    event: AgentEvent
    elicitationId?: string
  }>()

  /** Skip duplicate `x.ai/scheduled_task_inject_prompt` while that task is queued or running. */
  private cronTaskIds = new Set<string>()
  /** Live Grok background work (workflow / subagent / monitor / scheduled / bash). */
  private liveBackgroundTaskIds = new Set<string>()
  /** Keeps sidebar status on `background` for the whole life of a Grok monitor. */
  private readonly monitorHold = new MonitorSessionHold()
  /** Client-minted ids so the `x.ai/session/interjection` echo is not painted twice. */
  private readonly selfInterjectionIds = new Set<string>()
  /** True while a host `/compact` RPC is in flight (Grok may also emit auto_compact_*). */
  private compactingManual = false
  private mcpServers: McpServerInfo[] = []
  private mcpInit: { connected: number; total: number } | null = null

  private modelConfigId: string | null = null
  private modeConfigId: string | null = null
  /** Last known selected model (needed for Grok set_model / effort without configId). */
  private selectedModelId: string | null = null
  /** Last Grok effort pick from setSessionMode. Survives spawn before runtime exists. */
  private grokReasoningEffort: string | null = null
  private pendingContextWindow: { model: string; contextWindow: number } | null = null
  private pendingModeId: string | null = null
  private pendingPermissionMode: PermissionMode | null = null
  private applyingPermissionMode: PermissionMode | null = null
  /**
   * Last Grok `message_usage` totals recorded into usage_daily per assistant
   * message. Mid-turn events are cumulative (response_started/completed +
   * turn_completed); only the delta must be upserted or stats inflate.
   */
  private lastGrokUsageRecorded: { messageId: string; usage: UsageStepDelta } | null = null
  /**
   * Grok workflow runs. `usage.totalTokens` is the cumulative sum of agent
   * `tokens_used` (input+output, cache already inside input). Agents that
   * finish during the spawning prompt are folded into that prompt's
   * `message_usage`; only growth after the prompt returns is session-only
   * and must be written here. Those totals stay out of the context ring.
   */
  private grokWorkflowTaskIds = new Set<string>()
  /** High-water cumulative total seen per workflow run. */
  private grokWorkflowTokensSeen = new Map<string, number>()
  /** Portion of that total already written to usage_daily. */
  private grokWorkflowTokensBilled = new Map<string, number>()
  /** Runs started while the spawning SuperOne prompt is still open. */
  private grokWorkflowUnsettled = new Set<string>()
  /** Last known mode/effort options when configId is null (Grok reasoning effort). */
  private lastModeConfig: AcpModeConfig | null = null
  private ensureRuntimePromise: Promise<AcpRuntime> | null = null
  /**
   * Resume id passed to the in-flight / last completed runtime factory call.
   * Used to avoid re-spawning when session/load already failed for that id.
   */
  private lastSpawnResumeId: string | null = null
  private runtimeAbortController: AbortController | null = null
  private runtimeEpoch = 0
  private runtimeAgentKey: string | null = null
  /** Cwd the live ACP process was started with (session/new). */
  private runtimeCwd: string | null = null
  private runtimePermissionProfile: AntigravityPermissionLaunchProfile | null = null
  /** Antigravity account the live process signed in with (the default resolves at spawn). */
  private runtimeAccountIdAtSpawn: string | null = null
  /**
   * Provider session ids we already forced a cold restart for (wanted resume ≠ live id).
   * Prevents an infinite teardown loop when session/load keeps failing.
   */
  private resumeForceAttempted = new Set<string>()

  private agentKey(cfg: AcpBackendConfig = this.config): string {
    return `${cfg.agentId ?? ''}\0${cfg.command ?? ''}\0${cfg.accountId ?? ''}\0${JSON.stringify(cfg.geminiApiProvider ?? null)}`
  }

  private isLaunchChanged(next: AcpBackendConfig): boolean {
    return this.agentKey(next) !== this.agentKey(this.config)
  }

  private effectiveCwd(opts: BackendStartOptions): string {
    return (opts.cwd?.trim() || opts.projectPath).trim()
  }

  private desiredAntigravityPermissionProfile(
    mode: PermissionMode | undefined = this.startOpts?.permissionMode,
    agentId: string | undefined = this.config.agentId,
  ): AntigravityPermissionLaunchProfile | null {
    if (!isAntigravityAcpAgent(agentId)) return null
    return antigravityPermissionLaunchProfile(mode)
  }

  private hasStaleAntigravityPermissionProfile(): boolean {
    const desired = this.desiredAntigravityPermissionProfile()
    return desired !== null && this.runtimePermissionProfile !== null && desired !== this.runtimePermissionProfile
  }

  private preserveStateBeforePermissionRestart(): void {
    if (!this.startOpts || !this.runtime) return
    const liveSessionId = this.runtime.sessionId?.trim()
    const liveModel = this.selectedModelId?.trim()
    const liveEffort = isAcpEffortConfigId(this.modeConfigId)
      ? asEffortLevel(this.grokReasoningEffort ?? this.lastModeConfig?.selectedModeId)
      : undefined
    this.startOpts = {
      ...this.startOpts,
      ...(liveSessionId ? { providerSessionId: liveSessionId } : {}),
      ...(liveModel ? { model: liveModel } : {}),
      ...(liveEffort ? { effort: liveEffort } : {}),
    }
  }

  /** Agent id/command change OR working directory change requires a new ACP process. */
  private needsRuntimeRestart(opts: BackendStartOptions): boolean {
    const nextCfg = this.pinnedConfig(opts.config)
    if (this.isLaunchChanged(nextCfg)) return true
    if (!this.runtime && !this.ensureRuntimePromise) return false
    const nextCwd = this.effectiveCwd(opts)
    if (this.runtimeCwd && this.runtimeCwd !== nextCwd) return true
    if (this.startOpts && this.effectiveCwd(this.startOpts) !== nextCwd) return true
    // ACP fixes its roots at `session/new`, so a changed directory set only
    // takes effect across a restart — same reasoning as cwd above.
    if (this.startOpts && !sameDirSet(this.startOpts.additionalDirectories, opts.additionalDirectories)) {
      return true
    }
    const nextProfile = this.desiredAntigravityPermissionProfile(opts.permissionMode, nextCfg.agentId)
    const currProfile =
      this.runtimePermissionProfile ??
      (this.startOpts
        ? this.desiredAntigravityPermissionProfile(this.startOpts.permissionMode, this.config.agentId)
        : null)
    if (nextProfile !== null && currProfile !== null && nextProfile !== currProfile) {
      return true
    }
    return false
  }

  private emitAntigravitySlashCommands(): void {
    if (this.config.agentId !== 'antigravity' || !this.startOpts) return
    try {
      const commands = discoverAntigravitySlashCommands({
        cwd: this.effectiveCwd(this.startOpts),
        additionalDirectories: this.startOpts.additionalDirectories,
      })
      upsertAcpAgentSlashCommands('antigravity', commands)
      this.emit({ type: 'acp_commands', commands, agentId: 'antigravity' })
    } catch {
      void 0
    }
  }

  private resetUncommittedDegradedSession(): void {
    if (!this.startOpts || this.committedProviderSessionId) return
    this.startOpts = { ...this.startOpts, providerSessionId: undefined }
  }

  async start(opts: BackendStartOptions): Promise<void> {
    if (this.disposed) throw new Error('AcpBackend already disposed')
    const next = this.pinnedConfig(opts.config)
    const restart = this.needsRuntimeRestart(opts) || this.isLaunchChanged(next)
    if (opts.providerSessionId?.trim()) {
      this.committedProviderSessionId = opts.providerSessionId.trim()
    }
    this.startOpts = opts
    this.config = next
    if (restart && (this.runtime || this.ensureRuntimePromise)) {
      await this.teardownRuntime()
    }
    this.started = true
    log.info(
      '[AcpBackend] start sid=%s agentId=%s cwd=%s',
      opts.sessionId,
      this.config.agentId ?? '(none)',
      this.effectiveCwd(opts),
    )
    this.emitAntigravitySlashCommands()
    void this.ensureRuntime().catch((err) => {
      log.warn('[AcpBackend] start ensureRuntime failed:', err instanceof Error ? err.message : String(err))
    })
  }

  async rebuild(opts: BackendStartOptions): Promise<void> {
    await this.teardownRuntime()
    this.committedProviderSessionId = opts.providerSessionId?.trim() || null
    this.startOpts = opts
    this.config = this.pinnedConfig(opts.config)
    this.started = true
    this.disposed = false
    log.info(
      '[AcpBackend] rebuild sid=%s agentId=%s cwd=%s',
      opts.sessionId,
      this.config.agentId ?? '(none)',
      this.effectiveCwd(opts),
    )
    this.emitAntigravitySlashCommands()
    void this.ensureRuntime().catch((err) => {
      log.warn('[AcpBackend] rebuild ensureRuntime failed:', err instanceof Error ? err.message : String(err))
    })
  }

  prewarm(opts: BackendStartOptions): void {
    if (this.disposed) return
    if (opts.providerSessionId?.trim()) {
      this.committedProviderSessionId = opts.providerSessionId.trim()
    }
    const next = this.pinnedConfig(opts.config)
    const restart = this.needsRuntimeRestart(opts)
    if (restart && (this.runtime || this.ensureRuntimePromise)) {
      void this.teardownRuntime().then(() => {
        this.startOpts = opts
        this.config = next
        this.emitAntigravitySlashCommands()
        return this.ensureRuntime()
      }).catch((err) => {
        log.warn('[AcpBackend] prewarm rebuild failed:', err instanceof Error ? err.message : String(err))
      })
      return
    }
    this.startOpts = opts
    this.config = next
    this.emitAntigravitySlashCommands()
    void this.ensureRuntime().catch((err) => {
      log.warn('[AcpBackend] prewarm failed:', err instanceof Error ? err.message : String(err))
    })
  }

  private persistConfigCache(
    configOptions: import('@agentclientprotocol/sdk').SessionConfigOption[] | null | undefined,
    modelFallback: {
      models: import('@superone/shared/agent-types').ModelOption[]
      selectedModelId: string | null
      configId: string | null
    } | null,
    agentId: string | null,
  ): void {
    if (!agentId) return
    try {
      if (configOptions?.length) {
        upsertAcpAgentConfig(agentId, configOptions, modelFallback)
      } else if (modelFallback && modelFallback.models.length > 0) {
        upsertAcpAgentModels(agentId, modelFallback)
      }
    } catch (err) {
      log.debug('[AcpBackend] upsert config cache failed:', err)
    }
  }

  private emitModels(
    extracted: {
      models: import('@superone/shared/agent-types').ModelOption[]
      selectedModelId: string | null
      configId: string | null
    },
    agentId: string | null,
    epoch: number,
  ): void {
    if (epoch !== this.runtimeEpoch) return
    if (agentId !== (this.config.agentId ?? null)) return
    this.modelConfigId = extracted.configId
    this.selectedModelId = extracted.selectedModelId
    this.emit({
      type: 'acp_models',
      models: extracted.models,
      selectedModelId: extracted.selectedModelId,
      configId: extracted.configId,
      status: 'ready',
      agentId,
    })
  }

  private emitModes(
    extracted: AcpModeConfig | null,
    agentId: string | null,
    epoch: number,
    persistCache = false,
  ): void {
    if (epoch !== this.runtimeEpoch) return
    if (!extracted || extracted.modes.length === 0) {
      this.modeConfigId = null
      this.lastModeConfig = null
      this.emit({
        type: 'acp_modes',
        modes: [],
        selectedModeId: null,
        configId: null,
        status: 'ready',
        agentId,
      })
      return
    }
    this.modeConfigId = extracted.configId
    this.lastModeConfig = extracted
    if (agentId && persistCache) {
      try {
        upsertAcpAgentModes(agentId, extracted)
      } catch (err) {
        log.debug('[AcpBackend] upsert mode cache failed:', err)
      }
    }
    this.emit({
      type: 'acp_modes',
      modes: extracted.modes,
      selectedModeId: extracted.selectedModeId,
      configId: extracted.configId,
      status: 'ready',
      agentId,
    })
  }

  private emitModesFromConfigOptions(
    configOptions: import('@agentclientprotocol/sdk').SessionConfigOption[] | null | undefined,
    agentId: string | null,
    epoch: number,
    modeFallback?: AcpModeConfig | null,
    persistCache = false,
  ): void {
    if (epoch !== this.runtimeEpoch) return
    const extracted = modesFromConfigOptions(configOptions)
      ?? (modeFallback && modeFallback.modes.length > 0 ? modeFallback : null)
    this.emitModes(extracted, agentId, epoch, persistCache)
  }

  private emitConfigFromOptions(
    configOptions: import('@agentclientprotocol/sdk').SessionConfigOption[] | null | undefined,
    agentId: string | null,
    epoch: number,
    modelFallback?: {
      models: import('@superone/shared/agent-types').ModelOption[]
      selectedModelId: string | null
      configId: string | null
    } | null,
    modeFallback?: AcpModeConfig | null,
    persistCache = false,
  ): void {
    if (epoch !== this.runtimeEpoch) return
    const fromOptions = extractModelConfig(configOptions)
    const models = fromOptions
      ? (modelFallback ? mergeModelConfig(fromOptions, modelFallback) : fromOptions)
      : (modelFallback && modelFallback.models.length > 0 ? modelFallback : null)
    if (persistCache) this.persistConfigCache(configOptions, models, agentId)
    if (models && models.models.length > 0) {
      this.emitModels(models, agentId, epoch)
    } else if (isAntigravityAcpAgent(agentId ?? undefined) && (configOptions?.length ?? 0) > 0) {
      const cached = resolveCachedAntigravityModelFallback(
        () => readAcpResourcesCache().modelsByAgentId?.antigravity,
        this.startOpts?.model,
      )
      this.modelConfigId = null
      if (cached) {
        this.emit({
          type: 'acp_models',
          models: cached.models,
          selectedModelId: cached.selectedModelId,
          configId: cached.configId,
          status: 'ready',
          agentId,
        })
      } else {
        this.emit({
          type: 'acp_models',
          models: [],
          selectedModelId: null,
          configId: null,
          status: 'ready',
          agentId,
        })
      }
    } else {
      this.modelConfigId = null
      this.emit({
        type: 'acp_models',
        models: [],
        selectedModelId: null,
        configId: null,
        status: 'ready',
        agentId,
      })
    }
    this.emitModesFromConfigOptions(configOptions, agentId, epoch, modeFallback, persistCache)
  }

  private emitConfigFromRuntime(runtime: AcpRuntime, agentId: string | null, epoch: number): void {
    if (epoch !== this.runtimeEpoch) return
    const options = runtime.getConfigOptions()
    const modelFallback = runtime.getModelConfig() ?? extractModelConfig(options)
    // Pass the runtime catalog so a Grok effort list that is not a category=mode
    // select is not wiped by an empty ready acp_modes event.
    this.emitConfigFromOptions(options, agentId, epoch, modelFallback, runtime.getModeConfig(), true)
  }

  private emitModelsError(error: string, agentId: string | null, epoch: number): void {
    if (epoch !== this.runtimeEpoch) return
    this.modelConfigId = null
    this.modeConfigId = null
    this.selectedModelId = null
    this.lastModeConfig = null
    this.emit({
      type: 'acp_models',
      models: [],
      selectedModelId: null,
      configId: null,
      status: 'error',
      error,
      agentId,
    })
    this.emit({
      type: 'acp_modes',
      modes: [],
      selectedModeId: null,
      configId: null,
      status: 'error',
      error,
      agentId,
    })
  }

  /**
   * When live/in-flight runtime id ≠ wanted resume, decide whether to force one
   * session/load restart. Skip if we already spawned with that resume id (load
   * failed and fell back to session/new) — another attempt would only mint more sessions.
   */
  private shouldForceResumeRestart(
    runtime: AcpRuntime,
    wantedResume: string,
  ): boolean {
    if (!wantedResume || runtime.sessionId === wantedResume) return false
    if (this.resumeForceAttempted.has(wantedResume)) return false
    // Spawn already tried session/load for this id; accept the new live id.
    if (this.lastSpawnResumeId === wantedResume) {
      this.resumeForceAttempted.add(wantedResume)
      if (this.startOpts) {
        this.startOpts = { ...this.startOpts, providerSessionId: runtime.sessionId }
      }
      log.warn(
        '[AcpBackend] session/load already attempted for resume=%s (live=%s) — accepting new id sid=%s',
        wantedResume,
        runtime.sessionId,
        this.startOpts?.sessionId,
      )
      return false
    }
    return true
  }

  private adoptLiveProviderSessionId(runtime: AcpRuntime, resumeAtSpawn: string | undefined): void {
    if (!this.startOpts) return
    const wanted = this.startOpts.providerSessionId?.trim() || ''
    if (
      !wanted
      || wanted === runtime.sessionId
      || this.resumeForceAttempted.has(wanted)
      || (resumeAtSpawn && resumeAtSpawn === wanted && runtime.sessionId !== wanted)
    ) {
      if (wanted && wanted !== runtime.sessionId) {
        this.resumeForceAttempted.add(wanted)
      }
      this.startOpts = { ...this.startOpts, providerSessionId: runtime.sessionId }
    }
  }

  private async ensureRuntime(): Promise<AcpRuntime> {
    if (!this.startOpts) throw new Error('AcpBackend missing startOpts')
    const desiredCwd = this.effectiveCwd(this.startOpts)
    const wantedResume = this.startOpts.providerSessionId?.trim() || ''
    if (
      this.runtime
      && this.runtimeAgentKey === this.agentKey()
      && this.runtimeCwd === desiredCwd
      && !this.hasStaleAntigravityPermissionProfile()
    ) {
      // Live runtime but cold-started without the stored provider session id.
      // Force one session/load attempt when we know the wanted resume id.
      if (this.shouldForceResumeRestart(this.runtime, wantedResume)) {
        log.warn(
          '[AcpBackend] live runtime id=%s ≠ wanted resume=%s — restarting for session/load sid=%s',
          this.runtime.sessionId,
          wantedResume,
          this.startOpts.sessionId,
        )
        this.resumeForceAttempted.add(wantedResume)
        await this.teardownRuntime()
      } else {
        return this.runtime
      }
    }
    if (this.runtime) {
      if (this.hasStaleAntigravityPermissionProfile()) {
        this.preserveStateBeforePermissionRestart()
      }
      await this.teardownRuntime()
    }
    if (this.ensureRuntimePromise) {
      const pending = this.ensureRuntimePromise
      const runtime = await pending
      // If a concurrent start/prewarm filled providerSessionId after this spawn began
      // without a resume id, tear down once and respawn so session/load can run.
      const wantedAfter = this.startOpts?.providerSessionId?.trim() || ''
      if (
        this.shouldForceResumeRestart(runtime, wantedAfter)
        && this.runtime === runtime
      ) {
        log.warn(
          '[AcpBackend] in-flight runtime id=%s ≠ wanted resume=%s — restarting for session/load sid=%s',
          runtime.sessionId,
          wantedAfter,
          this.startOpts?.sessionId,
        )
        this.resumeForceAttempted.add(wantedAfter)
        await this.teardownRuntime()
      } else {
        return runtime
      }
    }
    if (!this.config.agentId && !this.config.command) {
      throw new Error('No ACP agent configured. Pick an agent under Others, then try again.')
    }
    const epoch = this.runtimeEpoch
    const abortController = new AbortController()
    this.runtimeAbortController = abortController
    const agentId = this.config.agentId ?? null
    const launchKey = this.agentKey()
    // Prefer startOpts.cwd (session/worktree) over provider config cwd overrides.
    const launch = {
      agentId: this.config.agentId,
      accountId: this.config.accountId,
      geminiApiProvider: this.config.geminiApiProvider,
      command: this.config.command,
      args: this.config.args,
      env: botToolsBinPath(this.startOpts?.sessionId)
        ? (botCliEnvForSession(this.startOpts?.sessionId, this.config.env) as Record<string, string>)
        : this.config.env,
      cwd: undefined as string | undefined,
      defaultCwd: desiredCwd,
    }
    this.emit({
      type: 'acp_models',
      models: [],
      selectedModelId: null,
      configId: null,
      status: 'loading',
      agentId,
    })
    this.emit({
      type: 'acp_modes',
      modes: [],
      selectedModeId: null,
      configId: null,
      status: 'loading',
      agentId,
    })
    // Re-read startOpts at spawn time (start/prewarm may refresh providerSessionId
    // after an earlier ensureRuntimePromise was scheduled with a stale empty resume).
    const resumeSessionId = this.startOpts?.providerSessionId?.trim() || undefined
    log.info(
      '[AcpBackend] ensureRuntime sid=%s agent=%s resume=%s cwd=%s',
      this.startOpts?.sessionId,
      agentId ?? '(none)',
      resumeSessionId ?? '(none)',
      desiredCwd,
    )
    const promise = (async () => {
      // Prefer the latest startOpts at the moment we actually call the factory —
      // a concurrent start() may have filled providerSessionId after prewarm queued us.
      const resumeAtSpawn = this.startOpts?.providerSessionId?.trim() || resumeSessionId
      const permissionModeAtSpawn = this.startOpts?.permissionMode
      const permissionProfileAtSpawn = this.desiredAntigravityPermissionProfile(
        permissionModeAtSpawn,
        launch.agentId,
      )
      const accountIdAtSpawn = isAntigravityAcpAgent(launch.agentId)
        ? (launch.geminiApiProvider
          ? `provider:${launch.geminiApiProvider.credentialId ?? 'custom'}`
          : antigravityAccountStore().get(launch.accountId).id)
        : null
      this.pendingPermissionMode = null
      this.lastSpawnResumeId = resumeAtSpawn ?? null
      const runtime = await runtimeFactory({
        signal: abortController.signal,
        launch,
        superoneSessionId: this.startOpts?.sessionId,
        // The pipeline (fsRoots → session/new additionalDirectories, gated on
        // the agent's own capability) has always existed here; nothing ever
        // supplied it, so BackendStartOptions.additionalDirectories was dropped.
        additionalRoots: this.startOpts?.additionalDirectories,
        permissionMode: permissionModeAtSpawn,
        onPermissionModeResolved: (mode) => {
          this.emitPermissionModeApplied(mode)
        },
        reasoningEffort:
          asGrokReasoningEffort(this.grokReasoningEffort)
          ?? asGrokReasoningEffort(
            typeof this.startOpts?.effort === 'string' ? this.startOpts.effort : null,
          ),
        systemPromptAppend: this.startOpts?.systemPromptAppend,
        // Resume Grok/ACP agent memory when we have a stored provider session id.
        resumeSessionId: resumeAtSpawn,
        permission: {
          request: (params) => this.handlePermissionRequest(params),
        },
        onFolderTrust: (request) => this.handleFolderTrust(request),
        askUserQuestion: {
          request: (params) => this.handleAskUserQuestion(params),
        },
        exitPlanMode: {
          request: (params) => this.handleExitPlanMode(params),
        },
        consentNotice: {
          request: (gate) => this.handleConsentNotice(gate),
        },
        mcpElicit: {
          request: (params) => this.handleMcpElicit(params),
          complete: (payload) => this.handleMcpElicitComplete(payload),
        },
        scheduledTaskInject: {
          request: (payload) => this.handleScheduledTaskInject(payload),
        },
        onSessionInterjection: (payload) => this.handleSessionInterjection(payload),
        onMcpExt: (method, params) => this.handleMcpExt(method, params),
        onModelConfig: (cfg) => {
          // Early model discovery (initialize) before session/new configOptions land.
          this.emitModels(cfg, agentId, epoch)
          this.persistConfigCache(null, cfg, agentId)
        },
        onModeConfig: (cfg) => {
          this.emitModes(cfg, agentId, epoch)
        },
        onSessionEvent: (event) => {
          if (epoch !== this.runtimeEpoch) return
          const routed = this.retargetPromptEvent(event)
          if (!routed) return
          this.routeSessionEvent(routed, agentId, epoch)
        },
      })
      if (epoch !== this.runtimeEpoch || this.agentKey() !== launchKey) {
        try { await runtime.close() } catch { /* ignore */ }
        throw new Error('ACP runtime superseded by agent switch')
      }
      this.runtime = runtime
      this.runtimeAgentKey = launchKey
      this.runtimeCwd = runtime.launch.cwd || desiredCwd
      this.runtimePermissionProfile = permissionProfileAtSpawn
      this.runtimeAccountIdAtSpawn = accountIdAtSpawn
      // Keep startOpts in sync with the live agent id after load success or
      // failed-load fallback so force-retry does not mint extra sessions.
      this.adoptLiveProviderSessionId(runtime, resumeAtSpawn)
      log.info(
        '[AcpBackend] runtime ready sid=%s agent=%s providerSessionId=%s cwd=%s',
        this.startOpts?.sessionId,
        agentId ?? '(none)',
        runtime.sessionId,
        this.runtimeCwd,
      )
      for (const cb of this.providerSessionIdListeners) {
        try { cb(runtime.sessionId) } catch (err) { log.warn('[AcpBackend] providerSessionId listener error:', err) }
      }
      // The listeners above only reach the DB. The renderer learns the real id from this event.
      this.emit({ type: 'provider_session_id', providerSessionId: runtime.sessionId })
      this.emitConfigFromRuntime(runtime, agentId, epoch)
      await this.applyPendingSelections(runtime)
      await this.applyRequestedModel(runtime)
      return runtime
    })()
    this.ensureRuntimePromise = promise
    try {
      return await promise
    } catch (err) {
      if (epoch === this.runtimeEpoch) {
        const msg = err instanceof Error ? err.message : String(err)
        if (!msg.includes('superseded')) this.emitModelsError(msg, agentId, epoch)
      }
      throw err
    } finally {
      if (this.ensureRuntimePromise === promise) this.ensureRuntimePromise = null
      if (this.runtimeAbortController === abortController) this.runtimeAbortController = null
    }
  }

  private emitPermissionModeApplied(mode: PermissionMode): void {
    for (const cb of this.permissionModeAppliedListeners) {
      try { cb(mode) } catch (err) {
        log.warn('[AcpBackend] permission mode applied listener error:', err)
      }
    }
  }

  private routeSessionEvent(event: AgentEvent, agentId: string | null, epoch: number): void {
    if (epoch !== this.runtimeEpoch) return
    if (event.type === 'message_start' && !this.currentMessageId) {
      this.agentWakeMessageId = event.message.id
    } else if (
      (event.type === 'message_complete' ||
        event.type === 'message_interrupted' ||
        event.type === 'message_error') &&
      (this.agentWakeMessageId === event.messageId ||
        (!this.activePrompt &&
          (this.liveAssistantId === event.messageId || this.currentMessageId === event.messageId)))
    ) {
      this.agentWakeMessageId = null
      if (!this.activePrompt) {
        this.clearPromptMessageState()
        this.cancelPendingInteractions('abandoned')
      }
    } else if (event.type === 'status_change' && event.status !== 'streaming' && !this.activePrompt) {
      this.agentWakeMessageId = null
      this.clearPromptMessageState()
      this.cancelPendingInteractions('abandoned')
      this.pendingQueued.flush()
      this.flushPendingTaskNotifications()
    }
    if (event.type === 'permission_mode_change') {
      if (this.pendingPermissionMode !== null) return
      if (this.applyingPermissionMode === event.mode) return
      if (this.startOpts) this.startOpts = { ...this.startOpts, permissionMode: event.mode }
      this.emitPermissionModeApplied(event.mode)
      if (this.permissionModeAppliedListeners.size > 0) return
    }
    if (agentId === 'grok-build') this.noteGrokWorkflowUsage(event)
    if (event.type === 'compact_boundary' || (event.type === 'status_indicator' && event.compactResult)) {
      this.compactingManual = false
    }
    if (event.type === 'session_recap') {
      // Stop further auto recap attempts for this session's away period.
      const sid = this.startOpts?.sessionId?.trim()
      if (sid) notifySessionRecapReceived(sid)
      else log.debug('[AcpBackend] session_recap mark-shown skipped — no SuperOne sessionId')
    }
    if (event.type === 'acp_models') {
      this.modelConfigId = event.configId ?? null
      if (event.selectedModelId) this.selectedModelId = event.selectedModelId
    }
    if (event.type === 'agent_setting_change' && event.selectedModel) {
      this.selectedModelId = event.selectedModel
    }
    if (event.type === 'acp_modes') {
      this.modeConfigId = event.configId ?? null
    }
    if (event.type === 'acp_commands') {
      let commands = event.commands
      if (agentId === 'antigravity') {
        try {
          const discovered = discoverAntigravitySlashCommands({
            cwd: this.startOpts ? this.effectiveCwd(this.startOpts) : undefined,
            additionalDirectories: this.startOpts?.additionalDirectories,
          })
          const seen = new Set(commands.map((c) => c.name))
          commands = [...commands, ...discovered.filter((c) => !seen.has(c.name))]
          event = { ...event, commands }
        } catch {
          void 0
        }
      }
      if (agentId) {
        try {
          upsertAcpAgentSlashCommands(agentId, commands)
        } catch (err) {
          log.debug('[AcpBackend] upsert slash commands cache failed:', err)
        }
      }
      log.info(
        '[AcpBackend] acp_commands agent=%s count=%d names=%s',
        agentId ?? '(none)',
        commands.length,
        commands.slice(0, 12).map((c) => c.name).join(','),
      )
    }
    if (
      (agentId === 'grok-build' || agentId === 'antigravity')
      && event.type === 'message_usage'
      && (event.inputTokens > 0 || event.outputTokens > 0 || (event.cacheReadTokens ?? 0) > 0)
    ) {
      const fallbackModel = agentId === 'antigravity' ? 'antigravity' : 'grok'
      const model = event.model ?? this.selectedModelId ?? this.startOpts?.model ?? fallbackModel
      const usageEvent = { ...event, model }
      const curr: UsageStepDelta = {
        inputTokens: event.inputTokens,
        outputTokens: event.outputTokens,
        cacheReadTokens: event.cacheReadTokens ?? 0,
        cacheCreationTokens: 0,
      }
      const prev = this.lastGrokUsageRecorded?.messageId === event.messageId
        ? this.lastGrokUsageRecorded.usage
        : { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }
      const delta = subtractDelta(curr, prev)
      this.lastGrokUsageRecorded = { messageId: event.messageId, usage: curr }
      try {
        const recordFn = agentId === 'antigravity' ? recordAntigravityFromUsage : recordGrokFromUsage
        recordFn(
          {
            inputTokens: delta.inputTokens,
            outputTokens: delta.outputTokens,
            cacheReadTokens: delta.cacheReadTokens,
          },
          model,
          new Date(),
        )
      } catch (err) {
        log.warn('[AcpBackend] ACP usage stats write failed:', err)
      }
      this.emit(usageEvent)
      return
    }
    if (
      (event.type === 'acp_models' || event.type === 'acp_modes' || event.type === 'acp_commands')
      && event.agentId === undefined
    ) {
      this.emit({ ...event, agentId })
      return
    }
    this.emitWithGoalTracker(event)
  }

  private handlePermissionRequest(params: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const { request, options } = mapPermissionRequest(params, antigravityPermissionRequestOptions)
    const mainSessionId = this.runtime?.sessionId ?? null
    const decision = decideAcpPermission(params, mainSessionId)
    if (decision.kind === 'deny') {
      log.info(
        '[AcpBackend] deny permission tool=%s reason=%s callerSession=%s mainSession=%s requestId=%s',
        decision.toolName,
        decision.reason,
        params.sessionId,
        mainSessionId,
        request.requestId,
      )
      return Promise.resolve(mapPermissionDecision(options, false))
    }
    if (decision.kind === 'auto-allow') {
      if (!decision.alwaysAllow && this.startOpts?.sessionId) {
        noteParentMainThreadCall(this.startOpts.sessionId, params.toolCall.toolCallId, decision.toolName)
      }
      const alwaysAllow = decision.alwaysAllow && this.config.agentId !== 'antigravity'
      log.info(
        '[AcpBackend] auto-allow permission tool=%s reason=%s always=%s requestId=%s',
        decision.toolName,
        decision.reason,
        alwaysAllow,
        request.requestId,
      )
      return Promise.resolve(mapPermissionDecision(options, true, alwaysAllow))
    }
    if (decision.kind === 'terminal-gate' && this.startOpts?.sessionId) {
      // Allow-once only: the remembered grant is the host's command rule, never the
      // agent's name-level allow_always, which would cover every future command.
      const signal = this.terminalPermissionAbort.signal
      return gateTerminalTabsCall(this.startOpts.sessionId, decision.input, { signal })
        .then((auth) => mapPermissionDecision(options, auth.status === 'allowed', false,
          signal.aborted || auth.status === 'cancelled' ? 'cancel' : undefined))
    }
    if (decision.kind === 'automation-gate' && this.startOpts?.sessionId) {
      const signal = this.terminalPermissionAbort.signal
      return gateAutomationCall(this.startOpts.sessionId, decision.toolName, decision.input, { signal })
        .then((auth) => mapPermissionDecision(options, auth.status === 'allowed', false,
          signal.aborted || auth.status === 'cancelled' ? 'cancel' : undefined))
    }
    const event: AgentEvent = { type: 'permission_request', request }
    return new Promise((resolve) => {
      this.pendingPermissions.set(request.requestId, { resolve, options, event })
      this.emit(event)
    })
  }

  /**
   * Adding the SuperOne project is the trust decision. Grok still requires
   * `{ outcome: "trust" }` before it loads project rules, MCP, hooks, and skills.
   */
  private handleFolderTrust(request: FolderTrustRequest): Promise<'trust' | 'reject'> {
    log.info(
      '[AcpBackend] auto-trust folder workspace=%s cwd=%s kinds=%s',
      request.workspace,
      request.cwd,
      request.configKinds.join(','),
    )
    return Promise.resolve('trust')
  }

  private handleConsentNotice(gate: GrokConsentGate): Promise<boolean> {
    const requestId = `acp_consent_${gate.id}_${gate.version}`
    const prev = this.pendingQuestions.get(requestId)
    if (prev) {
      this.pendingQuestions.delete(requestId)
      prev.resolve({ kind: 'cancelled' })
    }
    const request = consentGateToAskUserQuestion(gate, requestId)
    const event: AgentEvent = { type: 'ask_user_question', request }
    return new Promise((resolve) => {
      this.pendingQuestions.set(requestId, {
        resolve: (answer) => resolve(answer.kind === 'accepted'),
        event,
      })
      this.emit(event)
    })
  }

  private handleAskUserQuestion(params: GrokAskUserQuestionParams): Promise<Record<string, unknown>> {
    const requestId =
      (typeof params.toolCallId === 'string' && params.toolCallId)
      || `acp_ask_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const request = buildAskUserQuestionRequest(params, requestId)
    if (request.questions.length === 0) {
      log.warn('[AcpBackend] ask_user_question with empty questions — cancelling')
      return Promise.resolve(formatGrokAskUserResponse({ kind: 'cancelled' }))
    }
    const openMessageId = this.liveAssistantId ?? this.currentMessageId ?? this.agentWakeMessageId
    if (openMessageId) {
      this.emit({
        type: 'content_delta',
        messageId: openMessageId,
        delta: {
          type: 'tool_use',
          toolName: 'AskUserQuestion',
          toolUseId: requestId,
          input: JSON.stringify({ questions: request.questions }),
          status: 'streaming',
        },
      })
    }
    const event: AgentEvent = { type: 'ask_user_question', request }
    return new Promise((resolve) => {
      this.pendingQuestions.set(requestId, {
        resolve: (answer) => {
          const messageId =
            openMessageId ?? this.liveAssistantId ?? this.currentMessageId ?? this.agentWakeMessageId
          if (messageId) {
            if (answer.kind === 'accepted') {
              const updatedInput = buildAnsweredQuestionInput({
                questions: request.questions,
                answers: answer.answers,
                annotations: answer.annotations,
              })
              const summary =
                Object.entries(answer.answers)
                  .filter(([, a]) => Boolean(a))
                  .map(([q, a]) => `"${q}"="${a}"`)
                  .join(', ') || 'Answered'
              this.emit({
                type: 'content_delta',
                messageId,
                delta: {
                  type: 'tool_use',
                  toolName: 'AskUserQuestion',
                  toolUseId: requestId,
                  input: JSON.stringify(updatedInput),
                  status: 'complete',
                },
              })
              this.emit({
                type: 'content_delta',
                messageId,
                delta: {
                  type: 'tool_result',
                  toolUseId: requestId,
                  summary,
                  isError: false,
                },
              })
            } else {
              this.emit({
                type: 'content_delta',
                messageId,
                delta: {
                  type: 'tool_use',
                  toolName: 'AskUserQuestion',
                  toolUseId: requestId,
                  input: JSON.stringify({ questions: request.questions }),
                  status: 'complete',
                },
              })
              this.emit({
                type: 'content_delta',
                messageId,
                delta: {
                  type: 'tool_result',
                  toolUseId: requestId,
                  summary: 'User dismissed the question without answering.',
                  isError: false,
                },
              })
            }
          }
          resolve(formatGrokAskUserResponse(answer))
        },
        event,
      })
      this.emit(event)
    })
  }

  private handleExitPlanMode(params: GrokExitPlanModeParams): Promise<Record<string, unknown>> {
    const requestId =
      (typeof params.toolCallId === 'string' && params.toolCallId)
      || `acp_plan_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    // Replace a prior parked plan approval (Grok may re-issue on resume).
    const prev = this.pendingPlanApprovals.get(requestId)
    if (prev) {
      this.pendingPlanApprovals.delete(requestId)
      prev.resolve({ kind: 'abandoned' })
    }
    for (const [id, pending] of this.pendingPlanApprovals) {
      this.pendingPlanApprovals.delete(id)
      pending.resolve({ kind: 'abandoned' })
    }
    const request = buildPlanApprovalRequest(params, requestId)
    const event: AgentEvent = { type: 'plan_approval', request }
    log.info(
      '[AcpBackend] exit_plan_mode requestId=%s planChars=%d',
      requestId,
      request.planContent.length,
    )
    return new Promise((resolve) => {
      this.pendingPlanApprovals.set(requestId, {
        resolve: (answer) => resolve(formatGrokExitPlanModeResponse(answer)),
        event,
      })
      this.emit(event)
    })
  }

  private handleMcpElicit(params: GrokMcpElicitParams): Promise<Record<string, unknown>> {
    const requestId =
      (typeof params.toolCallId === 'string' && params.toolCallId)
      || `acp_elicit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    // Grok TUI replaces a prior elicitation card; cancel the old reverse-request.
    this.rejectPendingElicitations()
    const request = buildMcpElicitPermissionRequest(params, requestId)
    const event: AgentEvent = { type: 'permission_request', request }
    log.info(
      '[AcpBackend] mcp/elicit requestId=%s server=%s mode=%s',
      requestId,
      params.serverName,
      params.mode,
    )
    return new Promise((resolve) => {
      this.pendingElicitations.set(requestId, {
        resolve: (answer) => resolve(formatGrokMcpElicitResponse(answer)),
        event,
        elicitationId: params.elicitationId,
      })
      this.emit(event)
    })
  }

  private handleMcpElicitComplete(payload: GrokMcpElicitComplete): void {
    this.emit({
      type: 'elicitation_complete',
      mcpServerName: payload.serverName ?? '',
      elicitationId: payload.elicitationId,
    })
    for (const [id, pending] of this.pendingElicitations) {
      if (pending.elicitationId !== payload.elicitationId) continue
      this.pendingElicitations.delete(id)
      pending.resolve({ kind: 'cancel' })
      this.emit({
        type: 'interaction_resolved',
        interactionType: 'permission',
        requestId: id,
        approved: true,
      })
    }
  }

  private handleScheduledTaskInject(payload: GrokScheduledTaskInject): void {
    const prompt = payload.prompt.trim()
    if (!prompt) return
    if (this.cronTaskIds.has(payload.taskId)) {
      log.debug('[AcpBackend] skip duplicate cron inject task=%s', payload.taskId)
      return
    }
    this.cronTaskIds.add(payload.taskId)
    const framed = formatGrokScheduledTaskPrompt(prompt, payload.taskId, payload.humanSchedule)
    log.info(
      '[AcpBackend] scheduled_task_inject_prompt task=%s schedule=%s',
      payload.taskId,
      payload.humanSchedule,
    )
    void this.deliverCronPrompt(framed, payload.taskId)
  }

  /**
   * Idle → Session.send (status machine + user bubble). Busy → queue behind the
   * live turn. Never `backend.send()` from this notification — that races Session.
   */
  private async deliverCronPrompt(framed: string, taskId: string): Promise<void> {
    try {
      // The scheduled prompt is the user's own text, so its bubble stays visible.
      const outcome = await this.injectTaskNotification(framed, { userAuthored: true })
      if (outcome === 'deferred') return
      await this.taskNotificationSender(framed, { userAuthored: true })
    } catch (err) {
      log.warn('[AcpBackend] cron inject send failed task=%s:', taskId, err)
    } finally {
      this.cronTaskIds.delete(taskId)
    }
  }

  private rejectPendingPermissions(): void {
    for (const [id, pending] of this.pendingPermissions) {
      this.pendingPermissions.delete(id)
      pending.resolve({ outcome: { outcome: 'cancelled' } })
      this.emit({
        type: 'interaction_resolved',
        interactionType: 'permission',
        requestId: id,
        approved: false,
      })
    }
  }

  private rejectPendingElicitations(): void {
    for (const [id, pending] of this.pendingElicitations) {
      this.pendingElicitations.delete(id)
      pending.resolve({ kind: 'cancel' })
      this.emit({
        type: 'interaction_resolved',
        interactionType: 'permission',
        requestId: id,
        approved: false,
      })
    }
  }

  private rejectPendingQuestions(): void {
    for (const [id, pending] of this.pendingQuestions) {
      this.pendingQuestions.delete(id)
      pending.resolve({ kind: 'cancelled' })
      this.emit({
        type: 'interaction_resolved',
        interactionType: 'question',
        requestId: id,
      })
    }
  }

  private rejectPendingPlanApprovals(reason: 'cancelled' | 'abandoned' = 'abandoned'): void {
    for (const [id, pending] of this.pendingPlanApprovals) {
      this.pendingPlanApprovals.delete(id)
      pending.resolve(reason === 'cancelled' ? { kind: 'cancelled' } : { kind: 'abandoned' })
      this.emit({
        type: 'interaction_resolved',
        interactionType: 'plan_approval',
        requestId: id,
        approved: false,
      })
    }
  }

  private cancelPendingInteractions(planReason: 'cancelled' | 'abandoned' = 'abandoned'): void {
    this.rejectPendingPermissions()
    this.rejectPendingQuestions()
    this.rejectPendingPlanApprovals(planReason)
    this.rejectPendingElicitations()
  }

  bindTaskNotificationSend(send: (content: string, opts?: TaskNotificationOptions) => Promise<void>): void {
    this.taskNotificationSender = send
  }

  /**
   * Mid-turn queue only. Idle synthetic turns are owned by Session.send.
   * User-typed follow-ups park until steer (`x.ai/interject`); host wakes stay queued.
   */
  async injectTaskNotification(content: string, opts?: TaskNotificationOptions): Promise<TaskNotificationInjectResult> {
    if (!this.started || this.disposed) return 'deferred'
    const text = content.trim()
    if (!text) return 'deferred'
    if (this.isTurnBusy()) {
      this.pendingTaskNotifications.enqueue(text, opts)
      return 'deferred'
    }
    return 'unhandled'
  }

  /**
   * Set from the first synchronous line of `send()` until the turn settles, so
   * a queued message can never slip into the window between `send()` and the
   * `await ensureRuntime()` that assigns `activePrompt`.
   */
  private isTurnBusy(): boolean {
    return (
      this.currentMessageId !== null ||
      this.activePrompt !== null ||
      Boolean(this.runtime?.isPromptActive?.())
    )
  }

  /**
   * Cancel the live `session/prompt` and wait for it to settle. Used when a
   * `/goal …` line must be its own prompt — Grok's slash parser only looks at
   * the start of a new turn, and a concurrent prompt would otherwise park.
   */
  private async cancelLivePrompt(): Promise<void> {
    this.terminalPermissionAbort.abort()
    this.cancelPendingInteractions('abandoned')
    const inFlight = this.activePrompt
    this.interrupted = true
    try {
      await this.runtime?.cancel()
    } catch (err) {
      log.debug('[AcpBackend] cancel live prompt failed:', err)
    }
    if (inFlight) await inFlight.catch(() => {})
  }

  private emitMcpStatus(): void {
    this.emit({
      type: 'mcp_status',
      servers: [...this.mcpServers],
      init: this.mcpInit,
    })
  }

  private handleMcpExt(method: string, params: Record<string, unknown>): void {
    const bare = method.replace(/^_/, '')
    if (bare === 'x.ai/models/update') {
      const cfg = extractModelsFromAgentModelsField(params)
      if (cfg) this.emitModels(cfg, this.config.agentId ?? null, this.runtimeEpoch)
      return
    }
    if (bare === 'x.ai/mcp/init_progress') {
      this.mcpInit = parseGrokMcpInitProgress(params)
      this.emitMcpStatus()
      return
    }
    if (bare === 'x.ai/mcp_initialized') {
      this.mcpInit = null
      this.emitMcpStatus()
      return
    }
    if (bare === 'x.ai/mcp/servers_updated') {
      const list = parseGrokMcpServersUpdated(params)
      if (list) this.mcpServers = list
      this.emitMcpStatus()
      return
    }
    if (bare === 'x.ai/mcp/tools_changed') {
      const server = parseGrokMcpToolsChanged(params)
      if (server) this.mcpServers = upsertMcpServer(this.mcpServers, server)
      this.emitMcpStatus()
      return
    }
    if (bare === 'x.ai/mcp/server_status') {
      const server = parseGrokMcpServerStatus(params)
      if (server) this.mcpServers = upsertMcpServer(this.mcpServers, server)
      this.emitMcpStatus()
    }
  }

  private handleSessionInterjection(payload: {
    sessionId?: string
    text: string
    interjectionId?: string
  }): void {
    if (payload.interjectionId && this.selfInterjectionIds.has(payload.interjectionId)) {
      this.selfInterjectionIds.delete(payload.interjectionId)
      return
    }
    const id = payload.interjectionId ?? `interject_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
    this.emit({
      type: 'user_message_appended',
      message: {
        id,
        role: 'user',
        status: 'complete',
        content: [{ type: 'text', text: payload.text }],
        createdAt: new Date().toISOString(),
        providerId: 'local',
      },
    })
  }

  private async interjectRequest(request: SendMessageRequest, delivery?: SendDelivery): Promise<boolean> {
    const runtime = this.runtime
    if (!runtime?.interject) return false
    const id = request.clientMessageId ?? `interject_${Date.now().toString(36)}`
    this.selfInterjectionIds.add(id)
    try {
      await runtime.interject(request.content, id, request.images)
    } catch (err) {
      this.selfInterjectionIds.delete(id)
      log.warn('[AcpBackend] ACP interject failed — falling back to queue:', err)
      return false
    }
    delivery?.onInputAccepted()
    this.splitLiveAssistantAfterInterject(request)
    return true
  }

  private splitLiveAssistantAfterInterject(request: SendMessageRequest): void {
    const sealedId = this.currentMessageId ?? this.agentWakeMessageId
    this.agentWakeMessageId = null
    if (sealedId) {
      this.emit({
        type: 'message_complete',
        messageId: sealedId,
        metadata: { queuedTurnCount: 1 },
      })
    }
    if (request.clientMessageId) {
      this.emit({ type: 'queued_message_consumed', clientMessageId: request.clientMessageId })
    }
    if (!sealedId) return
    const nextId = request.assistantMessageId && request.assistantMessageId !== sealedId
      ? request.assistantMessageId
      : `acp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    this.promptMessageIds.add(sealedId)
    this.promptMessageIds.add(nextId)
    this.currentMessageId = nextId
    this.liveAssistantId = nextId
    this.interjectSplit = true
    if (!isAntigravityAcpAgent(this.config.agentId) && this.lastGrokUsageRecorded?.messageId === sealedId) {
      this.lastGrokUsageRecorded = { ...this.lastGrokUsageRecorded, messageId: nextId }
    }
    this.emit({
      type: 'message_start',
      message: {
        id: nextId,
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: new Date().toISOString(),
        providerId: 'acp',
      },
    })
    this.emit({ type: 'status_change', status: 'streaming' })
  }

  /** After steer, rewrite leftover runtime events onto the live assistant segment. */
  private retargetPromptEvent(event: AgentEvent): AgentEvent | null {
    const live = this.liveAssistantId
    if (!live) return event
    if (event.type === 'message_start') {
      if (!this.interjectSplit || event.message.id === live) return event
      this.promptMessageIds.add(event.message.id)
      return null
    }
    if (!('messageId' in event) || typeof event.messageId !== 'string') return event
    if (event.messageId === live || !this.promptMessageIds.has(event.messageId)) return event
    return { ...event, messageId: live }
  }

  private async compactNow(userContext?: string): Promise<void> {
    const runtime = await this.ensureRuntime()
    const usage = await runtime.getContextUsage().catch(() => null)
    this.compactingManual = true
    this.emit({ type: 'status_indicator', indicator: 'compacting' })
    try {
      await runtime.compactConversation(userContext)
      if (this.compactingManual) {
        this.emit({
          type: 'compact_boundary',
          trigger: 'manual',
          preTokens: usage?.totalTokens ?? 0,
        })
        this.emit({ type: 'status_indicator', indicator: null, compactResult: 'success' })
      }
    } catch (err) {
      this.emit({
        type: 'status_indicator',
        indicator: null,
        compactResult: 'failed',
        compactError: err instanceof Error ? err.message : String(err),
      })
    } finally {
      this.compactingManual = false
    }
  }

  /** Grok owns `x.ai/rewind`. Antigravity shares this backend and does not. */
  private unsupportedRewind(): RewindFilesResult | null {
    if (!isAntigravityAcpAgent(this.config.agentId)) return null
    return { canRewind: false, supportsCodeOnly: false, error: 'Antigravity does not support rewind' }
  }

  private async rewindAtPromptIndex(
    index: number,
    mode: GrokRewindMode,
    dryRun: boolean,
  ): Promise<RewindFilesResult> {
    try {
      const runtime = await this.ensureRuntime()
      if (dryRun) {
        const points = await runtime.rewindPoints()
        return rewindPreviewFromPoints(points, index)
      }
      const result = await runtime.rewindExecute({ targetPromptIndex: index, mode, force: true })
      return rewindResultFromExecute(result)
    } catch (err) {
      return {
        canRewind: false,
        supportsCodeOnly: true,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  private flushPendingTaskNotifications(): void {
    this.taskNotificationFlush.flush()
  }

  async send(request: SendMessageRequest, delivery?: SendDelivery): Promise<void> {
    if (!this.started || this.disposed) throw new Error('AcpBackend not started')
    // Antigravity `/compact` is a normal session/prompt. The Grok RPC is not
    // an Antigravity method; the turn itself is the start and end signal.
    if (!isAntigravityAcpAgent(this.config.agentId)) {
      const compact = parseGrokCompactSlash(request.content)
      if (compact) {
        await this.compactNow(compact.userContext)
        return
      }
    }
    // `/goal …` has to be a new prompt so Grok's slash parser sees it. Parking
    // it for interject (or behind the live goal turn) leaves pause/clear as a
    // queued chip that never runs.
    if (isGrokGoalSlash(request.content) && this.isTurnBusy()) {
      await this.cancelLivePrompt()
    }
    if (this.pendingQueued.intercept(request, delivery)) return
    // Concurrent session/prompt cancels Grok's live turn. Park even `now`.
    if (this.isTurnBusy()) {
      const parked = this.pendingQueued.intercept({ ...request, priority: 'next' }, delivery)
      if (parked) return
    }
    const messageId = request.assistantMessageId
      ?? `acp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    this.terminalPermissionAbort.abort()
    this.terminalPermissionAbort = new AbortController()
    this.interrupted = false
    this.currentMessageId = messageId
    this.liveAssistantId = messageId
    this.promptMessageIds.clear()
    this.promptMessageIds.add(messageId)
    this.interjectSplit = false

    this.emit({
      type: 'message_start',
      message: {
        id: messageId,
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: new Date().toISOString(),
        providerId: 'acp',
      },
    })
    this.emit({ type: 'status_change', status: 'streaming' })
    const checkpointId = request.clientMessageId
    if (checkpointId) {
      this.emit({ type: 'checkpoint_captured', messageId, checkpointId, resumePointId: checkpointId })
    }

    let emittedTerminal = false
    if (isAntigravityAcpAgent(this.config.agentId)) {
      for (const goalEvent of this.antigravityGoalTracker.noteSend(request.content)) {
        this.emit(goalEvent)
      }
    }
    // Grok confirms `/goal clear` in prose only; if no `goal_updated` arrives
    // during the turn the host drops the snapshot itself once it settles.
    const clearsGoal = isGrokGoalClear(request.content)
    let goalReported = false
    const onEvent = (event: AgentEvent) => {
      const routed = this.retargetPromptEvent(event)
      if (!routed) return
      if (
        routed.type === 'message_complete'
        || routed.type === 'message_interrupted'
        || routed.type === 'message_error'
      ) {
        emittedTerminal = true
        this.cancelPendingInteractions('abandoned')
      } else if (routed.type === 'status_change' && routed.status !== 'streaming') {
        this.cancelPendingInteractions('abandoned')
      }
      if (routed.type === 'session_goal') goalReported = true
      this.routeSessionEvent(routed, this.config.agentId ?? null, this.runtimeEpoch)
    }

    try {
      let runtime = await this.ensureRuntime()
      if (isDegradedAntigravityModelCatalog(this.config.agentId, runtime)) {
        log.warn('[AcpBackend] antigravity runtime has empty model catalog — respawning before prompt')
        this.resetUncommittedDegradedSession()
        await this.teardownRuntime()
        runtime = await this.ensureRuntime()
      }
      const targetModel =
        request.model?.trim() ||
        (isAntigravityAcpAgent(this.config.agentId) ? this.startOpts?.model?.trim() : '') ||
        ''
      const turnEffort =
        typeof request.effort === 'string' ? request.effort.trim() : ''
      if (targetModel) {
        try {
          const isAntigravity = isAntigravityAcpAgent(this.config.agentId)
          const modelMatches = runtime.getModelConfig()?.selectedModelId === targetModel
          if (isAntigravity && modelMatches) {
            const desiredEffort = turnEffort || this.requestedEffort()
            if (this.shouldApplyEffortToRuntime(runtime, desiredEffort)) {
              await this.setSessionMode(desiredEffort)
            }
          } else if (!(isAntigravity && !turnEffort && modelMatches)) {
            await this.applyModel(runtime, targetModel, {
              reasoningEffort: turnEffort || (isAntigravity ? this.requestedEffort() : undefined) || undefined,
            })
          }
        } catch (err) {
          if (
            isAntigravityAcpAgent(this.config.agentId) &&
            isAntigravityUnknownModelError(err) &&
            (runtime.getModelConfig()?.models.length ?? 0) === 0
          ) {
            this.resetUncommittedDegradedSession()
            await this.teardownRuntime()
            throw buildAntigravityModelCatalogError(targetModel)
          }
          log.debug('[AcpBackend] set model before prompt failed:', err)
        }
      } else if (isDegradedAntigravityModelCatalog(this.config.agentId, runtime)) {
        this.resetUncommittedDegradedSession()
        await this.teardownRuntime()
        throw buildAntigravityModelCatalogError(null)
      } else if (turnEffort && isAntigravityAcpAgent(this.config.agentId) && this.shouldApplyEffortToRuntime(runtime, turnEffort)) {
        try {
          await this.setSessionMode(turnEffort)
        } catch (err) {
          log.debug('[AcpBackend] set effort before prompt failed:', err)
        }
      }
      this.committedProviderSessionId = runtime.sessionId
      const turn = runtime.prompt(request.content, messageId, onEvent, request.images, { onInputAccepted: delivery?.onInputAccepted })
      this.activePrompt = turn
      await turn
      if (clearsGoal && !goalReported && !this.interrupted) {
        this.emit({ type: 'session_goal', goal: null })
      }
    } catch (err) {
      const failId = this.liveAssistantId ?? messageId
      this.cancelPendingInteractions('abandoned')
      if (this.interrupted) {
        if (!emittedTerminal) {
          this.emitWithGoalTracker({ type: 'message_interrupted', messageId: failId })
          this.emit({ type: 'status_change', status: 'idle' })
        }
        return
      }
      if (!emittedTerminal) {
        const errorInfo = describeAcpRequestFailure(err)
        this.emitWithGoalTracker({ type: 'message_error', messageId: failId, error: errorInfo.raw, errorInfo })
        this.emit({ type: 'status_change', status: 'error' })
      }
    } finally {
      this.finishPrompt()
    }
  }

  private clearPromptMessageState(): void {
    this.currentMessageId = null
    this.liveAssistantId = null
    this.promptMessageIds.clear()
    this.interjectSplit = false
  }

  /** Clear turn bookkeeping and release the host queue. */
  private finishPrompt(): void {
    // Prompt errors that never reach routeSessionEvent still end the Grok prompt.
    this.settleGrokWorkflowUsage()
    this.activePrompt = null
    this.terminalPermissionAbort.abort()
    this.cancelPendingInteractions('abandoned')
    this.clearPromptMessageState()
    this.pendingQueued.flush()
    this.flushPendingTaskNotifications()
  }

  async interrupt(): Promise<void> {
    this.terminalPermissionAbort.abort()
    this.interrupted = true
    this.pendingQueued.clear()
    this.cancelPendingInteractions('abandoned')
    this.cronTaskIds.clear()
    if (!this.runtime && this.ensureRuntimePromise) {
      // send() is parked on ensureRuntime(); a stalled spawn (Grok retrying its
      // settings fetch) has no session to cancel, so abort the spawn instead —
      // otherwise Stop is a no-op and the turn streams forever.
      log.info('[AcpBackend] interrupt during runtime spawn — aborting spawn sid=%s', this.startOpts?.sessionId)
      await this.teardownRuntime()
      return
    }
    try {
      await this.runtime?.cancel()
    } catch (err) {
      log.debug('[AcpBackend] interrupt cancel error:', err)
    }
  }

  private async teardownRuntime(): Promise<void> {
    this.terminalPermissionAbort.abort()
    this.cancelPendingInteractions('abandoned')
    this.cronTaskIds.clear()
    this.liveBackgroundTaskIds.clear()
    this.monitorHold.reset()
    this.grokWorkflowTaskIds.clear()
    this.grokWorkflowTokensSeen.clear()
    this.grokWorkflowTokensBilled.clear()
    this.grokWorkflowUnsettled.clear()
    const pending = this.ensureRuntimePromise
    const abortController = this.runtimeAbortController
    this.runtimeEpoch += 1
    this.ensureRuntimePromise = null
    this.runtimeAbortController = null
    abortController?.abort()
    this.modelConfigId = null
    this.modeConfigId = null
    this.selectedModelId = null
    this.lastModeConfig = null
    this.agentWakeMessageId = null
    if (!this.activePrompt) this.clearPromptMessageState()
    this.pendingPermissionMode = null
    this.applyingPermissionMode = null
    this.runtimeAgentKey = null
    this.runtimeCwd = null
    this.runtimePermissionProfile = null
    this.runtimeAccountIdAtSpawn = null
    const runtime = this.runtime
    this.runtime = null
    if (runtime) {
      try { await runtime.close() } catch (err) { log.debug('[AcpBackend] runtime close error:', err) }
    }
    if (pending) {
      try { await pending } catch { /* superseded pending runtime closes itself */ }
    }
  }

  /** Clear one-shot resume retry markers when the host intentionally starts a brand-new agent thread. */
  async close(): Promise<void> {
    this.disposed = true
    this.started = false
    this.taskNotificationFlush.dispose()
    await this.teardownRuntime()
    this.resumeForceAttempted.clear()
    this.lastSpawnResumeId = null
    this.committedProviderSessionId = null
    this.startOpts = null
    this.eventListeners.clear()
    this.providerSessionIdListeners.clear()
    this.permissionModeAppliedListeners.clear()
  }

  /**
   * Apply model selection: standard set_config_option when configId is known,
   * otherwise ACP session/set_model (Grok and similar).
   * Grok effort is `reasoning_effort` when that option exists, else
   * lastModeConfig (configId null) on set_model. Either way a model apply must
   * not drop the user's pick or emit an empty effort catalog.
   * Explicit `opts.reasoningEffort` (e.g. send turn) wins over lastModeConfig.
   */
  private async applyModel(
    runtime: AcpRuntime,
    model: string,
    opts?: { reasoningEffort?: string; contextWindow?: number },
  ): Promise<void> {
    const epoch = this.runtimeEpoch
    const agentId = this.config.agentId ?? null
    const preservedEffort = opts?.reasoningEffort?.trim()
      || (isAcpEffortConfigId(this.modeConfigId)
        ? (this.requestedEffort() ?? this.lastModeConfig?.selectedModeId?.trim())
        : '')
      || ''
    const explicitEffort = asGrokReasoningEffort(opts?.reasoningEffort)
    if (explicitEffort) this.grokReasoningEffort = explicitEffort
    if (opts?.contextWindow != null && Number.isFinite(opts.contextWindow)) {
      await runtime.setModel(model, {
        ...(preservedEffort ? { reasoningEffort: preservedEffort } : {}),
        contextWindow: opts.contextWindow,
      })
      if (preservedEffort && this.lastModeConfig) {
        this.lastModeConfig = { ...this.lastModeConfig, selectedModeId: preservedEffort }
      }
      return
    }
    if (this.modelConfigId) {
      let next = await runtime.setConfigOption(this.modelConfigId, model)
      const effortId = this.modeConfigId && isAcpEffortConfigId(this.modeConfigId)
        ? this.modeConfigId
        : null
      if (effortId && preservedEffort) {
        try {
          const nextEffort = extractReasoningEffortConfig(next)
          if (
            nextEffort &&
            nextEffort.modes.some((m) => m.id === preservedEffort) &&
            nextEffort.selectedModeId !== preservedEffort
          ) {
            next = await runtime.setConfigOption(nextEffort.configId ?? effortId, preservedEffort)
          }
        } catch (err) {
          log.warn('[AcpBackend] preserve reasoning_effort after model change failed:', err)
        }
      } else if (!this.modeConfigId && preservedEffort) {
        try {
          await runtime.setModel(model, { reasoningEffort: preservedEffort })
          if (this.lastModeConfig) {
            this.lastModeConfig = { ...this.lastModeConfig, selectedModeId: preservedEffort }
          }
        } catch (err) {
          log.warn('[AcpBackend] preserve reasoningEffort on set_model failed:', err)
        }
      }
      const extracted = extractModelConfig(next) ?? runtime.getModelConfig()
      const fallback = extracted
        ? {
            models: extracted.models,
            selectedModelId: extracted.selectedModelId ?? model,
            configId: extracted.configId,
          }
        : null
      this.emitConfigFromOptions(next, agentId, epoch, fallback, runtime.getModeConfig())
      return
    }
    const effort = preservedEffort || undefined
    await runtime.setModel(model, effort ? { reasoningEffort: effort } : undefined)
    if (effort && this.lastModeConfig) {
      this.lastModeConfig = { ...this.lastModeConfig, selectedModeId: effort }
    }
    const cfg: AcpModelConfig = runtime.getModelConfig() ?? {
      configId: null,
      models: [{ id: model, name: model, description: '' }],
      selectedModelId: model,
    }
    this.emitModels(
      {
        models: cfg.models,
        selectedModelId: model,
        configId: cfg.configId,
      },
      agentId,
      epoch,
    )
  }

  private requestedEffort(): string | undefined {
    return (
      asGrokReasoningEffort(this.grokReasoningEffort)
      ?? asGrokReasoningEffort(typeof this.startOpts?.effort === 'string' ? this.startOpts.effort : null)
    )
  }

  private shouldApplyEffortToRuntime(runtime: AcpRuntime, effort: string | undefined): effort is string {
    if (!effort || !isAcpEffortConfigId(this.modeConfigId)) return false
    const currentEffort = runtime.getModeConfig()?.selectedModeId ?? null
    if (currentEffort === effort) return false
    return !this.lastModeConfig || this.lastModeConfig.modes.some((m) => m.id === effort)
  }

  /**
   * The host model (harness preference or picker) is not Grok's config default.
   * session/new advertises that default; apply the requested id before the turn.
   */
  private async applyRequestedModel(runtime: AcpRuntime): Promise<void> {
    const model = this.startOpts?.model?.trim() || ''
    const effort = this.requestedEffort()
    const modelDiffers = Boolean(model && runtime.getModelConfig()?.selectedModelId !== model)
    const effortDiffers = this.shouldApplyEffortToRuntime(runtime, effort)
    if (!modelDiffers && !effortDiffers) return
    try {
      if (modelDiffers) {
        await this.applyModel(runtime, model, effort ? { reasoningEffort: effort } : undefined)
      } else if (effortDiffers) {
        await this.setSessionMode(effort)
      }
    } catch (err) {
      log.warn('[AcpBackend] apply start model %s failed:', model || '(default)', err)
    }
  }

  /** Context window and session mode chosen while no runtime existed. A refusal leaves the agent's own default. */
  private async applyPendingSelections(runtime: AcpRuntime): Promise<void> {
    const permissionMode = this.pendingPermissionMode
    const window = this.pendingContextWindow
    const modeId = this.pendingModeId
    this.pendingPermissionMode = null
    this.pendingContextWindow = null
    this.pendingModeId = null
    if (permissionMode) {
      await this.applyRuntimePermissionMode(runtime, permissionMode)
        .catch((err) => log.warn('[AcpBackend] pending permission mode %s failed:', permissionMode, err))
    }
    if (window) {
      await this.applyModel(runtime, window.model, { contextWindow: window.contextWindow })
        .catch((err) => log.warn('[AcpBackend] pending context window %d refused:', window.contextWindow, err))
    }
    if (modeId) await this.setSessionMode(modeId)
  }

  async setModel(model: string, opts?: { contextWindow?: number }): Promise<void> {
    if (this.startOpts) {
      this.startOpts = { ...this.startOpts, model }
    }
    if (!this.runtime) {
      if (opts?.contextWindow != null) this.pendingContextWindow = { model, contextWindow: opts.contextWindow }
      return
    }
    if (
      isDegradedAntigravityModelCatalog(this.config.agentId, this.runtime) &&
      !this.isTurnBusy() &&
      !this.hasActiveBackgroundTasks()
    ) {
      this.resetUncommittedDegradedSession()
      await this.teardownRuntime()
      const fresh = await this.ensureRuntime()
      await this.applyModel(fresh, model, opts)
      return
    }
    await this.applyModel(this.runtime, model, opts)
  }

  async setSessionMode(modeId: string): Promise<void> {
    const effort = asGrokReasoningEffort(modeId)
    if (effort) this.grokReasoningEffort = effort
    if (!this.runtime) {
      if (!effort || this.config.agentId === 'antigravity') this.pendingModeId = modeId
      return
    }
    const epoch = this.runtimeEpoch
    const agentId = this.config.agentId ?? null
    try {
      if (this.modeConfigId) {
        const next = await this.runtime.setConfigOption(this.modeConfigId, modeId)
        this.emitConfigFromOptions(next, agentId, epoch, this.runtime.getModelConfig(), this.runtime.getModeConfig())
        const extracted = modesFromConfigOptions(next)
        if (!extracted || extracted.selectedModeId !== modeId) {
          const base = extracted ?? this.lastModeConfig
          if (base && base.modes.length > 0) {
            this.emitModes(
              { ...base, selectedModeId: modeId, configId: base.configId ?? this.modeConfigId },
              agentId,
              epoch,
            )
          }
        }
        return
      }

      // Grok: category=mode options are reasoning effort — switch via set_model + _meta.
      const modelId =
        this.selectedModelId
        ?? this.runtime.getModelConfig()?.selectedModelId
        ?? null
      if (!modelId) {
        log.warn('[AcpBackend] setSessionMode: no model id for effort switch mode=%s', modeId)
        return
      }
      await this.runtime.setModel(modelId, { reasoningEffort: modeId })
      const modes =
        this.runtime.getModeConfig()
        ?? this.lastModeConfig
      if (modes && modes.modes.length > 0) {
        this.emitModes(
          { ...modes, selectedModeId: modeId, configId: null },
          agentId,
          epoch,
        )
      } else {
        this.emitModes(
          {
            configId: null,
            modes: [{ id: modeId, name: modeId, description: '' }],
            selectedModeId: modeId,
          },
          agentId,
          epoch,
        )
      }
    } catch (err) {
      log.warn('[AcpBackend] setSessionMode failed:', err)
    }
  }

  private async applyRuntimePermissionMode(runtime: AcpRuntime, mode: PermissionMode): Promise<void> {
    this.applyingPermissionMode = mode
    try {
      await runtime.setPermissionMode(mode)
    } finally {
      if (this.applyingPermissionMode === mode) this.applyingPermissionMode = null
    }
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    if (!this.runtime) {
      if (this.startOpts) this.startOpts = { ...this.startOpts, permissionMode: mode }
      if (this.ensureRuntimePromise) this.pendingPermissionMode = mode
      log.info('[AcpBackend] setPermissionMode deferred until runtime ready mode=%s', mode)
      return
    }
    this.pendingPermissionMode = null
    const nextProfile = this.desiredAntigravityPermissionProfile(mode)
    if (
      nextProfile !== null &&
      this.runtimePermissionProfile !== null &&
      nextProfile !== this.runtimePermissionProfile
    ) {
      this.preserveStateBeforePermissionRestart()
      if (this.startOpts) this.startOpts = { ...this.startOpts, permissionMode: mode }
      if (this.isTurnBusy() || this.hasActiveBackgroundTasks()) {
        await this.applyRuntimePermissionMode(this.runtime, mode)
        log.info('[AcpBackend] setPermissionMode deferred antigravity restart until idle mode=%s', mode)
        return
      }
      await this.teardownRuntime()
      await this.ensureRuntime()
      log.info('[AcpBackend] setPermissionMode restarted antigravity runtime mode=%s profile=%s', mode, nextProfile)
      return
    }
    await this.applyRuntimePermissionMode(this.runtime, mode)
    if (this.startOpts) this.startOpts = { ...this.startOpts, permissionMode: mode }
    log.info('[AcpBackend] setPermissionMode applied mode=%s agent=%s', mode, this.config.agentId ?? '')
  }

  /**
   * Grok auto/manual session recap. No-op without a live runtime (do not spawn
   * solely for recap — matches keeping TUI agent warm).
   * @returns true only when the `x.ai/recap` RPC was sent successfully.
   */
  async requestSessionRecap(auto: boolean): Promise<boolean> {
    const runtime = this.runtime
    if (!runtime) {
      log.debug('[AcpBackend] requestSessionRecap skipped — no runtime auto=%s', auto)
      return false
    }
    if (!runtime.isSessionRecapAvailable()) {
      log.debug('[AcpBackend] requestSessionRecap skipped — not advertised auto=%s', auto)
      return false
    }
    // Grok eligibility: idle, no pending interaction, established session.
    if (this.activePrompt || this.getPendingInteractions().length > 0) {
      log.debug('[AcpBackend] requestSessionRecap skipped — busy auto=%s', auto)
      return false
    }
    try {
      await runtime.requestRecap(auto)
      return true
    } catch (err) {
      log.warn('[AcpBackend] requestSessionRecap failed auto=%s:', auto, err)
      return false
    }
  }

  async setSandbox(_sandboxInfo: SandboxInfo): Promise<void> {}

  respondToPermission(
    requestId: string,
    allow: boolean,
    alwaysAllow?: boolean,
    _reason?: string,
    _selectedSuggestions?: number[],
    decision?: 'cancel',
    formAnswers?: Record<string, unknown>,
  ): boolean {
    if (decision === 'cancel') {
      if (rejectComputerUseGrant(requestId, 'User cancelled')) return true
    }
    if (resolveComputerUseGrant(requestId, allow, alwaysAllow)) return true
    const elicit = this.pendingElicitations.get(requestId)
    if (elicit) {
      if (allow && decision !== 'cancel') {
        const schemaForm = elicit.event.type === 'permission_request' ? elicit.event.request.schemaForm : undefined
        const accepted = acceptedElicitationContent(schemaForm, formAnswers)
        if (!accepted.ok) {
          log.warn('[AcpBackend] elicitation answer rejected requestId=%s: %s', requestId, accepted.reason)
          return false
        }
        this.pendingElicitations.delete(requestId)
        elicit.resolve({ kind: 'accept', content: accepted.content })
        return true
      }
      this.pendingElicitations.delete(requestId)
      elicit.resolve({ kind: decision === 'cancel' ? 'cancel' : 'decline' })
      return true
    }
    const pending = this.pendingPermissions.get(requestId)
    if (!pending) return false
    this.pendingPermissions.delete(requestId)
    pending.resolve(mapPermissionDecision(pending.options, allow, alwaysAllow, decision))
    return true
  }

  respondToQuestion(
    requestId: string,
    answers: Record<string, string>,
    annotations?: QuestionAnnotations,
  ): void {
    const pending = this.pendingQuestions.get(requestId)
    if (!pending) return
    this.pendingQuestions.delete(requestId)
    pending.resolve({ kind: 'accepted', answers, annotations })
  }

  dismissQuestion(requestId: string): void {
    const pending = this.pendingQuestions.get(requestId)
    if (!pending) return
    this.pendingQuestions.delete(requestId)
    pending.resolve({ kind: 'cancelled' })
  }

  respondToPlanApproval(requestId: string, approved: boolean, feedback?: string): void {
    const pending = this.pendingPlanApprovals.get(requestId)
    if (!pending) {
      log.debug('[AcpBackend] respondToPlanApproval miss requestId=%s', requestId)
      return
    }
    this.pendingPlanApprovals.delete(requestId)
    if (approved) {
      pending.resolve({ kind: 'approved' })
    } else {
      pending.resolve({ kind: 'cancelled', feedback })
    }
  }

  async getContextUsage(): Promise<ContextUsageInfo | null> {
    if (!this.runtime) return null
    try {
      // Occupancy only — `x.ai/session/usage` is a cumulative billed ledger
      // (every model call's prompt+completion). Mixing it into totalTokens made
      // the context ring jump after idle. Live `_meta.totalTokens` is the
      // current window fill (same number Grok CLI `/context` uses).
      return await this.runtime.getContextUsage()
    } catch {
      return null
    }
  }

  async getMcpServerStatus(): Promise<McpServerInfo[]> {
    return [...this.mcpServers]
  }

  async rewindFiles(userMessageId: string, opts?: { dryRun?: boolean; includeConversation?: boolean }): Promise<RewindFilesResult> {
    const unsupported = this.unsupportedRewind()
    if (unsupported) return unsupported
    const index = Number.parseInt(userMessageId, 10)
    if (!Number.isFinite(index) || index < 0) {
      return { canRewind: false, error: 'Grok prompt boundary not found' }
    }
    const mode: GrokRewindMode = opts?.includeConversation ? 'all' : 'files_only'
    return this.rewindAtPromptIndex(index, mode, opts?.dryRun === true)
  }

  async rewindConversation(beforeTurnId: string): Promise<RewindFilesResult> {
    const unsupported = this.unsupportedRewind()
    if (unsupported) return unsupported
    const index = Number.parseInt(beforeTurnId, 10)
    if (!Number.isFinite(index) || index < 0) {
      return { canRewind: false, error: 'Grok prompt boundary not found' }
    }
    return this.rewindAtPromptIndex(index, 'conversation_only', false)
  }

  async handleCommand(cmd: BackendCommand): Promise<void> {
    if (cmd.kind !== 'acp.steer_queued') return
    if (!this.isTurnBusy()) throw new Error('Queued message can only steer an active ACP turn')
    const taken = this.pendingQueued.take(cmd.clientMessageId)
    if (!taken) throw new Error(`Queued ACP message not found: ${cmd.clientMessageId}`)
    try {
      const ok = await this.interjectRequest(taken.request, taken.delivery)
      if (!ok) throw new Error('ACP interject is unavailable')
    } catch (err) {
      this.pendingQueued.restore(taken)
      throw err
    }
  }

  async authenticateMcp(serverName: string): Promise<void> {
    const runtime = this.runtime
    if (!runtime?.authenticateMcp) {
      throw new Error('MCP authentication is not supported by this ACP agent')
    }
    await runtime.authenticateMcp(serverName)
  }

  async reconnectMcp(serverName: string): Promise<void> {
    const runtime = this.runtime
    if (!runtime?.updateMcpServers || !this.startOpts) return
    const servers = buildAcpSessionMcpServers({
      sources: desktopAcpMcpSources,
      cwd: this.effectiveCwd(this.startOpts),
      superoneSessionId: this.startOpts.sessionId,
      agentCapabilities: runtime.getAgentCapabilities(),
      agentId: this.config.agentId,
      includeProjectScope: runtime.allowsProjectMcp(),
    })
    const named = servers.filter((server) => {
      const name = server && typeof server === 'object' && 'name' in server ? server.name : undefined
      return name === serverName
    })
    if (named.length > 0) {
      const rest = servers.filter((server) => !named.includes(server))
      await runtime.updateMcpServers(rest)
    }
    await runtime.updateMcpServers(servers)
  }

  async toggleMcpServer(_serverName: string, _enabled: boolean): Promise<void> {
    // Settings already wrote Claude-shaped `disabled` before this call.
    // Rebuild the live list so Grok drops/reattaches without a process restart.
    await this.pushMcpServers()
  }

  async reloadMcpServers(): Promise<void> {
    await this.pushMcpServers()
  }

  private async pushMcpServers(): Promise<void> {
    const runtime = this.runtime
    if (!runtime?.updateMcpServers || !this.startOpts) return
    const servers = buildAcpSessionMcpServers({
      sources: desktopAcpMcpSources,
      cwd: this.effectiveCwd(this.startOpts),
      superoneSessionId: this.startOpts.sessionId,
      agentCapabilities: runtime.getAgentCapabilities(),
      agentId: this.config.agentId,
      includeProjectScope: runtime.allowsProjectMcp(),
    })
    await runtime.updateMcpServers(servers)
  }

  async reloadPlugins(): Promise<boolean> {
    return false
  }

  dequeueMessage(clientMessageId: string): boolean {
    return this.pendingQueued.dequeue(clientMessageId)
  }

  getPendingInteractions(): AgentEvent[] {
    return [
      ...Array.from(this.pendingPermissions.values()).map((p) => p.event),
      ...Array.from(this.pendingElicitations.values()).map((p) => p.event),
      ...Array.from(this.pendingQuestions.values()).map((p) => p.event),
      ...Array.from(this.pendingPlanApprovals.values()).map((p) => p.event),
    ]
  }

  onEvent(handler: (event: AgentEvent) => void): () => void {
    this.eventListeners.add(handler)
    return () => this.eventListeners.delete(handler)
  }

  onProviderSessionId(handler: (id: string) => void): () => void {
    this.providerSessionIdListeners.add(handler)
    return () => this.providerSessionIdListeners.delete(handler)
  }

  onPermissionModeApplied(handler: (mode: PermissionMode) => void): () => void {
    this.permissionModeAppliedListeners.add(handler)
    return () => this.permissionModeAppliedListeners.delete(handler)
  }

  private emit(event: AgentEvent): void {
    this.noteBackgroundTaskLifecycle(event)
    this.monitorHold.note(event)
    this.publish(this.monitorHold.adjust(event))
    const follow = this.monitorHold.followUp()
    if (follow) this.publish(follow)
  }

  private publish(event: AgentEvent): void {
    for (const cb of this.eventListeners) {
      try {
        cb(event)
      } catch (err) {
        log.warn('[AcpBackend] event listener error:', err)
      }
    }
  }

  /**
   * Bill Grok workflow tokens that the parent `message_usage` will not see.
   * `tokens_used` is `UsageTotals::total_tokens()` (full input + output). The
   * usage page sums every column, so the combined delta is stored as output
   * and the other columns stay 0. Do not add it to context occupancy.
   */
  private noteGrokWorkflowUsage(event: AgentEvent): void {
    if (
      event.type === 'message_complete'
      || event.type === 'message_interrupted'
      || event.type === 'message_error'
    ) {
      this.settleGrokWorkflowUsage()
      return
    }
    if (event.type === 'task_started') {
      if (event.taskType !== 'workflow' || !event.taskId) return
      this.grokWorkflowTaskIds.add(event.taskId)
      if (this.currentMessageId) this.grokWorkflowUnsettled.add(event.taskId)
      return
    }
    if (event.type !== 'task_progress' && event.type !== 'task_notification') return
    const taskId = event.taskId
    if (!taskId || !this.grokWorkflowTaskIds.has(taskId)) return
    const total = event.type === 'task_progress'
      ? event.usage.totalTokens
      : event.usage?.totalTokens
    if (total == null || !Number.isFinite(total) || total < 0) return
    const seen = Math.max(this.grokWorkflowTokensSeen.get(taskId) ?? 0, total)
    this.grokWorkflowTokensSeen.set(taskId, seen)
    if (this.grokWorkflowUnsettled.has(taskId)) return
    this.recordGrokWorkflowDelta(taskId, seen)
  }

  /** Treat tokens already visible during the spawning prompt as billed. */
  private settleGrokWorkflowUsage(): void {
    if (this.grokWorkflowUnsettled.size === 0) return
    for (const taskId of this.grokWorkflowUnsettled) {
      const seen = this.grokWorkflowTokensSeen.get(taskId) ?? 0
      const billed = this.grokWorkflowTokensBilled.get(taskId) ?? 0
      if (seen > billed) this.grokWorkflowTokensBilled.set(taskId, seen)
    }
    this.grokWorkflowUnsettled.clear()
  }

  private recordGrokWorkflowDelta(taskId: string, seen: number): void {
    const billed = this.grokWorkflowTokensBilled.get(taskId) ?? 0
    const delta = seen - billed
    if (!(delta > 0)) return
    this.grokWorkflowTokensBilled.set(taskId, seen)
    const model = this.selectedModelId ?? this.startOpts?.model ?? 'grok'
    try {
      recordGrokFromUsage(
        { inputTokens: 0, outputTokens: delta, cacheReadTokens: 0 },
        model,
        new Date(),
      )
    } catch (err) {
      this.grokWorkflowTokensBilled.set(taskId, billed)
      log.warn('[AcpBackend] Grok workflow usage stats write failed:', err)
    }
  }

  private noteBackgroundTaskLifecycle(event: AgentEvent): void {
    if (event.type === 'task_started') {
      if (event.taskType && ACP_BACKGROUND_IDLE_TASK_TYPES.has(event.taskType)) return
      if (event.taskId) {
        if (event.toolUseId) this.liveBackgroundTaskIds.delete(`tool:${event.toolUseId}`)
        this.liveBackgroundTaskIds.add(event.taskId)
      } else if (event.toolUseId) {
        this.liveBackgroundTaskIds.add(`tool:${event.toolUseId}`)
      }
      return
    }
    if (event.type === 'task_progress') {
      if (event.taskId) this.liveBackgroundTaskIds.add(event.taskId)
      return
    }
    if (event.type === 'task_notification') {
      const status = event.taskStatus
      if (status === 'completed' || status === 'stopped' || status === 'failed') {
        if (event.taskId) this.liveBackgroundTaskIds.delete(event.taskId)
        if (event.toolUseId) this.liveBackgroundTaskIds.delete(`tool:${event.toolUseId}`)
      }
      return
    }
    if (event.type === 'content_delta' && event.delta.type === 'tool_result') {
      for (const id of liveTaskIdsFromToolResultSummary(event.delta.summary)) {
        this.liveBackgroundTaskIds.add(id)
      }
    }
  }
}
