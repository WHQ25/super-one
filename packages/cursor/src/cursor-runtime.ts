import { superoneHostContext } from '@superone/shared/superone-system-prompt'
import type {
  McpServerConfig,
  ModelSelection,
  Run,
  SDKAgent,
  SDKArtifact,
  SDKUserMessage,
  SendOptions,
} from '@cursor/sdk'
import { isCursorSdkError, loadCursorSdk } from './cursor-sdk'
import type {
  AgentEvent,
  AskUserQuestionRequest,
  McpServerInfo,
  PermissionMode,
  PlanApprovalRequest,
} from '@superone/shared/agent-types'
import {
  buildCloudOptions,
  mapPermissionToCursorLocal,
  resolveCursorToolRestrictions,
  type CursorConfig,
} from './cursor-config'
import { resolveCursorLocalSessionPlan } from './cursor-local-options'
import { withCursorNetworkRetries } from './cursor-network-retry'
import { buildCursorCustomTools, CURSOR_ASK_USER_QUESTION_TOOL } from './cursor-custom-tools'
import {
  CursorTurnCallIdBridge,
  CursorTurnUsage,
  extractToolCallParts,
  mapConversationStep,
  mapInteractionUpdate,
  mapSdkMessageLifecycle,
} from './cursor-event-map'
import {
  buildCursorPlanApprovalRequest,
  type CursorPlanDecision,
  type CursorQuestionAnswer,
} from './cursor-interactions'
import { mcpServersToStatus } from './cursor-mcp-map'
import { resolveCursorContextWindow } from './cursor-model-selection'
import {
  isCursorSandboxUnsupportedError,
  withCursorPlatformLookup,
} from './cursor-platform-binaries'
import {
  createCursorSdkTracer,
  cursorSdkType,
  cursorUserSendTracePayload,
  type CursorSdkTraceFn,
} from './cursor-sdk-trace'
import { getCursorAgentStore } from './cursor-store'

/** Minimal logger interface (desktop injects electron-log). */
export interface CursorRuntimeLog {
  info?: (...args: unknown[]) => void
  warn?: (...args: unknown[]) => void
  error?: (...args: unknown[]) => void
  debug?: (...args: unknown[]) => void
}

const noopLog: Required<CursorRuntimeLog> = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
}

export class CursorIntegrationError extends Error {
  readonly provider?: string
  readonly helpUrl?: string
  constructor(message: string, opts?: { provider?: string; helpUrl?: string }) {
    super(message)
    this.name = 'CursorIntegrationError'
    this.provider = opts?.provider
    this.helpUrl = opts?.helpUrl
  }
}

function formatCursorError(error: unknown): Error {
  if (isCursorSdkError(error, 'IntegrationNotConnectedError')) {
    return new CursorIntegrationError(
      `${error.message} Connect ${error.provider} at ${error.helpUrl} then retry.`,
      { provider: error.provider, helpUrl: error.helpUrl },
    )
  }
  if (error instanceof Error) return error
  return new Error(String(error))
}

/** `Run.steer` outcomes a caller acts on; see `CursorRuntime.steer`. */
export type CursorSteerOutcome = 'complete_delivered' | 'revert_to_followup'

/**
 * Host-driven interactions the runtime can raise (see `cursor-interactions.ts`).
 *
 * `@cursor/sdk` has no public approval/question hook: the local executor
 * decides approvals itself (custom tools auto-approved; native actions outside
 * the sandbox / auto-review policy rejected non-interactively), rejects the
 * built-in `askQuestion` query, and cloud runs only expose a REST stream.
 * Questions therefore ride the SDK's
 * `customTools` callback surface (local agents only) and plan approvals are
 * raised when a `createPlan` tool call completes in plan mode.
 */
export interface CursorRuntimeInteractions {
  askQuestion(request: AskUserQuestionRequest): Promise<CursorQuestionAnswer>
  requestPlanApproval(request: PlanApprovalRequest): Promise<CursorPlanDecision>
  /** Questions are turn-scoped: unanswered ones are dropped once the run ends. */
  cancelQuestions(reason: string): void
}

/** Prompt hint so the model reaches for the working question bridge. */
const CURSOR_QUESTION_TOOL_HINT =
  `To ask the user a question, call the \`${CURSOR_ASK_USER_QUESTION_TOOL}\` tool from the custom-user-tools server and wait for its result. The built-in askQuestion tool is not available in this host.`

export interface CursorRuntimeOptions {
  sessionId: string
  cwd: string
  /** Host user-data root for local agent SQLite store. */
  userDataRoot: string
  providerSessionId?: string
  systemPromptAppend?: string
  permissionMode: PermissionMode
  /** Optional host interaction bridge; omitted by prewarm / headless callers. */
  interactions?: CursorRuntimeInteractions
  /**
   * Session sandbox toggle (local only). Wins over `config.sandboxEnabled`.
   * Cloud agents ignore this — they already run in an isolated VM.
   */
  sandboxEnabled?: boolean
  /**
   * Extra workspace roots for a local agent (`local.dirs`). The primary `cwd`
   * stays the default shell and the store scope. Ignored for cloud agents.
   * Applied on create and resume; a live agent picks them up by rebuilding.
   */
  additionalDirectories?: string[]
  model?: string
  /** Full SDK model selection (id + params). Wins over bare `model`. */
  modelSelection?: ModelSelection
  /** Human-readable agent title for Agent.list / Agent.get. */
  agentName?: string
  config: unknown
  onEvent: (event: AgentEvent) => void
  onProviderSessionId?: (id: string) => void
  /** Override API key resolution (desktop decrypts secret-store). */
  resolveApiKey?: (config: unknown) => string | undefined
  /** Build MCP servers for this session (desktop wires SuperOne MCP). */
  buildMcpServers?: (cwd: string, sessionId: string) => Record<string, McpServerConfig>
  log?: CursorRuntimeLog
  /**
   * Event-trace sink. Desktop injects `trace` from event-trace.ts.
   * Raw SDK objects use source `agent.sdk` (same as Claude).
   */
  onSdkTrace?: CursorSdkTraceFn
}

export interface CursorSendOptions {
  images?: Array<{ data: string; mimeType: string }>
  force?: boolean
  /** Client-generated idempotency key for this send (maps to SendOptions.idempotencyKey). */
  idempotencyKey?: string
  /** Per-send MCP override (else uses last synced servers). */
  mcpServers?: Record<string, McpServerConfig>
  /**
   * Context occupancy after the previous turn (the host's last `contextTokens`).
   * Anchors this turn's occupancy solve; omit or 0 when unknown.
   */
  previousContextTokens?: number
}

export interface CursorSendResult {
  runId?: string
  git?: { branches: Array<{ repoUrl: string; branch?: string; prUrl?: string }> }
  model?: ModelSelection
  durationMs?: number
  result?: string
}

export interface CursorRuntime {
  readonly agentId: string
  readonly isCloud: boolean
  readonly lastRunId: string | null
  send(messageId: string, text: string, options?: CursorSendOptions): Promise<CursorSendResult>
  /**
   * Local manual compaction. Cloud agents compact on their own and this throws
   * before calling the SDK. Cancel or error leaves the conversation unchanged.
   */
  summarize(preTokens?: number): Promise<void>
  /**
   * Inject text into the active local run. `revert_to_followup` means the
   * caller still owns the text and should send it as the next ordinary message.
   */
  steer(text: string): Promise<CursorSteerOutcome>
  cancel(): Promise<void>
  close(): Promise<void>
  /** Update model id and/or params for the next send. */
  setModel(model: string | ModelSelection): void
  setPermissionMode(mode: PermissionMode): void
  reload(): Promise<void>
  getMcpServerStatus(): Promise<McpServerInfo[]>
  listArtifacts(): Promise<SDKArtifact[]>
  downloadArtifact(path: string): Promise<Buffer>
  /** Expire wedged local run then resend is handled via force on send. */
}

export type CursorRuntimeFactory = (opts: CursorRuntimeOptions) => Promise<CursorRuntime>

let runtimeFactory: CursorRuntimeFactory = createCursorRuntime

/** Override the Cursor runtime factory (tests / host adapters). */
export function setCursorRuntimeFactory(factory: CursorRuntimeFactory | null): void {
  runtimeFactory = factory ?? createCursorRuntime
}

/** Return the active Cursor runtime factory. */
export function getCursorRuntimeFactory(): CursorRuntimeFactory {
  return runtimeFactory
}

/** Ring denominator for this send: selected `context` param, else Cursor's model default. */
function resolveContextWindow(modelSelection: ModelSelection | undefined): number {
  const contextParam = modelSelection?.params?.find((p) => p.id === 'context')
  return resolveCursorContextWindow(contextParam?.value, null, modelSelection?.id)
}

/**
 * Create a Cursor SDK agent runtime (local or cloud) without Electron deps.
 */
export async function createCursorRuntime(opts: CursorRuntimeOptions): Promise<CursorRuntime> {
  const log = {
    info: opts.log?.info ?? noopLog.info,
    warn: opts.log?.warn ?? noopLog.warn,
    error: opts.log?.error ?? noopLog.error,
    debug: opts.log?.debug ?? noopLog.debug,
  }
  const tracer = createCursorSdkTracer(opts.onSdkTrace)
  const plan = resolveCursorLocalSessionPlan(opts)
  const apiKey = plan.apiKey
  if (!apiKey) {
    throw new Error(
      'Cursor User API Key missing. Create one at https://cursor.com/dashboard/api, set it on the Cursor provider, or export CURSOR_API_KEY.',
    )
  }

  const { Agent, Cursor } = await loadCursorSdk()

  // Process-wide network default only (not store). Safe to set once per process.
  if (plan.config.useHttp1ForAgent != null) {
    try {
      Cursor.configure({ local: { useHttp1ForAgent: plan.config.useHttp1ForAgent } })
    } catch (error) {
      log.debug('[CursorRuntime] Cursor.configure useHttp1ForAgent failed:', error)
    }
  }

  const isCloud = plan.isCloud

  const modelId = opts.modelSelection?.id || opts.model || plan.config.model
  if (!isCloud && !modelId) {
    throw new Error('Cursor model is required for local agents. Connect Cursor to load models, then select one.')
  }

  const perm = plan.perm
  const model: ModelSelection | undefined = opts.modelSelection
    ?? (modelId ? { id: modelId } : undefined)
  const settingSources = plan.settingSources
  let sandboxEnabled = plan.sandboxEnabled
  if (plan.sandboxRequested && !sandboxEnabled) {
    log.warn(
      '[CursorRuntime] sandbox requested but Cursor local sandbox is unavailable; running unsandboxed',
    )
  }
  const mcpServers = plan.mcpServers
  const config = plan.config
  const buildMcpServers = opts.buildMcpServers ?? (() => ({}))
  const interactions = opts.interactions
  const customTools = isCloud || !interactions
    ? undefined
    : buildCursorCustomTools({
        askUser: (request) => interactions.askQuestion(request),
      })
  // customTools are local-only, so the hint must not promise cloud agents a tool they lack.
  const hostContextExtra = !isCloud && interactions
    ? [opts.systemPromptAppend?.trim(), CURSOR_QUESTION_TOOL_HINT].filter(Boolean).join('\n\n')
    : opts.systemPromptAppend
  const agentName = opts.agentName?.trim() || undefined
  // tools / disallowedTools are local-only in SDK 1.0.27 (cloud throws ConfigurationError).
  // Cloud rejects tools/disallowedTools — resolve empty for cloud.
  const toolRestrictions = isCloud ? {} : resolveCursorToolRestrictions(config)
  const toolsOpt = toolRestrictions.tools
    ? { tools: toolRestrictions.tools as import('@cursor/sdk').ToolName[] }
    : {}
  const disallowedOpt = toolRestrictions.disallowedTools
    ? { disallowedTools: toolRestrictions.disallowedTools as import('@cursor/sdk').ToolName[] }
    : {}

  const createStarted = Date.now()
  log.info('[CursorRuntime] opening agent', {
    sessionId: opts.sessionId,
    sandboxEnabled,
    mcpCount: Object.keys(mcpServers).length,
    settingSources,
  })
  tracer.runtime('create_session', {
    sessionId: opts.sessionId,
    cwd: opts.cwd,
    sandboxEnabled,
    mcpCount: Object.keys(mcpServers).length,
    settingSources,
    resume: opts.providerSessionId ?? null,
    model: modelId ?? null,
    isCloud,
  }, opts.sessionId)

  const localAgentOptions = (sandbox: boolean) => ({
    cwd: opts.cwd,
    store: getCursorAgentStore(opts.userDataRoot, opts.cwd),
    settingSources,
    sandboxOptions: { enabled: sandbox },
    // Session permission UI owns autoReview; static config must not override.
    autoReview: perm.autoReview,
    enableAgentRetries: plan.enableAgentRetries,
    ...(plan.additionalDirs.length ? { dirs: plan.additionalDirs } : {}),
    ...(customTools ? { customTools } : {}),
  })

  const openAgent = (sandbox: boolean): Promise<SDKAgent> => withCursorPlatformLookup(async () => {
    if (opts.providerSessionId) {
      return Agent.resume(opts.providerSessionId, {
        apiKey,
        ...(model ? { model } : {}),
        ...(agentName ? { name: agentName } : {}),
        mode: perm.mode,
        mcpServers,
        ...toolsOpt,
        ...disallowedOpt,
        ...(isCloud
          ? { cloud: buildCloudOptions(config) }
          : { local: localAgentOptions(sandbox) }),
      })
    }
    if (isCloud) {
      return Agent.create({
        apiKey,
        ...(model ? { model } : {}),
        ...(agentName ? { name: agentName } : {}),
        mode: perm.mode,
        mcpServers,
        cloud: buildCloudOptions(config),
      })
    }
    return Agent.create({
      apiKey,
      model: model!,
      ...(agentName ? { name: agentName } : {}),
      mode: perm.mode,
      mcpServers,
      ...toolsOpt,
      ...disallowedOpt,
      local: localAgentOptions(sandbox),
    })
  })

  const openAgentRetrying = (sandbox: boolean): Promise<SDKAgent> =>
    withCursorNetworkRetries(() => openAgent(sandbox), {
      onRetry: ({ attempt, retries, delayMs, error }) => {
        const message = error instanceof Error ? error.message : String(error)
        log.warn('[CursorRuntime] retryable network error on Agent.create', {
          attempt,
          retries,
          delayMs,
          message,
        })
        tracer.runtime('create_retry', {
          attempt,
          retries,
          delayMs,
          message,
          name: error instanceof Error ? error.name : 'Error',
        }, opts.sessionId)
      },
    })

  let agent: SDKAgent
  try {
    agent = await openAgentRetrying(sandboxEnabled)
  } catch (error) {
    if (!isCloud && sandboxEnabled && isCursorSandboxUnsupportedError(error)) {
      log.warn(
        '[CursorRuntime] Cursor SDK rejected local sandbox; retrying with sandbox disabled',
      )
      tracer.runtime('sandbox_fallback', {
        sessionId: opts.sessionId,
        message: error instanceof Error ? error.message : String(error),
      }, opts.sessionId)
      sandboxEnabled = false
      try {
        agent = await openAgentRetrying(false)
      } catch (retryError) {
        throw formatCursorError(retryError)
      }
    } else {
      throw formatCursorError(error)
    }
  }

  log.info('[CursorRuntime] agent ready', {
    agentId: agent.agentId,
    ms: Date.now() - createStarted,
    sandboxEnabled,
  })
  tracer.runtime('agent_ready', {
    agentId: agent.agentId,
    ms: Date.now() - createStarted,
    sandboxEnabled,
  }, opts.sessionId)
  opts.onProviderSessionId?.(agent.agentId)
  opts.onEvent({ type: 'provider_session_id', providerSessionId: agent.agentId })

  let currentRun: Run | null = null
  /** Cancel flag of the send in flight; flipped by `cancel()` / `close()`. */
  let activeCancelToken: { cancelled: boolean } | null = null
  let lastRunId: string | null = null
  let modelSelection = model
  let permissionMode = opts.permissionMode
  let hostContextSent = false
  let disposed = false
  let lastMcpServers = mcpServers

  return {
    get agentId() {
      return agent.agentId
    },
    get isCloud() {
      return isCloud || agent.agentId.startsWith('bc-')
    },
    get lastRunId() {
      return lastRunId
    },

    setModel(next: string | ModelSelection) {
      modelSelection = typeof next === 'string' ? { id: next } : next
    },

    setPermissionMode(mode: PermissionMode) {
      permissionMode = mode
    },

    async reload() {
      if (disposed) return
      if (!isCloud) {
        lastMcpServers = buildMcpServers(opts.cwd, opts.sessionId)
      }
      await agent.reload()
    },

    async getMcpServerStatus() {
      return mcpServersToStatus(lastMcpServers).map((s) => ({
        name: s.name,
        status: s.status as McpServerInfo['status'],
      }))
    },

    async listArtifacts() {
      return agent.listArtifacts()
    },

    async downloadArtifact(path: string) {
      return agent.downloadArtifact(path)
    },

    async summarize(preTokens = 0) {
      if (disposed) throw new Error('Cursor runtime disposed')
      if (isCloud) throw new Error('Cursor cloud agents compact on their own')
      if (currentRun) throw new Error('Cursor agent is busy')
      const messageId = `cursor_compact_${Date.now()}`
      opts.onEvent({ type: 'status_indicator', indicator: 'compacting' })
      let run: Run
      try {
        run = await agent.summarize()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        opts.onEvent({
          type: 'status_indicator',
          indicator: null,
          compactResult: 'failed',
          compactError: message,
        })
        throw formatCursorError(error)
      }
      currentRun = run
      let settled = false
      const note = (event: AgentEvent) => {
        if (event.type === 'compact_boundary' || (event.type === 'status_indicator' && event.compactResult)) {
          settled = true
        }
        opts.onEvent(event)
      }
      try {
        if (run.supports('stream')) {
          for await (const message of run.stream()) {
            for (const event of mapSdkMessageLifecycle(messageId, message, {
              includeContent: false,
              compactTrigger: 'manual',
              preTokens,
            })) {
              note(event)
            }
          }
        }
        const result = await run.wait()
        if (result.status === 'error' || result.status === 'cancelled') {
          if (!settled) {
            note({
              type: 'status_indicator',
              indicator: null,
              compactResult: 'failed',
              compactError: result.error?.message ?? (
                result.status === 'cancelled' ? 'Cursor summarize was cancelled' : 'Cursor summarize failed'
              ),
            })
          }
          throw new Error(result.error?.message ?? (
            result.status === 'cancelled' ? 'Cursor summarize was cancelled' : 'Cursor summarize failed'
          ))
        }
        if (!settled) {
          note({ type: 'compact_boundary', trigger: 'manual', preTokens, messageId })
          note({ type: 'status_indicator', indicator: null, compactResult: 'success' })
        }
      } finally {
        currentRun = null
      }
    },

    async steer(text) {
      const run = currentRun
      // A cloud steer can answer `{ outcome: 'queued', run }`: the server starts
      // a follow-up run this runtime never streams, so its reply would be lost.
      // Keep the text with the caller; it goes out as the next ordinary send.
      if (isCloud || !run?.steer) return 'revert_to_followup'
      const outcome = await run.steer(text)
      // Only cloud runs return `queued`; it transfers ownership, never resend.
      return typeof outcome === 'string' ? outcome : 'complete_delivered'
    },

    async send(messageId, text, sendOpts) {
      if (disposed) throw new Error('Cursor runtime disposed')
      const permLocal = mapPermissionToCursorLocal(permissionMode)
      // `AgentOptions.systemPrompt` replaces Cursor's built-in harness prompt,
      // is account-gated, and is not stored on the agent. Keep SuperOne host
      // context on the first regular user message of each runtime, including
      // cold resumes.
      const includeHostContext = !hostContextSent && !text.trimStart().startsWith('/')
      const prompt = includeHostContext ? `${superoneHostContext(hostContextExtra)}\n\n${text}` : text
      const userMessage: string | SDKUserMessage = sendOpts?.images?.length
        ? {
            text: prompt,
            images: sendOpts.images.map((img) => ({
              data: img.data,
              mimeType: img.mimeType,
            })),
          }
        : prompt

      const servers = sendOpts?.mcpServers ?? lastMcpServers
      lastMcpServers = servers
      const contextWindow = resolveContextWindow(modelSelection)
      // Bridge real callIds from onDelta → onStep (SDK ConversationStep.toolCall has no callId).
      const callIdBridge = new CursorTurnCallIdBridge()
      // The prompt (host context included) is the first thing this turn adds to the
      // window; the previous occupancy lets the solve calibrate itself (see class docs).
      const turnUsage = new CursorTurnUsage(prompt, sendOpts?.previousContextTokens ?? 0)
      // The SDK auto-resolves `createPlan` (no planUri, no decision channel), so the
      // plan is captured here and raised as `plan_approval` once the run settles.
      // Holder object: a plain `let` assigned inside onDelta stays narrowed to
      // `null` for the code after the await.
      const completedPlan: { current: { callId: string; args: unknown } | null } = { current: null }
      // Explicit cancel/close during this send must never let a late `run.wait()`
      // result raise a plan — the SDK may still report `finished` for a run that
      // was cancelled after its last tool call settled.
      const cancelToken = { cancelled: false }
      activeCancelToken = cancelToken

      const sendStarted = Date.now()
      log.info('[CursorRuntime] send start', { messageId })
      tracer.sdk('user_send', cursorUserSendTracePayload(userMessage), messageId)
      tracer.runtime('send_start', {
        messageId,
        model: modelSelection?.id ?? null,
        force: Boolean(sendOpts?.force),
      }, messageId)
      const sendOptions: SendOptions = {
        ...(modelSelection ? { model: modelSelection } : {}),
        mode: permLocal.mode,
        mcpServers: Object.keys(servers).length ? servers : undefined,
        ...(sendOpts?.idempotencyKey ? { idempotencyKey: sendOpts.idempotencyKey } : {}),
        onDelta: ({ update }) => {
          tracer.sdk(cursorSdkType(update, 'delta'), update, messageId)
          callIdBridge.observeDelta(update)
          for (const event of mapInteractionUpdate(messageId, update, { contextWindow, turnUsage })) {
            opts.onEvent(event)
          }
          if (interactions && permLocal.mode === 'plan' && update.type === 'tool-call-completed') {
            const parts = extractToolCallParts(update)
            if (parts.toolType === 'createPlan' && parts.callId && !parts.isError) {
              completedPlan.current = { callId: parts.callId, args: parts.args }
            }
          }
        },
        onStep: ({ step }) => {
          tracer.sdk(cursorSdkType(step, 'step'), step, messageId)
          for (const event of mapConversationStep(messageId, step, {
            resolveCallId: () => callIdBridge.claimNextCallId(),
          })) {
            opts.onEvent(event)
          }
        },
        ...(!isCloud
          ? {
              local: {
                ...(sendOpts?.force ? { force: true } : {}),
              },
            }
          : {
              cloud: config.cloudEnvVars ? { envVars: config.cloudEnvVars } : undefined,
            }),
      }

      let run: Run
      try {
        run = await agent.send(userMessage, sendOptions)
      } catch (error) {
        if (isCursorSdkError(error, 'AgentBusyError') && !sendOpts?.force && !isCloud) {
          log.warn('[CursorRuntime] AgentBusyError — retrying with local.force')
          tracer.runtime('agent_busy_retry', {
            message: error instanceof Error ? error.message : String(error),
          }, messageId)
          try {
            run = await agent.send(userMessage, {
              ...sendOptions,
              local: { force: true },
            })
          } catch (retryError) {
            tracer.runtime('send_error', {
              message: retryError instanceof Error ? retryError.message : String(retryError),
              name: retryError instanceof Error ? retryError.name : 'Error',
              afterForce: true,
            }, messageId)
            throw formatCursorError(retryError)
          }
        } else {
          tracer.runtime('send_error', {
            message: error instanceof Error ? error.message : String(error),
            name: error instanceof Error ? error.name : 'Error',
            ms: Date.now() - sendStarted,
          }, messageId)
          throw formatCursorError(error)
        }
      }
      if (includeHostContext) hostContextSent = true
      currentRun = run
      lastRunId = run.id
      log.info('[CursorRuntime] run started', {
        runId: run.id,
        agentId: run.agentId,
        ms: Date.now() - sendStarted,
      })
      tracer.runtime('run_started', {
        runId: run.id,
        agentId: run.agentId,
        ms: Date.now() - sendStarted,
      }, messageId)

      void (async () => {
        try {
          if (!run.supports('stream')) {
            log.debug('[CursorRuntime] stream unsupported:', run.unsupportedReason('stream'))
            tracer.runtime('stream_unsupported', {
              reason: run.unsupportedReason('stream') ?? null,
            }, messageId)
            return
          }
          for await (const message of run.stream()) {
            tracer.sdk(cursorSdkType(message, 'stream'), message, messageId)
            for (const event of mapSdkMessageLifecycle(messageId, message, {
              includeContent: false,
              compactTrigger: 'auto',
              preTokens: sendOpts?.previousContextTokens ?? 0,
            })) {
              opts.onEvent(event)
            }
          }
        } catch (error) {
          log.debug('[CursorRuntime] stream consumer ended:', error)
          tracer.runtime('stream_error', {
            message: error instanceof Error ? error.message : String(error),
            name: error instanceof Error ? error.name : 'Error',
          }, messageId)
        }
      })()

      let result: Awaited<ReturnType<Run['wait']>>
      try {
        result = await run.wait()
      } catch (error) {
        tracer.runtime('wait_error', {
          message: error instanceof Error ? error.message : String(error),
          name: error instanceof Error ? error.name : 'Error',
        }, messageId)
        throw formatCursorError(error)
      } finally {
        // A question the run stopped waiting for (cancel, custom-tool timeout,
        // transport error) must not survive as a stale pending indicator.
        interactions?.cancelQuestions('turn ended')
      }
      tracer.sdk('result', result, messageId)
      currentRun = null
      lastRunId = result.id || lastRunId

      const plan = completedPlan.current
      // Only a run that finished on its own terms is a plan turn the user can act on;
      // `cancelled` / `error` results (RunResultStatus) and interrupted sends are not.
      if (plan && interactions && result.status === 'finished' && !cancelToken.cancelled && !disposed) {
        const request = buildCursorPlanApprovalRequest(plan.callId, plan.args)
        if (request) {
          tracer.runtime('plan_approval_raised', { requestId: request.requestId }, messageId)
          // Decision handling belongs to the owner of the registry (backend).
          void interactions.requestPlanApproval(request)
        }
      }

      if (result.usage) {
        turnUsage.applyRunTotals(result.usage)
        if (turnUsage.lastEstimate) {
          log.debug('[CursorRuntime] context estimate', {
            messageId,
            inputTokens: result.usage.inputTokens,
            previous: sendOpts?.previousContextTokens ?? 0,
            ...turnUsage.lastEstimate,
          })
        }
        opts.onEvent({
          type: 'message_usage',
          messageId,
          inputTokens: turnUsage.input,
          outputTokens: turnUsage.output,
          cacheReadTokens: result.usage.cacheReadTokens,
          model: result.model?.id ?? modelSelection?.id,
          ...(turnUsage.context > 0 ? { contextTokens: turnUsage.context } : {}),
          ...(contextWindow && contextWindow > 0 ? { contextWindow } : {}),
        })
      }

      if (result.git?.branches?.length) {
        for (const branch of result.git.branches) {
          if (!branch.prUrl) continue
          const label = branch.branch
            ? `Pull request · ${branch.branch}`
            : 'Pull request'
          opts.onEvent({
            type: 'content_delta',
            messageId,
            delta: {
              type: 'text',
              text: `\n\n[${label}](${branch.prUrl})\n`,
            },
          })
        }
      }

      if (result.status === 'error') {
        throw new Error(result.error?.message ?? 'Cursor run failed')
      }
      return {
        runId: result.id,
        git: result.git,
        model: result.model,
        durationMs: result.durationMs,
        result: result.result,
      }
    },

    async cancel() {
      if (activeCancelToken) activeCancelToken.cancelled = true
      try {
        await currentRun?.cancel()
      } catch (error) {
        log.debug('[CursorRuntime] cancel failed:', error)
      }
    },

    async close() {
      disposed = true
      if (activeCancelToken) activeCancelToken.cancelled = true
      try {
        await currentRun?.cancel()
      } catch {
        // ignore
      }
      currentRun = null
      try {
        // Prefer asyncDispose when available so analytics flush.
        const disposable = agent as SDKAgent & { [Symbol.asyncDispose]?: () => Promise<void> }
        if (typeof disposable[Symbol.asyncDispose] === 'function') {
          await disposable[Symbol.asyncDispose]()
        } else {
          agent.close()
        }
      } catch (error) {
        log.debug('[CursorRuntime] agent.close failed:', error)
      }
    },
  }
}

export type { CursorConfig }
