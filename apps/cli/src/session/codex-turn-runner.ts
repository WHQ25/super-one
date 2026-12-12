import { codexNativeApprovalRequest } from '@superone/codex/native-approval'
import { isCodexDescendantThread } from '@superone/codex/thread-ancestry'
import { createCodexMcpAppsProvider, prewarmCodexMcpAppView } from '@superone/codex/mcp-apps'
import { MOD_UI_UNAVAILABLE } from '@superone/shared/mod-ui'
import { McpAppsError } from '@superone/shared/mcp-apps'
import { mcpServerConfigFingerprint } from '@superone/runtime/mcp-apps/identity'
import { isCodexAccountProvider } from '@superone/shared/codex-accounts'
import { nodeCodexAccountStore } from './codex-accounts'
/**
 * Production TurnRunner for node-hosted Codex (Stage 4) and multi-dispatch
 * with Claude (Stage 5-E Agent SDK via @superone/claude).
 *
 * Binary resolution (Codex):
 * 1. explicit binaryPath
 * 2. SUPERONE_CODEX_BINARY
 * 3. harness catalog command when codex is enabled and (ready | needs_auth with path)
 *
 * Session create accepts either catalog-ready codex or a lab override when
 * SUPERONE_CODEX_BINARY points at an existing executable (see handlers).
 *
 * Codex turn protocol: @superone/codex. Claude: claude-turn-runner / core-claude.
 *
 * Long-lived app-server connections are kept per SuperOne session so mid-turn
 * steer reuses the same process/thread (desktop parity).
 */

import { existsSync } from 'node:fs'
import {
  ensureCodexThread,
  openCodexAppServer,
  readCodexMcpToolsError,
  runCodexAppServerTurn,
  steerCodexAppServerTurn,
  type CodexAppServerHandle,
  type CodexSpawnFn,
  type CodexTurnKind,
} from '@superone/codex'
import { catchUpCodexPromptSuggestion, readCodexCollaborationModeName, sampleCodexPromptSuggestion } from '@superone/codex/prompt-sample'
import {
  createNodeClaudeTurnRunner,
  type NodeClaudeRunnerOptions,
} from './claude-turn-runner'
import { createSimulatedCodexRunner, type TurnRunner } from '@superone/runtime/session'
import { createMultiHarnessRouter, createAcpOpenCodeProductionRouter, createCursorTurnRunner, resolveProductionAcpLaunch } from './harness-runners'
import { resolveCliReleaseVersion } from '../cli-release-version'
import { codexBoundaryTurnId, dispatchNodeRewind, REWIND_METHODS, revertCodexThread } from './node-rewind'
import { rewindLoadedGrokSession } from '@superone/acp/grok-rewind'
import type { HarnessCatalogReader } from '@superone/runtime/harness'
import type { ProviderStore } from '../provider/provider-store'
import { buildHarnessEnvWithProxy, resolveHarnessService } from '../provider/resolve-service'
import { buildCodexAttachmentInput } from '@superone/runtime/session/attachment-turn'
import { ensureMcpMerge, type McpMergeMode } from '@superone/runtime/fs'
import { prependBotCliPath } from '@superone/runtime/fs/bot-tools'
import type { AgentEvent, McpServerInfo } from '@superone/shared/agent-types'
import { forceQuitThreadWriter, isCodexAppServerConnectionError, onThreadWriterWait } from '@superone/codex/app-server-transport'
import { openTurnAndStream, type SplitCodexAssistant } from './codex-live-turn'
import { codexElicitationRequest } from '@superone/codex/elicitation'
import { createCodexPromptPrediction, type CodexPromptPrediction } from '@superone/codex/prompt-prediction'
import { randomUUID } from 'node:crypto'
import { withCodexMcpAppElicitation, dispatchCodexMcpAppElicitation, cancelCodexMcpAppInvocations } from '@superone/codex/mcp-app-elicitation'

export interface NodeCodexRunnerOptions {
  environmentId?: string
  nodeHome?: string
  binaryPath?: string | null
  resolveProjectPath: (projectId: string) => string | null
  harnesses?: HarnessCatalogReader
  env?: NodeJS.ProcessEnv
  spawnFn?: CodexSpawnFn
  allowSimulatedFallback?: boolean
  /** Node provider store — injects API keys for this turn. */
  providers?: ProviderStore
  /**
   * Codex `config.mcp_servers.superone` for Host Action HTTP MCP.
   * When set, attached on every thread/start and thread/resume.
   */
  getCodexHostActionMcp?: (
    sessionId: string,
  ) => {
    url: string
    http_headers: Record<string, string>
    startup_timeout_sec: number
  } | null
  /**
   * MCP merge mode. Default: merge enabled user/project MCP from disk into
   * thread `config.mcp_servers` alongside host-action superone.
   * Set `host-action-only` or env `SUPERONE_MCP_MERGE=0` for host-action only.
   */
  mcpMergeMode?: McpMergeMode
  homeDir?: string
  codexHome?: string
  resolveBotTools?: NodeClaudeRunnerOptions['resolveBotTools']
}

/** Production multi-dispatch options (Codex Stage 4 + Claude Stage 5-E + ACP/OpenCode). */
export interface NodeProductionRunnerOptions extends NodeCodexRunnerOptions {
  claudeBinaryPath?: string | null
  /** Injectable Claude Agent SDK query for tests. */
  claudeQueryFn?: NodeClaudeRunnerOptions['queryFn']
  experimentalClaudeOpenAiChatEnabled?: NodeClaudeRunnerOptions['experimentalClaudeOpenAiChatEnabled']
  askUserQuestionPreviewFormat?: NodeClaudeRunnerOptions['askUserQuestionPreviewFormat']
  acpBinaryPath?: string | null
  openCodeBinaryPath?: string | null
  /** Host Action MCP for Claude (in-process SDK). */
  createHostActionClaudeMcp?: NodeClaudeRunnerOptions['createHostActionClaudeMcp']
  /** Host Action HTTP MCP for ACP session/new. */
  getAcpHostActionMcp?: (sessionId: string) => { url: string; headers: Record<string, string> } | null
  /** Host Action HTTP MCP for OpenCode mcp.add. */
  getOpenCodeHostActionMcp?: (
    sessionId: string,
  ) => { url: string; headers: Record<string, string> } | null
  getSessionHarness?: (sessionId: string) => string | undefined
}

/** Map SuperOne effort levels onto Codex app-server reasoning effort. */
export function mapCodexReasoningEffort(
  effort: string | null | undefined,
): 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | undefined {
  if (!effort) return undefined
  const e = effort.trim().toLowerCase()
  if (e === 'minimal' || e === 'low' || e === 'medium' || e === 'high' || e === 'xhigh' || e === 'max' || e === 'ultra') {
    return e
  }
  return undefined
}

export function resolveCodexBinaryPath(opts: {
  binaryPath?: string | null
  harnesses?: HarnessCatalogReader
}): string | null {
  if (opts.binaryPath && existsSync(opts.binaryPath)) return opts.binaryPath
  const fromEnv = process.env.SUPERONE_CODEX_BINARY?.trim()
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const status = opts.harnesses?.get('codex')
  if (
    status?.enabled &&
    (status.state === 'ready' || status.state === 'needs_auth') &&
    status.command &&
    existsSync(status.command)
  ) {
    return status.command
  }
  return null
}

/**
 * Whether session.create may target codex when catalog is not yet ready
 * but SUPERONE_CODEX_BINARY points at a real executable (lab override).
 */
export function isCodexBinaryOverrideRunnable(): boolean {
  const fromEnv = process.env.SUPERONE_CODEX_BINARY?.trim()
  return Boolean(fromEnv && existsSync(fromEnv))
}

/**
 * Fingerprint provider-related env so long-lived app-server processes reopen
 * when proxy loopback URL / API key material changes (credential switch or
 * openai-chat ↔ native protocol flip).
 */
function providerEnvKeyOf(env: NodeJS.ProcessEnv): string {
  return [
    env.CODEX_HOME ?? '',
    env.SUPERONE_CODEX_ACCOUNT_REVISION ?? '',
    env.OPENAI_BASE_URL ?? '',
    env.CODEX_BASE_URL ?? '',
    env.OPENAI_API_KEY ?? '',
    env.CODEX_API_KEY ?? '',
  ].join('\0')
}

interface LiveCodexConnection {
  client: CodexAppServerHandle
  threadId: string | null
  /** The provider turn and its current transcript stream share a lifetime. */
  activeTurn: { id: string; splitAssistant: SplitCodexAssistant; steering: boolean } | null
  cwd: string
  /** See {@link providerEnvKeyOf}. */
  providerEnvKey: string
  /** Serializes full turns (run/review/compact) on the same connection. */
  chain: Promise<unknown>
  busyCount: number
  lastActivityAt: number
  onElicitation?: Parameters<TurnRunner>[0]['onElicitation']
  onPermissionResponse?: Parameters<TurnRunner>[0]['onPermissionResponse']
  approvalRootThreadId?: string | null
  nativeApprovalEnabled: boolean
  nativeApprovalAbort: AbortController
  promptPrediction: CodexPromptPrediction
  /** True after a turn whose collaboration mode is plan. An omitted mode keeps the previous value. */
  planMode: boolean
  /** True when the resolved provider sets a custom Codex base URL. */
  customModelProvider: boolean
  onPromptSuggestion?: (suggestion: string) => void
  /** True while a voice call must drain every app-server notification. */
  voiceActive: boolean
  voiceListeners: Set<(notification: { method: string; params: Record<string, unknown> }) => void>
}

/** Realtime notifications, and every notification during a voice call, must not enter the turn queue. */
export function codexVoiceConsumesNotification(
  live: { voiceActive: boolean } | null | undefined,
  method: string,
): boolean {
  return Boolean(live && (live.voiceActive || method.startsWith('thread/realtime/')))
}

function rememberCodexPlanMode(live: { planMode: boolean }, result: Record<string, unknown>): void {
  const thread = result.thread
  const nested = thread && typeof thread === 'object' && !Array.isArray(thread)
    ? (thread as Record<string, unknown>).collaborationMode
    : undefined
  const mode = readCodexCollaborationModeName(result.collaborationMode ?? nested)
  if (mode) live.planMode = mode === 'plan'
}

function parseTurnKind(raw: unknown): CodexTurnKind {
  if (raw === 'steer' || raw === 'review' || raw === 'compact' || raw === 'run') return raw
  return 'run'
}

export function createNodeCodexTurnRunner(opts: NodeCodexRunnerOptions): TurnRunner {
  const simulatedCodex = createSimulatedCodexRunner()
  /** SuperOne sessionId → long-lived app-server handle (steer requires this). */
  const liveBySession = new Map<string, LiveCodexConnection>()
  /** SuperOne sessionId → thread whose resume waits on the previous app-server's exit. */
  const writerWaits = new Map<string, string>()

  /**
   * Shows a resume blocked on the previous app-server's exit to the session
   * (`runtime_handoff`): the user may Force Quit that process or Stop the turn
   * (docs/harness/codex/contracts.md, "One writer per thread until its process exits").
   */
  const openThreadShowingWait = async (sessionId: string, threadId: string | null, emit: ((event: AgentEvent) => void) | undefined, open: () => Promise<string>) => {
    if (!threadId) return open()
    const unsubscribe = onThreadWriterWait(wait => {
      if (wait.threadId !== threadId) return
      if (wait.waiting) writerWaits.set(sessionId, threadId)
      else writerWaits.delete(sessionId)
      emit?.({ type: 'runtime_handoff', waiting: wait.waiting })
    })
    try {
      return await open()
    } finally {
      unsubscribe()
      if (writerWaits.get(sessionId) === threadId) writerWaits.delete(sessionId)
    }
  }

  const disposeLive = async (sessionId: string) => {
    const live = liveBySession.get(sessionId)
    if (!live) return
    live.promptPrediction.invalidate()
    liveBySession.delete(sessionId)
    cancelCodexMcpAppInvocations(live.client)
    await live.client.close().catch(() => {})
  }

  const openLive = async (
    sessionId: string,
    binary: string,
    authEnv: NodeJS.ProcessEnv,
    cwd: string,
    permissionHandler?: Parameters<TurnRunner>[0]['onPermissionResponse'],
    customModelProvider = false,
  ): Promise<LiveCodexConnection> => {
    const providerEnvKey = providerEnvKeyOf(authEnv)
    const existing = liveBySession.get(sessionId)
    if (existing && existing.cwd === cwd && existing.providerEnvKey === providerEnvKey
      && (!permissionHandler || existing.nativeApprovalEnabled)) {
      if (permissionHandler) existing.onPermissionResponse = permissionHandler
      existing.customModelProvider = customModelProvider
      return existing
    }
    const providerPermission = permissionHandler ?? existing?.onPermissionResponse
    if (existing) await disposeLive(sessionId)

    const promptPrediction = createCodexPromptPrediction({
      getThreadId: () => liveBySession.get(sessionId)?.threadId ?? null,
      onSuggestion: suggestion => {
        const live = liveBySession.get(sessionId)
        if (live?.promptPrediction === promptPrediction) live.onPromptSuggestion?.(suggestion)
      },
      canSample: () => {
        const live = liveBySession.get(sessionId)
        return !!live && !live.planMode && !live.customModelProvider
      },
      sample: (threadId, turnId, signal, trigger = 'turn_completed') => {
        const live = liveBySession.get(sessionId)
        if (!live) return Promise.resolve(undefined)
        return sampleCodexPromptSuggestion(live.client, threadId, turnId, signal, trigger)
      },
    })
    const client = await openCodexAppServer({
      binaryPath: binary,
      env: authEnv,
      cliArgs: authEnv.SUPERONE_CODEX_ACCOUNT_PROVIDER ? nodeCodexAccountStore(opts.nodeHome).cliOverrides(authEnv.SUPERONE_CODEX_ACCOUNT_PROVIDER) : undefined,
      spawnFn: opts.spawnFn,
      onNotification: notification => {
        const live = liveBySession.get(sessionId)
        if (live && codexVoiceConsumesNotification(live, notification.method)) {
          for (const listener of live.voiceListeners) listener(notification)
          return true
        }
        return (live?.promptPrediction ?? promptPrediction).observe(notification)
      },
      ...(providerPermission ? { onNativeApproval: async (request, signal) => {
        const live = liveBySession.get(sessionId)
        if (!live) return { decision: 'decline' }
        const approvalSignal = AbortSignal.any([signal, live.nativeApprovalAbort.signal])
        const handle = async () => {
          const root = live.threadId ?? live.approvalRootThreadId
          const threadId = request.params.threadId ?? request.params.thread_id
          if (approvalSignal.aborted) return { decision: 'cancel' }
          if (!root || typeof threadId !== 'string' || !live.onPermissionResponse) return { decision: 'decline' }
          try {
            if (!await isCodexDescendantThread(live.client.request.bind(live.client), root, threadId, { signal: approvalSignal })) return { decision: 'decline' }
          } catch { return { decision: approvalSignal.aborted ? 'cancel' : 'decline' } }
          if (approvalSignal.aborted || liveBySession.get(sessionId) !== live) return { decision: 'cancel' }
          const permission = codexNativeApprovalRequest(`codex-native-${randomUUID()}`, request.method, request.params)
          if (!permission) return { decision: 'decline' }
          const response = await live.onPermissionResponse({ ...permission, interactionId: permission.requestId, kind: 'permission', createdAt: Date.now() }, approvalSignal)
          return { decision: response.cancel ? 'cancel' : response.decision === 'deny' ? 'decline'
            : response.decision === 'allow_always' && permission.allowAlwaysAllow && !permission.requiresHumanApproval ? 'acceptForSession' : 'accept' }
        }
        // The runtime serializes native requests and every other controller interaction.
        live.busyCount += 1
        const pending = handle()
        try { return await pending }
        finally { live.busyCount = Math.max(0, live.busyCount - 1); live.lastActivityAt = Date.now() }
      } } : {}),
      onServerRequest: async (request, signal) => {
        const live = liveBySession.get(sessionId)
        if (live) {
          const native = dispatchCodexMcpAppElicitation(live.client, request, signal)
          if (native) return native
        }
        const threadId = request.params.threadId ?? request.params.thread_id
        if (!live?.onElicitation || (typeof threadId === 'string' && live.threadId && threadId !== live.threadId)) return { action: 'cancel', content: null, _meta: null }
        const permission = codexElicitationRequest(`codex-elicitation-${randomUUID()}`, request.params)
        if (!permission) return { action: 'cancel', content: null, _meta: null }
        live.busyCount += 1
        try {
          return { ...await live.onElicitation({ ...permission, interactionId: permission.requestId, kind: 'permission', createdAt: Date.now() }, signal) }
        } finally {
          live.busyCount = Math.max(0, live.busyCount - 1)
          live.lastActivityAt = Date.now()
        }
      },
      // Connection outlives individual turns — do not bind open to turn abort.
    })
    const live: LiveCodexConnection = {
      client,
      // threadId stays null until ensureCodexThread (start|resume) succeeds.
      threadId: null,
      activeTurn: null,
      cwd,
      providerEnvKey,
      chain: Promise.resolve(),
      nativeApprovalEnabled: Boolean(providerPermission),
      nativeApprovalAbort: new AbortController(),
      onPermissionResponse: providerPermission,
      busyCount: 0,
      lastActivityAt: Date.now(),
      promptPrediction,
      planMode: false,
      customModelProvider,
      voiceActive: false,
      voiceListeners: new Set(),
    }
    liveBySession.set(sessionId, live)
    return live
  }

  const prepare = async (input: Pick<Parameters<TurnRunner>[0], 'session' | 'apiProviderId' | 'sessionDir' | 'systemPromptAppend'>) => {
    const projectRoot =
      opts.resolveProjectPath(input.session.projectId) ||
      process.env.SUPERONE_DEFAULT_CWD ||
      process.cwd()
    const cwd =
      input.session.cwd && input.session.cwd.trim()
        ? input.session.cwd.trim()
        : projectRoot

    // openai-chat credentials get a loopback protocol proxy (Responses↔Chat);
    // native openai-responses pass through the real base URL (no proxy).
    const providerEnv = opts.providers
      ? await buildHarnessEnvWithProxy(
          'codex',
          resolveHarnessService(opts.providers, 'codex', input.apiProviderId),
        )
      : {}
    const botScope = opts.resolveBotTools?.(input.session.sessionId) ?? null
    const rawAuthEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...opts.env,
      ...providerEnv,
      ...(input.sessionDir ? { SUPERONE_SESSION_DIR: input.sessionDir } : {}),
    }
    let authEnv = prependBotCliPath(botScope?.botHome, rawAuthEnv) as NodeJS.ProcessEnv

    if (isCodexAccountProvider(input.apiProviderId)) {
      authEnv = nodeCodexAccountStore(opts.nodeHome).environment(input.apiProviderId!, authEnv)
      authEnv.SUPERONE_CODEX_ACCOUNT_PROVIDER = input.apiProviderId!
    }

    const sessionId = input.session.sessionId
    const hostActionMcp = opts.getCodexHostActionMcp?.(sessionId) ?? null
    const merged = ensureMcpMerge({
      provider: 'codex',
      cwd,
      hostActionServers: hostActionMcp ? { superone: hostActionMcp } : undefined,
      mode: opts.mcpMergeMode,
      env: authEnv,
      homeDir: opts.homeDir,
      codexHome: opts.codexHome,
      botHome: botScope?.botHome,
      botSecrets: botScope?.secrets,
    })
    // `ensureCodexThread` puts SuperOne's own instructions ahead of this append.
    const developerInstructions = input.systemPromptAppend?.trim()
    const threadConfig =
      Object.keys(merged.codexMcpServers).length > 0 || developerInstructions
        ? {
            ...(Object.keys(merged.codexMcpServers).length > 0 ? { mcp_servers: merged.codexMcpServers } : {}),
            ...(developerInstructions ? { developer_instructions: developerInstructions } : {}),
          }
        : undefined

    return {
      cwd,
      authEnv,
      threadConfig,
      mcpServers: merged.codexMcpServers,
      customModelProvider: Boolean(providerEnv.CODEX_BASE_URL || providerEnv.OPENAI_BASE_URL),
    }
  }

  const runner: TurnRunner = async (input) => {
    const harnessId = input.session.harnessId || 'codex'
    if (harnessId !== 'codex') {
      throw new Error(
        `createNodeCodexTurnRunner only handles harness codex (got ${harnessId})`,
      )
    }

    const binary = resolveCodexBinaryPath({
      binaryPath: opts.binaryPath,
      harnesses: opts.harnesses,
    })
    if (!binary) {
      if (opts.allowSimulatedFallback) return simulatedCodex(input)
      throw new Error(
        'Codex binary not available: enable harness codex (managed install) or set SUPERONE_CODEX_BINARY',
      )
    }

    const sessionId = input.session.sessionId
    const priorThread = input.session.providerResume?.startsWith('thread:')
      ? input.session.providerResume.slice('thread:'.length).trim() || null
      : null
    // The UI archive is not Codex's conversation. Never silently start blank
    // when an older node lost the identity of an interrupted first turn.
    const hasPriorHistory = input.session.transcript.some(block =>
      block.id !== input.clientMessageId && !block.queued && !block.queuedInComposer && !block.metadata?.sendFailure,
    )
    if (!priorThread && !liveBySession.get(sessionId)?.threadId && hasPriorHistory) {
      throw new Error('Cannot resume Codex: the provider resume ID is missing. Saved chat history is unchanged; recover the original thread or start a new session explicitly.')
    }
    const { cwd, authEnv, threadConfig, mcpServers, customModelProvider } = await prepare(input)
    const turnKind = parseTurnKind(input.turnKind)

    if (input.images?.length && turnKind !== 'run' && turnKind !== 'steer') {
      throw new Error('Attachment: attachments are supported on normal and steered turns only.')
    }
    const attachmentInput = input.images?.length ? buildCodexAttachmentInput(input.text, input.images) : undefined
    const prompt = input.text
    const reasoningEffort = mapCodexReasoningEffort(input.effort)

    // Steer must hit the in-flight connection immediately (not serialized on chain).
    if (turnKind === 'steer' || (turnKind === 'run' && liveBySession.get(sessionId)?.activeTurn)) {
      const live = liveBySession.get(sessionId)
      const activeTurn = live?.activeTurn
      if (!live?.threadId || !activeTurn) {
        throw new Error('No active Codex turn to steer')
      }
      const beforeUserId = turnKind === 'steer' ? input.clientMessageId : undefined
      if (beforeUserId && activeTurn.steering) throw new Error('Another Codex steer is being submitted')
      if (beforeUserId) activeTurn.steering = true
      live.busyCount += 1
      live.lastActivityAt = Date.now()
      try {
        const result = await steerCodexAppServerTurn({
          client: live.client,
          prompt,
          input: attachmentInput,
          threadId: live.threadId,
          expectedTurnId: activeTurn.id,
          signal: input.signal,
          onInputAccepted: () => {
            input.beforeInput?.()
            input.onInputAccepted?.()
          },
          onSteered: () => {
            if (beforeUserId && live.activeTurn === activeTurn && !input.signal.aborted) {
              activeTurn.splitAssistant(input.messageId ?? randomUUID(), beforeUserId)
            }
          },
        })
        return {
          finalText: result.finalText,
          providerResume: result.threadId ? `thread:${result.threadId}` : null,
          skipAssistantTranscript: true,
        }
      } finally {
        if (beforeUserId) activeTurn.steering = false
        live.busyCount = Math.max(0, live.busyCount - 1)
        live.lastActivityAt = Date.now()
      }
    }

    const live = await openLive(sessionId, binary, authEnv, cwd, input.onPermissionResponse, customModelProvider)

    const fullTurn = async (): ReturnType<TurnRunner> => {
      const conn = liveBySession.get(sessionId)
      if (!conn) throw new Error('Codex connection disposed')
      const interactionAbort = new AbortController()
      if (conn.nativeApprovalAbort.signal.aborted) conn.nativeApprovalAbort = new AbortController()
      const abortApprovals = () => { const previous = conn.nativeApprovalAbort; conn.nativeApprovalAbort = new AbortController(); previous.abort() }
      input.signal.addEventListener('abort', abortApprovals, { once: true })
      if (input.signal.aborted) abortApprovals()
      const onElicitation: LiveCodexConnection['onElicitation'] = input.onElicitation
        ? (interaction, signal) => input.onElicitation!(interaction, AbortSignal.any([input.signal, interactionAbort.signal, ...(signal ? [signal] : [])]))
        : undefined
      conn.onElicitation = onElicitation
      // Session-owned waiter stays usable for child approvals after the root turn ends.
      conn.onPermissionResponse = input.onPermissionResponse ?? conn.onPermissionResponse
      conn.approvalRootThreadId = priorThread ?? conn.threadId
      // Retain the session-owned ambient sink after this request's abort scope ends.
      conn.onPromptSuggestion = suggestion => (input.onAmbientEvent ?? input.onAgentEvent)?.({ type: 'prompt_suggestion', suggestion })
      const onInputAccepted = (): void => {
        conn.promptPrediction.invalidate()
        input.onInputAccepted?.()
      }

      try {
        const modeName = readCodexCollaborationModeName(input.collaborationMode)
        if (modeName) conn.planMode = modeName === 'plan'
        // Always ensure the server-side thread on a fresh connection (or when
        // providerResume points at a different thread id).
        if (!conn.threadId || (priorThread && priorThread !== conn.threadId)) {
          const resumeThreadId = priorThread ?? conn.threadId
          conn.threadId = await openThreadShowingWait(sessionId, resumeThreadId, input.onAgentEvent, () => ensureCodexThread({
            client: conn.client,
            cwd,
            threadId: resumeThreadId,
            threadConfig,
            permissionPreset: input.session.permissionPreset,
            signal: input.signal,
          }))
        }
        // Persist as soon as start/resume succeeds, before a turn can act.
        // Waiting for its result loses the identity on update, abort or error.
        input.onProviderResume?.(`thread:${conn.threadId}`)

        if (turnKind === 'run') {
          const result = await openTurnAndStream({
            client: conn.client,
            parentTurnId: input.parentTurnId,
            rootTurnId: input.rootTurnId,
            prompt,
            input: attachmentInput,
            cwd,
            additionalDirectories: input.additionalDirectories,
            threadId: conn.threadId!,
            permissionPreset: input.session.permissionPreset,
            model: input.model && input.model.trim() ? input.model.trim() : undefined,
            reasoningEffort,
            serviceTier: input.serviceTier,
            collaborationMode: input.collaborationMode,
            messageId: input.messageId,
            clientMessageId: input.clientMessageId,
            onAgentEvent: event => {
              if (event.type === 'content_delta' && event.delta.type === 'tool_use' && event.delta.app) {
                prewarmCodexMcpAppView(event.delta.app, conn.client.request.bind(conn.client), conn.client.catalogKey)
              }
              input.onAgentEvent?.(event)
            },
            mcpAppBinding: server => ({ node: opts.environmentId ?? 'node', session: sessionId, server, account: input.apiProviderId ?? undefined,
              configGeneration: 0, configFingerprint: mcpServerConfigFingerprint(mcpServers[server]) }),
            onDelta: input.onDelta,
            signal: input.signal,
            onTurnStarted: (turnId, splitAssistant) => {
              conn.activeTurn = turnId ? { id: turnId, splitAssistant, steering: false } : null
            },
            onInputAccepted,
          })
          if (result.threadId) conn.threadId = result.threadId
          return {
            finalText: result.finalText,
            providerResume: result.threadId ? `thread:${result.threadId}` : null,
            assistantSegments: result.assistantSegments,
          }
        }

        // review | compact
        const result = await runCodexAppServerTurn({
          client: conn.client,
          prompt: turnKind === 'compact' ? prompt || 'compact' : prompt,
          cwd,
          additionalDirectories: input.additionalDirectories,
          threadId: conn.threadId,
          permissionPreset: input.session.permissionPreset,
          model: input.model && input.model.trim() ? input.model.trim() : undefined,
          reasoningEffort,
          turnKind,
          collaborationMode: input.collaborationMode,
          reviewTarget: input.reviewTarget,
          skipThreadSetup: true,
          messageId: input.messageId,
          onAgentEvent: input.onAgentEvent,
          onDelta: input.onDelta,
          signal: input.signal,
          threadConfig,
          onInputAccepted,
        })
        if (result.threadId) conn.threadId = result.threadId
        return {
          finalText: result.finalText,
          providerResume: result.threadId ? `thread:${result.threadId}` : null,
          skipAssistantTranscript: result.skipAssistantTranscript,
        }
      } catch (err) {
        conn.promptPrediction.invalidate()
        conn.activeTurn = null
        const msg = err instanceof Error ? err.message : String(err)
        if (isCodexAppServerConnectionError(err) || /closed|exited|spawn failed/i.test(msg)) {
          await disposeLive(sessionId)
        }
        throw err
      } finally {
        conn.activeTurn = null
        input.signal.removeEventListener('abort', abortApprovals)
        interactionAbort.abort()
        if (conn.onElicitation === onElicitation) conn.onElicitation = undefined
      }
    }

    live.busyCount += 1
    live.lastActivityAt = Date.now()
    const next = live.chain.then(fullTurn, fullTurn)
    const tracked = next.finally(() => {
      live.busyCount = Math.max(0, live.busyCount - 1)
      live.lastActivityAt = Date.now()
    })
    live.chain = tracked.then(
      () => undefined,
      () => undefined,
    )
    return tracked
  }

  runner.getMcpAppsProvider = async (session, binding, origin, host) => {
    // Live thread identity is available before the first turn persists its
    // resume token, and takes precedence over a stale durable identity.
    const existing = liveBySession.get(session.sessionId)
    const threadId = existing ? existing.threadId
      : (session.providerResume?.startsWith('thread:') ? session.providerResume.slice(7) : null)
    if (session.harnessId !== 'codex' || binding.session !== session.sessionId || threadId !== origin.providerSessionId) throw new McpAppsError('invalid', 'MCP App session binding mismatch')
    const binary = resolveCodexBinaryPath(opts)
    if (!binary) throw new McpAppsError('not_connected', 'Codex binary unavailable')
    if (binding.account !== (session.apiProviderId ?? undefined)) throw new McpAppsError('auth_required', 'MCP App account changed')
    const prepared = await prepare({ session, apiProviderId: session.apiProviderId })
    if (binding.configFingerprint !== mcpServerConfigFingerprint(prepared.mcpServers[binding.server])) throw new McpAppsError('not_connected', 'MCP App server configuration changed')
    const live = await openLive(session.sessionId, binary, prepared.authEnv, prepared.cwd, host?.onPermissionResponse, prepared.customModelProvider)
    live.approvalRootThreadId = origin.providerSessionId
    if (!live.threadId) live.threadId = await ensureCodexThread({ client: live.client, cwd: prepared.cwd, threadId: origin.providerSessionId,
      threadConfig: prepared.threadConfig, permissionPreset: session.permissionPreset, signal: new AbortController().signal })
    if (live.threadId !== origin.providerSessionId) throw new McpAppsError('invalid', 'MCP App thread binding mismatch')
    live.lastActivityAt = Date.now()
    const provider = createCodexMcpAppsProvider(binding, live.threadId, live.client.request.bind(live.client), live.client.catalogKey)
    if (!host) return provider
    return withCodexMcpAppElicitation(provider, live.client, live.threadId, async (request, signal) => {
      const permission = codexElicitationRequest(`codex-elicitation-${randomUUID()}`, request.params)
      if (!permission) return { action: 'cancel', content: null, _meta: null }
      live.busyCount += 1
      try { return { ...await host.onElicitation({ ...permission, interactionId: permission.requestId, kind: 'permission', createdAt: Date.now() }, signal) } }
      finally { live.busyCount = Math.max(0, live.busyCount - 1); live.lastActivityAt = Date.now() }
    })
  }
  runner.interruptSession = sessionId => {
    const live = liveBySession.get(sessionId)
    if (live) { const previous = live.nativeApprovalAbort; live.nativeApprovalAbort = new AbortController(); previous.abort() }
    if (live?.threadId && live.activeTurn) return live.client.request('turn/interrupt', { threadId: live.threadId, turnId: live.activeTurn.id }).then(() => undefined)
  }
  runner.disposeSession = async (sessionId) => {
    await disposeLive(sessionId)
  }
  runner.disposeAll = async () => {
    const ids = [...liveBySession.keys()]
    await Promise.all(ids.map((id) => disposeLive(id)))
  }
  const codexExt = runner as TurnRunner & {
    reloadSkills?: (sessionId: string) => Promise<void>
    getMcpServerStatus?: (sessionId: string) => Promise<McpServerInfo[] | undefined>
  }
  codexExt.reloadSkills = async (sessionId: string) => {
    const live = liveBySession.get(sessionId)
    if (!live?.threadId) return
    await live.client.request('skills/list', { cwds: [live.cwd], forceReload: true })
  }
  codexExt.getMcpServerStatus = async (sessionId: string) => {
    const live = liveBySession.get(sessionId)
    if (!live) return undefined
    try {
      const res = (await live.client.request('mcpServerStatus/list', {})) as {
        data?: Array<{
          name?: string
          tools?: Record<string, unknown>
          authStatus?: string
          serverInfo?: unknown
          runtimeStatus?: string
          runtime_status?: string
          toolsError?: unknown
          tools_error?: unknown
        }>
      }
      if (!Array.isArray(res?.data)) return []
      return res.data.map((entry) => {
        const toolNames = entry.tools && typeof entry.tools === 'object' ? Object.keys(entry.tools) : []
        const runtimeStatus = typeof (entry.runtimeStatus ?? entry.runtime_status) === 'string'
          ? (entry.runtimeStatus ?? entry.runtime_status)
          : undefined
        const toolsError = readCodexMcpToolsError(entry.toolsError ?? entry.tools_error)
        const hasServerInfo = Boolean(entry.serverInfo && typeof entry.serverInfo === 'object')
        const status: McpServerInfo['status'] = entry.authStatus === 'notLoggedIn' || entry.authStatus === 'not_logged_in'
          ? 'needs-auth'
          : hasServerInfo || runtimeStatus === 'connected' || toolNames.length > 0
            ? 'connected'
            : 'failed'
        return {
          name: String(entry.name ?? ''),
          status,
          ...(toolsError ? { error: toolsError } : {}),
          tools: toolNames.map((name) => ({ name })),
        }
      })
    } catch {
      return undefined
    }
  }
  runner.listActiveRuntimes = () => [...liveBySession.entries()].map(([sessionId, live]) => ({
    sessionId,
    lastActivityAt: live.lastActivityAt,
    busy: live.busyCount > 0,
  }))
  const catchUpPrompt = async (
    session: Parameters<NonNullable<TurnRunner['callOperation']>>[0],
    host: Parameters<NonNullable<TurnRunner['callOperation']>>[3],
  ): Promise<{ ok: boolean }> => {
    if ((session.harnessId || 'codex') !== 'codex') return { ok: false }
    if (session.status === 'streaming') return { ok: true }
    const existing = liveBySession.get(session.sessionId)
    if (existing?.activeTurn || (existing && existing.busyCount > 0)) return { ok: true }
    const storedThread = session.providerResume?.startsWith('thread:')
      ? session.providerResume.slice('thread:'.length).trim()
      : ''
    const knownThreadId = existing?.threadId || storedThread
    if (!knownThreadId) return { ok: true }
    const binary = resolveCodexBinaryPath(opts)
    if (!binary) return { ok: false }
    const prepared = await prepare({ session, apiProviderId: session.apiProviderId })
    const live = await openLive(session.sessionId, binary, prepared.authEnv, prepared.cwd, undefined, prepared.customModelProvider)
    if (live.activeTurn || live.busyCount > 0) return { ok: true }
    live.onPromptSuggestion = suggestion => host.onEvent({ type: 'prompt_suggestion', suggestion })
    live.lastActivityAt = Date.now()
    if (!live.threadId || live.threadId !== knownThreadId) {
      live.threadId = await ensureCodexThread({
        client: live.client,
        cwd: prepared.cwd,
        threadId: knownThreadId,
        threadConfig: prepared.threadConfig,
        permissionPreset: session.permissionPreset,
        onResolved: result => rememberCodexPlanMode(live, result),
      })
    }
    if (live.planMode || live.customModelProvider || !live.threadId) return { ok: true }
    await catchUpCodexPromptSuggestion(live.client, live.promptPrediction, live.threadId)
    return { ok: true }
  }

  runner.servedOperations = new Set(['session.previewRewind', 'session.rewind', 'session.catchUpPrompt', 'session.forceQuitPreviousRuntime'])
  runner.callOperation = async (session, method, input, host) => {
    if (method === 'session.catchUpPrompt') return catchUpPrompt(session, host)
    if (method === 'session.forceQuitPreviousRuntime') {
      const threadId = writerWaits.get(session.sessionId)
      return { ok: threadId ? forceQuitThreadWriter(threadId) : false }
    }
    if (method !== 'session.previewRewind' && method !== 'session.rewind') {
      throw Object.assign(new Error(`Unsupported session operation: ${method}`), { code: 'unsupported' })
    }
    const mode = input.mode
    if (method === 'session.previewRewind') return { canRewind: true, supportsCodeOnly: false }
    if (mode === 'files' || mode === 'code+chat') {
      return { canRewind: false, supportsCodeOnly: false, error: 'rewindFiles not supported by Codex' }
    }
    if (mode !== 'conversation') return { canRewind: false, error: 'Invalid rewind mode' }
    const live = liveBySession.get(session.sessionId)
    if (session.status === 'streaming' || live?.activeTurn || (live && live.busyCount > 0)) {
      return { canRewind: false, error: 'Cannot rewind an active Codex turn' }
    }
    const beforeTurnId = codexBoundaryTurnId(host.messages ?? [], String(input.checkpointId ?? ''))
    if (!beforeTurnId) return { canRewind: false, error: 'Codex turn boundary not found' }
    const binary = resolveCodexBinaryPath(opts)
    const storedThread = session.providerResume?.startsWith('thread:')
      ? session.providerResume.slice('thread:'.length).trim()
      : ''
    const threadId = live?.threadId || storedThread
    if (!binary || !threadId) return { canRewind: false, error: 'No Codex thread to rewind' }
    try {
      const prepared = await prepare({ session, apiProviderId: session.apiProviderId })
      const conn = await openLive(session.sessionId, binary, prepared.authEnv, prepared.cwd, undefined, prepared.customModelProvider)
      if (!conn.threadId || conn.threadId !== threadId) {
        conn.threadId = await ensureCodexThread({
          client: conn.client,
          cwd: prepared.cwd,
          threadId,
          threadConfig: prepared.threadConfig,
          permissionPreset: session.permissionPreset,
          signal: new AbortController().signal,
        })
      }
      const reverted = await revertCodexThread(
        (rpc, params) => conn.client.request(rpc, params),
        conn.threadId,
        beforeTurnId,
      )
      if (reverted.threadId !== conn.threadId) {
        conn.threadId = reverted.threadId
        host.onProviderResume?.(`thread:${reverted.threadId}`)
      }
      return { canRewind: true, supportsCodeOnly: false }
    } catch (error) {
      return { canRewind: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  runner.codexVoice = {
    async open(session, host) {
      if ((session.harnessId || 'codex') !== 'codex') {
        throw Object.assign(new Error('Voice is unavailable for this agent.'), { code: 'failed_precondition' })
      }
      const binary = resolveCodexBinaryPath(opts)
      if (!binary) throw Object.assign(new Error('Codex binary unavailable'), { code: 'failed_precondition' })
      const prepared = await prepare({ session, apiProviderId: session.apiProviderId })
      const live = await openLive(session.sessionId, binary, prepared.authEnv, prepared.cwd, host?.onPermissionResponse, prepared.customModelProvider)
      if (!live.threadId) {
        const prior = session.providerResume?.startsWith('thread:') ? session.providerResume.slice('thread:'.length) : null
        live.approvalRootThreadId = prior
        live.threadId = await ensureCodexThread({
          client: live.client,
          cwd: prepared.cwd,
          threadId: prior,
          threadConfig: prepared.threadConfig,
          permissionPreset: session.permissionPreset,
          signal: new AbortController().signal,
        })
      }
      live.lastActivityAt = Date.now()
      if (!live.threadId) throw Object.assign(new Error('Codex thread unavailable'), { code: 'failed_precondition' })
      const threadId = live.threadId
      return {
        threadId,
        request: (method, params) => live.client.request(method, params),
        subscribe: (listener) => {
          live.voiceListeners.add(listener)
          return () => { live.voiceListeners.delete(listener) }
        },
        setVoiceActive: (active) => { live.voiceActive = active },
      }
    },
  }

  return runner
}

/**
 * Production multi-dispatch: real Codex (Stage 4) + real Claude Agent SDK (Stage 5-E).
 * ACP / OpenCode: real process when SUPERONE_ACP_BINARY / SUPERONE_OPENCODE_BINARY
 * (or opts paths) exist; otherwise simulated (unless allowSimulatedFallback is false).
 * Cursor: `@superone/cursor` turn runner (SDK / simulated per allowSimulatedFallback).
 */
export function createProductionTurnRunner(opts: NodeProductionRunnerOptions): TurnRunner {
  const codex = createNodeCodexTurnRunner(opts)
  const claude = createNodeClaudeTurnRunner({
    environmentId: opts.environmentId,
    binaryPath: opts.claudeBinaryPath,
    resolveProjectPath: opts.resolveProjectPath,
    harnesses: opts.harnesses,
    env: opts.env,
    queryFn: opts.claudeQueryFn,
    allowSimulatedFallback: opts.allowSimulatedFallback,
    providers: opts.providers,
    experimentalClaudeOpenAiChatEnabled: opts.experimentalClaudeOpenAiChatEnabled,
    askUserQuestionPreviewFormat: opts.askUserQuestionPreviewFormat,
    createHostActionClaudeMcp: opts.createHostActionClaudeMcp,
    mcpMergeMode: opts.mcpMergeMode,
    homeDir: opts.homeDir,
    resolveBotTools: opts.resolveBotTools,
  })
  const acpOpenCode = createAcpOpenCodeProductionRouter({
    allowSimulatedFallback: opts.allowSimulatedFallback,
    resolveProjectPath: opts.resolveProjectPath,
    acpBinaryPath: opts.acpBinaryPath,
    harnesses: opts.harnesses,
    openCodeBinaryPath: opts.openCodeBinaryPath,
    nodeHome: opts.nodeHome,
    providers: opts.providers,
    env: Object.fromEntries(Object.entries(opts.env ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
    getAcpSuperoneMcp: opts.getAcpHostActionMcp,
    getOpenCodeSuperoneMcp: opts.getOpenCodeHostActionMcp,
    resolveBotTools: opts.resolveBotTools,
  })
  const cursor = createCursorTurnRunner({
    allowSimulatedFallback: opts.allowSimulatedFallback,
    resolveProjectPath: opts.resolveProjectPath,
  })
  const simulated = createMultiHarnessRouter('codex')

  const runner: TurnRunner = async (input) => {
    const harnessId = input.session.harnessId || 'codex'
    if (harnessId === 'codex') return codex(input)
    if (harnessId === 'claude') return claude(input)
    if (harnessId === 'acp-grok' || harnessId === 'acp-antigravity' || harnessId === 'acp' || harnessId === 'opencode') return acpOpenCode(input)
    if (harnessId === 'cursor') return cursor(input)
    if (opts.allowSimulatedFallback) return simulated(input)
    throw new Error(
      `real node runner for harness ${harnessId} is not implemented yet (Stage 5-E supports codex + claude)`,
    )
  }

  runner.getMcpAppsProvider = (session, binding, origin, host) => {
    const native = session.harnessId === 'codex' ? codex : session.harnessId === 'claude' ? claude : null
    if (!native?.getMcpAppsProvider) throw new McpAppsError('not_connected', 'Harness does not support MCP Apps')
    return native.getMcpAppsProvider(session, binding, origin, host)
  }
  runner.reloadPlugins = async () => {
    await claude.reloadPlugins?.()
  }
  runner.modUi = (session, op, request) => {
    if (session.harnessId !== 'claude' || !claude.modUi) {
      return Promise.reject(Object.assign(new Error('This harness draws no mod interfaces'), { name: MOD_UI_UNAVAILABLE, code: 'unavailable' }))
    }
    return claude.modUi(session, op, request)
  }
  runner.isModHostRequestPending = (sessionId, requestId) => claude.isModHostRequestPending?.(sessionId, requestId) ?? false
  runner.callOperation = (session, method, input, host) => {
    if (method === 'session.catchUpPrompt' || method === 'session.forceQuitPreviousRuntime') {
      if (session.harnessId !== 'codex' || !codex.callOperation) {
        return Promise.reject(Object.assign(new Error(`Unsupported session operation: ${method}`), { code: 'unsupported' }))
      }
      return codex.callOperation(session, method, input, host)
    }
    if (REWIND_METHODS.has(method)) {
      return dispatchNodeRewind({
        session,
        method,
        input,
        host,
        claude: claude.callOperation,
        codex: codex.callOperation,
        opencode: acpOpenCode.callOperation,
        rewindGrok: async ({ session: grokSession, promptIndex, mode }) => {
          const live = acpOpenCode.rewindLive(grokSession.sessionId, promptIndex, mode)
          if (live) return live
          const launch = resolveProductionAcpLaunch({
            harnesses: opts.harnesses,
            acpBinaryPath: opts.acpBinaryPath,
          })
          const binary = launch.binaryPath?.trim() ?? ''
          const resume = grokSession.providerResume ?? ''
          const providerSessionId = resume.startsWith('acp-session:') ? resume.slice('acp-session:'.length) : ''
          if (!binary) return { canRewind: false, supportsCodeOnly: true, error: 'ACP agent command not configured' }
          if (!providerSessionId) return { canRewind: false, supportsCodeOnly: true, error: 'No Grok session to rewind' }
          const cwd = grokSession.cwd?.trim() || opts.resolveProjectPath(grokSession.projectId) || process.cwd()
          return rewindLoadedGrokSession({
            launch: {
              command: binary,
              ...(launch.args ? { args: launch.args } : {}),
              ...(launch.agentId ? { agentId: launch.agentId } : {}),
            },
            cwd,
            providerSessionId,
            clientVersion: resolveCliReleaseVersion(),
            promptIndex,
            mode,
          })
        },
      })
    }
    if (method === 'session.backgroundTasks') {
      if (session.harnessId !== 'claude' || !claude.callOperation) {
        return Promise.reject(Object.assign(new Error(`Unsupported session operation: ${method}`), { code: 'unsupported' }))
      }
      return claude.callOperation(session, method, input, host)
    }
    if (session.harnessId !== 'opencode' || !acpOpenCode.callOperation)
      return Promise.reject(Object.assign(new Error(`Unsupported session operation: ${method}`), { code: 'unsupported' }))
    return acpOpenCode.callOperation(session, method, input, host)
  }
  runner.servedOperations = new Set([
    ...(acpOpenCode.servedOperations ?? []),
    ...(claude.servedOperations ?? []),
    ...(codex.servedOperations ?? []),
  ])
  runner.steer = acpOpenCode.steer
  runner.interruptSession = async sessionId => {
    await Promise.all([claude.interruptSession?.(sessionId), codex.interruptSession?.(sessionId), acpOpenCode.interruptSession?.(sessionId)])
  }
  runner.disposeSession = async (sessionId) => {
    await Promise.all([
      claude.disposeSession?.(sessionId),
      codex.disposeSession?.(sessionId),
      acpOpenCode.disposeSession?.(sessionId),
    ])
  }
  runner.disposeAll = async () => {
    await Promise.all([claude.disposeAll?.(), codex.disposeAll?.(), acpOpenCode.disposeAll?.()])
  }
  runner.listActiveRuntimes = () => [
    ...(claude.listActiveRuntimes?.() ?? []),
    ...(codex.listActiveRuntimes?.() ?? []),
    ...(acpOpenCode.listActiveRuntimes?.() ?? []),
  ]
  runner.codexVoice = codex.codexVoice
  const claudeExt = claude as TurnRunner & {
    reloadMcpServers?: (sessionId: string) => Promise<McpServerInfo[] | undefined>
    reloadSkills?: (sessionId: string) => Promise<void>
    getMcpServerStatus?: (sessionId: string) => Promise<McpServerInfo[] | undefined>
  }
  const codexOnlyExt = codex as TurnRunner & {
    reloadSkills?: (sessionId: string) => Promise<void>
    getMcpServerStatus?: (sessionId: string) => Promise<McpServerInfo[] | undefined>
  }
  const prodExt = runner as TurnRunner & {
    canLiveReload?: (sessionId: string, kind: 'mcp' | 'skill') => boolean
    reloadMcpServers?: (sessionId: string) => Promise<McpServerInfo[] | 'unsupported' | undefined>
    reloadSkills?: (sessionId: string) => Promise<boolean | void>
    getMcpServerStatus?: (sessionId: string) => Promise<McpServerInfo[] | undefined>
  }
  const activeHarness = (sessionId: string): string | undefined => {
    const fromHost = opts.getSessionHarness?.(sessionId)
    if (fromHost) return fromHost
    if (claude.listActiveRuntimes?.().some((r) => r.sessionId === sessionId)) return 'claude'
    if (codex.listActiveRuntimes?.().some((r) => r.sessionId === sessionId)) return 'codex'
    return undefined
  }
  prodExt.canLiveReload = (sessionId, kind) => {
    const harness = activeHarness(sessionId)
    if (harness === 'claude') return true
    if (harness === 'codex') return kind === 'skill'
    return false
  }
  prodExt.reloadMcpServers = async (sessionId) => {
    const harness = activeHarness(sessionId)
    if (harness && harness !== 'claude') return 'unsupported'
    return (await claudeExt.reloadMcpServers?.(sessionId)) ?? undefined
  }
  prodExt.reloadSkills = async (sessionId) => {
    const harness = activeHarness(sessionId)
    if (harness === 'claude') {
      await claudeExt.reloadSkills?.(sessionId)
      return true
    }
    if (harness === 'codex') {
      await codexOnlyExt.reloadSkills?.(sessionId)
      return true
    }
    if (!harness) {
      await Promise.all([
        claudeExt.reloadSkills?.(sessionId),
        codexOnlyExt.reloadSkills?.(sessionId),
      ])
      return true
    }
    return false
  }
  prodExt.getMcpServerStatus = async (sessionId) =>
    (await claudeExt.getMcpServerStatus?.(sessionId)) ?? (await codexOnlyExt.getMcpServerStatus?.(sessionId))

  return runner
}
