import { modelsFromSessionResult } from './config-map'
import { superoneHostContext } from '@superone/shared/superone-system-prompt'
import {
  fetchGrokSuggestPrompt,
  shouldFetchGrokSuggestPrompt,
} from '@superone/shared/grok-suggest-prompt'
/**
 * Node ACP agent turn: spawn process → initialize → buildSession → prompt.
 * Event projection includes standard ACP updates and Grok xAI notifications;
 * desktop-only terminal delegation remains outside this runner.
 */

import {
  client,
  methods,
  type ActiveSession,
  type ActiveSessionMessage,
  type ClientConnection,
} from '@agentclientprotocol/sdk'
import type { PermissionMode } from '@superone/shared/agent-types'
import type { TurnRunner } from '@superone/runtime/session'
import {
  createAcpAgentEventMapper,
  mapStopReason,
  type AcpAgentEventMapper,
} from './agent-event-mapper'
import { mapPermissionDecision, mapPermissionRequest } from './permission-map'
import { initializeAcpAgent } from './initialize'
import { isAntigravityAcpAgent } from '@superone/shared/acp-brand'
import { antigravityAccountId } from '@superone/shared/antigravity-auth'
import { prepareAntigravityLaunch } from './antigravity-launch'
import {
  antigravityPermissionDisposition,
  antigravityPermissionRequestOptions,
  extractAntigravitySecurityWarning,
  extractAntigravityUserInputQuestion,
  isAntigravitySandboxBypassRequest,
  isAntigravityUserInputRequest,
  makeAntigravityUserInputResponse,
  normalizeAntigravitySessionUpdate,
  selectAntigravityAutoApprovedOptionId,
} from './antigravity-protocol'
import { grokNodePermissionMeta, isGrokAcpLaunch } from './grok-turn-meta'
import { spawnAcpProcess, type AcpLaunch } from './process'
import {
  loadAcpSession,
  resumeAcpSession,
  type AcpSessionResumeRequest,
  type AcpSessionUpdateMessage,
} from './session-resume'
import {
  XAI_ASK_USER_QUESTION,
  XAI_EXIT_PLAN_MODE,
  XAI_EXT_NOTIFICATION_METHODS,
  XAI_MCP_ELICIT,
  XAI_MCP_ELICIT_COMPLETE,
  XAI_SCHEDULED_TASK_INJECT_PROMPT,
  parseXaiExtParams,
} from './xai-state'
import {
  formatGrokAskUserAccepted,
  formatGrokAskUserCancelled,
  formatGrokElicitOutcome,
  formatGrokExitPlanCancelled,
  formatGrokExitPlanFromDecision,
  formatGrokScheduledTaskPrompt,
  grokElicitToPendingInteraction,
  parseGrokElicitComplete,
  parseGrokScheduledInject,
} from './xai-elicit'

export interface RunAcpTurnOptions {
  /** Agent launch (command required for real turns). */
  launch?: AcpLaunch | null
  resolveProjectPath?: (projectId: string) => string | null
  clientName?: string
  /**
   * SuperOne release version. The CLI passes `resolveCliReleaseVersion()`.
   * Omitted callers fall back to the in-repo package walk, which is `0.0.0`
   * in a published bundle that has no `super-one` package.json.
   */
  clientVersion?: string
  /**
   * MCP servers for session/new (e.g. SuperOne Host Action HTTP).
   * Shape matches ACP `McpServer` descriptors.
   */
  mcpServers?: unknown[]
  /**
   * Per-turn MCP injection when servers depend on SuperOne session id.
   * Takes precedence over static `mcpServers` when both are set.
   */
  getMcpServers?: (sessionId: string) => unknown[] | null | undefined
}

function extractAgentTextChunk(msg: ActiveSessionMessage): string | null {
  if (msg.kind === 'stop') return null
  // session/update messages carry sessionUpdate + content for agent_message_chunk
  const u = msg as {
    kind?: string
    sessionUpdate?: string
    update?: {
      sessionUpdate?: string
      content?: { type?: string; text?: string }
    }
    content?: { type?: string; text?: string }
    text?: string
  }
  const sessionUpdate = u.sessionUpdate ?? u.update?.sessionUpdate
  const content = u.content ?? u.update?.content
  if (
    sessionUpdate === 'agent_message_chunk' ||
    sessionUpdate === 'agent_thought_chunk' ||
    !sessionUpdate
  ) {
    if (content?.type === 'text' && typeof content.text === 'string') return content.text
    if (typeof u.text === 'string') return u.text
  }
  return null
}

const ACP_SESSION_RESUME_PREFIX = 'acp-session:'

function acpSessionIdFromResume(providerResume: string | null | undefined): string | null {
  const raw = providerResume?.trim() ?? ''
  if (!raw.startsWith(ACP_SESSION_RESUME_PREFIX)) return null
  return raw.slice(ACP_SESSION_RESUME_PREFIX.length).trim() || null
}

/**
 * Reopen the previous turn's agent session, the same way desktop's runtime
 * does: Antigravity through `session/resume`, other agents through
 * `session/load` when they advertise it. Null starts a new session.
 */
async function resumeNodeAcpSession(connection: ClientConnection, opts: {
  resumeId: string | null
  antigravity: boolean
  loadSession: boolean
  request: AcpSessionResumeRequest
  grok: boolean
}): Promise<{ session: ActiveSession; held: Promise<AcpSessionUpdateMessage> | null } | null> {
  const { resumeId, request } = opts
  if (!resumeId) return null
  try {
    if (opts.antigravity) return { session: await resumeAcpSession(connection, resumeId, request), held: null }
    if (!opts.loadSession) return null
    const loaded = await loadAcpSession(connection, resumeId, opts.grok
      ? { ...request, _meta: { ...request._meta, noReplay: true } }
      : request)
    return { session: loaded.session, held: loaded.held }
  } catch (err) {
    console.warn(`[acp] resuming session ${resumeId} failed, starting a new one:`, err)
    return null
  }
}

export function createAcpAgentTurnRunner(opts: RunAcpTurnOptions = {}): TurnRunner {
  return async (input) => {
    const launch = opts.launch
    if (!launch?.command?.trim()) {
      throw new Error('ACP agent command not configured')
    }

    const projectRoot =
      opts.resolveProjectPath?.(input.session.projectId) ||
      process.env.SUPERONE_DEFAULT_CWD ||
      process.cwd()
    const cwd =
      input.session.cwd?.trim() ||
      launch.cwd ||
      projectRoot

    const antigravity = isAntigravityAcpAgent(launch.agentId)
    const permissionMode = input.permissionMode as PermissionMode | null | undefined
    const antigravityLaunch = antigravity
      ? prepareAntigravityLaunch({
          args: launch.args ?? [],
          env: launch.env,
          accountId: antigravityAccountId(input.session.apiProviderId),
          permissionMode,
        })
      : null
    const processHandle = spawnAcpProcess(
      {
        ...launch,
        cwd,
        ...(antigravityLaunch ? { args: antigravityLaunch.args, env: antigravityLaunch.env } : {}),
      },
      antigravityLaunch?.spawnOptions,
    )

    try {
      if (input.signal.aborted) throw new Error('ACP turn interrupted')

      let pendingOptions: ReturnType<typeof mapPermissionRequest>['options'] = []
      let agentEventMapper: AcpAgentEventMapper | null = null
      const pendingXaiNotifications: Array<{
        method: string
        params: Record<string, unknown>
      }> = []

      // ClientApp.connect → ClientConnection with `.agent` (ClientContext).
      // Do not call initialize/newSession/prompt on the connection root — those
      // are deprecated ClientSideConnection shapes and are not on ClientConnection.
      let elicitResolve: ((value: { outcome: 'accept' | 'cancel' }) => void) | null = null
      let elicitId: string | undefined
      const pendingInjects: string[] = []
      const handleElicit = async (ctx: { params: unknown }) => {
        const parsed = grokElicitToPendingInteraction(ctx.params)
        if (!parsed || !input.onPermission) return { outcome: 'cancel' as const }
        return new Promise<{ outcome: 'accept' | 'cancel' }>((resolve) => {
          elicitResolve = resolve
          elicitId = parsed.elicitationId
          void input.onPermission!(parsed.interaction).then((decision) => {
            if (elicitResolve !== resolve) return
            elicitResolve = null
            elicitId = undefined
            resolve(formatGrokElicitOutcome(decision === 'allow'))
          }).catch(() => {
            if (elicitResolve !== resolve) return
            elicitResolve = null
            elicitId = undefined
            resolve({ outcome: 'cancel' })
          })
        })
      }
      const handleAskUser = async (ctx: { params: unknown }) => {
        if (!input.onQuestion) return formatGrokAskUserCancelled()
        const raw = ctx.params && typeof ctx.params === 'object' && !Array.isArray(ctx.params)
          ? ctx.params as Record<string, unknown>
          : {}
        const toolCallId = typeof raw.toolCallId === 'string' ? raw.toolCallId
          : typeof raw.tool_call_id === 'string' ? raw.tool_call_id
          : `acp_ask_${Date.now().toString(36)}`
        try {
          const answers = await input.onQuestion({
            interactionId: toolCallId,
            kind: 'question',
            toolUseId: toolCallId,
            input: raw,
            createdAt: Date.now(),
          })
          return formatGrokAskUserAccepted(answers)
        } catch {
          return formatGrokAskUserCancelled()
        }
      }
      const handleExitPlan = async (ctx: { params: unknown }) => {
        if (!input.onPlan) return formatGrokExitPlanCancelled()
        const raw = ctx.params && typeof ctx.params === 'object' && !Array.isArray(ctx.params)
          ? ctx.params as Record<string, unknown>
          : {}
        const toolCallId = typeof raw.toolCallId === 'string' ? raw.toolCallId
          : typeof raw.tool_call_id === 'string' ? raw.tool_call_id
          : `acp_plan_${Date.now().toString(36)}`
        const planContent = typeof raw.planContent === 'string' ? raw.planContent
          : typeof raw.plan_content === 'string' ? raw.plan_content
          : ''
        try {
          const result = await input.onPlan({
            interactionId: toolCallId,
            kind: 'plan',
            toolUseId: toolCallId,
            input: { planContent, ...raw },
            createdAt: Date.now(),
          })
          return formatGrokExitPlanFromDecision(result.decision, result.options)
        } catch {
          return formatGrokExitPlanCancelled()
        }
      }
      let clientBuilder = client({ name: opts.clientName ?? 'superone-node' })
        .onRequest(XAI_MCP_ELICIT, (raw: unknown) => raw, handleElicit)
        .onRequest(`_${XAI_MCP_ELICIT}`, (raw: unknown) => raw, handleElicit)
        .onRequest(XAI_ASK_USER_QUESTION, (raw: unknown) => raw, handleAskUser)
        .onRequest(`_${XAI_ASK_USER_QUESTION}`, (raw: unknown) => raw, handleAskUser)
        .onRequest(XAI_EXIT_PLAN_MODE, (raw: unknown) => raw, handleExitPlan)
        .onRequest(`_${XAI_EXIT_PLAN_MODE}`, (raw: unknown) => raw, handleExitPlan)
        .onRequest(methods.client.session.requestPermission, async (ctx) => {
          // Desktop parity (`handleAntigravityPermissionRequest`): agy asks its
          // questions as permission requests, and its own mode rules auto-allow.
          if (antigravity && isAntigravityUserInputRequest(ctx.params)) {
            const question = extractAntigravityUserInputQuestion(ctx.params)
            if (!question) return { outcome: { outcome: 'cancelled' as const } }
            return makeAntigravityUserInputResponse(ctx.params, await handleAskUser({ params: question }))
          }
          if (antigravity && antigravityPermissionDisposition(permissionMode, ctx.params) === 'allow') {
            const optionId = selectAntigravityAutoApprovedOptionId(ctx.params)
            if (optionId) return { outcome: { outcome: 'selected' as const, optionId } }
          }
          const mapped = mapPermissionRequest(ctx.params, antigravity ? antigravityPermissionRequestOptions : undefined)
          pendingOptions = mapped.options
          if (!input.onPermission) {
            return mapPermissionDecision(pendingOptions, false)
          }
          const decision = await input.onPermission({
            interactionId: mapped.request.requestId,
            kind: 'permission',
            toolName: mapped.request.toolName,
            toolUseId: mapped.request.toolUseId,
            input: mapped.request.input,
            ...(mapped.request.decisionReason ? { decisionReason: mapped.request.decisionReason } : {}),
            ...(mapped.request.blockedPath ? { blockedPath: mapped.request.blockedPath } : {}),
            // A sandbox escape or a PolicyGuardian warning is never granted by mode or tool name.
            ...(antigravity && (isAntigravitySandboxBypassRequest(ctx.params) || extractAntigravitySecurityWarning(ctx.params.options))
              ? { requiresHumanApproval: true }
              : {}),
            createdAt: Date.now(),
          })
          return mapPermissionDecision(pendingOptions, decision === 'allow', false)
        })

      for (const method of XAI_EXT_NOTIFICATION_METHODS) {
        const registeredMethod = method
        clientBuilder = clientBuilder.onNotification(
          registeredMethod,
          parseXaiExtParams,
          async (ctx) => {
            const bare = registeredMethod.replace(/^_/, '')
            if (bare === XAI_MCP_ELICIT_COMPLETE) {
              const done = parseGrokElicitComplete(ctx.params)
              if (done && elicitResolve && (!elicitId || elicitId === done.elicitationId)) {
                elicitResolve({ outcome: 'cancel' })
                elicitResolve = null
                elicitId = undefined
              }
              return
            }
            if (bare === XAI_SCHEDULED_TASK_INJECT_PROMPT) {
              const inject = parseGrokScheduledInject(ctx.params)
              if (inject) {
                pendingInjects.push(formatGrokScheduledTaskPrompt(
                  inject.prompt,
                  inject.taskId,
                  inject.humanSchedule,
                ))
              }
              return
            }
            if (agentEventMapper) {
              agentEventMapper.applyXaiNotification(registeredMethod, ctx.params)
            } else if (input.onAgentEvent) {
              pendingXaiNotifications.push({ method: registeredMethod, params: ctx.params })
            }
          },
        )
      }

      const connection = clientBuilder.connect(processHandle.stream)
      const grok = isGrokAcpLaunch(launch)

      const initResult = await initializeAcpAgent(connection, grok, opts)

      const mcpServers =
        opts.getMcpServers?.(input.session.sessionId) ?? opts.mcpServers ?? []
      const permissionMeta = grok
        ? { ...grokNodePermissionMeta(input.permissionMode), rules: superoneHostContext(input.systemPromptAppend) }
        : null
      const resumed = await resumeNodeAcpSession(connection, {
        resumeId: acpSessionIdFromResume(input.session.providerResume),
        antigravity,
        loadSession: initResult.agentCapabilities?.loadSession === true,
        request: { cwd, mcpServers, ...(permissionMeta ? { _meta: permissionMeta } : {}) },
        grok,
      })
      const active = resumed?.session ?? await connection.agent
        .buildSession({
          cwd,
          mcpServers: mcpServers as never,
          ...(permissionMeta ? { _meta: permissionMeta } : {}),
        })
        .start()
      const sessionId = active.sessionId
      if (!sessionId) throw new Error('ACP session/new did not return sessionId')

      let catalog = modelsFromSessionResult(active.newSessionResponse)
      const model = input.model?.trim()
      if (model && model !== 'default') {
        if (catalog?.configId) {
          const result = await connection.agent.request(methods.agent.session.setConfigOption, {
            sessionId, configId: catalog.configId, value: model,
          })
          catalog = modelsFromSessionResult({
            ...active.newSessionResponse,
            configOptions: result.configOptions,
          }) ?? catalog
        } else {
          await connection.agent.request('session/set_model', { sessionId, modelId: model })
          if (catalog) catalog = { ...catalog, selectedModelId: model }
        }
      }

      let finalText = ''
      const blockId = `acp-${sessionId}`
      agentEventMapper = input.onAgentEvent
        ? createAcpAgentEventMapper({
            messageId: input.messageId ?? blockId,
            emit: input.onAgentEvent,
            cwd,
            // Leaving Grok plan restores the turn's Ask/Auto/Always mode.
            ...(input.permissionMode && input.permissionMode !== 'plan'
              ? { yoloBaseline: input.permissionMode as PermissionMode }
              : {}),
          })
        : null
      agentEventMapper?.start(sessionId)
      if (agentEventMapper) {
        for (const notification of pendingXaiNotifications) {
          agentEventMapper.applyXaiNotification(notification.method, notification.params)
        }
      }
      pendingXaiNotifications.length = 0
      if (catalog) input.onAgentEvent?.({ type: 'acp_models', ...catalog,
        agentId: launch.agentId ?? input.session.acpAgentId ?? undefined, status: 'ready' })
      if (!agentEventMapper) input.onEvent?.({ kind: 'status', status: 'streaming' })
      // Grok reads `_meta.rules` on session/new. Other ACP agents only see the
      // user prompt, so the host block is prepended to a new session's first
      // prompt; a resumed session already has it. A leading slash stays
      // intact: some agents replace the whole first block.
      const prompt = grok || resumed || input.text.trimStart().startsWith('/')
        ? input.text
        : `${superoneHostContext(input.systemPromptAppend)}\n\n${input.text}`
      // session/prompt goes out here: from now the agent may act on the input.
      // Grok's rewind index is this user message. Antigravity has no rewind.
      const checkpointId = input.clientMessageId
      if (checkpointId && grok && !isAntigravityAcpAgent(input.session.acpAgentId)) {
        input.onAgentEvent?.({
          type: 'checkpoint_captured',
          messageId: input.messageId ?? blockId,
          userMessageId: checkpointId,
          checkpointId,
          resumePointId: checkpointId,
        })
      }
      input.onInputAccepted?.()
      const promptPromise = active.prompt(prompt)
      let stopReason = 'end_turn'

      try {
        const deadline = Date.now() + 300_000
        let nextUpdatePromise = resumed?.held ?? active.nextUpdate()
        const promptFailure = promptPromise.then(
          () => new Promise<never>(() => {}),
        )
        while (!input.signal.aborted && Date.now() < deadline) {
          const raced = await Promise.race([
            nextUpdatePromise.then((u) => ({ kind: 'u' as const, u })),
            promptFailure,
            new Promise<{ kind: 'tick' }>((r) => setTimeout(() => r({ kind: 'tick' }), 200)),
          ])
          if (raced.kind === 'tick') continue
          if (raced.u.kind === 'stop') {
            stopReason = String(raced.u.stopReason)
            break
          }
          nextUpdatePromise = active.nextUpdate()
          if (agentEventMapper) {
            const applied = agentEventMapper.apply(
              antigravity ? normalizeAntigravitySessionUpdate(raced.u.update, sessionId) : raced.u.update,
              raced.u.notification._meta,
            )
            if (applied.textDelta) finalText += applied.textDelta
          } else {
            const text = extractAgentTextChunk(raced.u)
            if (text) {
              finalText += text
              input.onDelta(text)
            }
          }
        }

        const promptResult = await promptPromise
        stopReason = String(promptResult.stopReason ?? stopReason)
        if (input.signal.aborted) throw new Error('ACP turn interrupted')
        for (const inject of pendingInjects) {
          if (input.signal.aborted) break
          await active.prompt(inject)
        }
        if (input.signal.aborted) throw new Error('ACP turn interrupted')
        const mapped = mapStopReason(stopReason)
        // One-shot node kills the process after the turn, so the pull must
        // finish before dispose. Desktop keeps the resident session and
        // fire-and-forgets the same RPC.
        const suggestPrompt = shouldFetchGrokSuggestPrompt({
          grok,
          complete: mapped.complete,
          interrupted: mapped.interrupted,
          text: input.text,
        })
          ? fetchGrokSuggestPrompt(
              (method, params) => connection.agent.request(method, params as never),
              { generation: 1, sessionId },
            )
          : null
        agentEventMapper?.complete(stopReason)
        if (!agentEventMapper) input.onEvent?.({ kind: 'status', status: 'idle' })
        if (suggestPrompt) {
          const suggestion = await suggestPrompt
          if (suggestion) {
            (input.onAmbientEvent ?? input.onAgentEvent)?.({ type: 'prompt_suggestion', suggestion })
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        agentEventMapper?.fail(message, input.signal.aborted || /interrupt|cancel|abort/i.test(message))
        throw error
      }

      try {
        active.dispose()
      } catch {
        /* ignore */
      }
      try {
        connection.close()
      } catch {
        /* ignore */
      }

      return {
        finalText,
        providerResume: sessionId ? `acp-session:${sessionId}` : null,
      }
    } finally {
      await processHandle.kill().catch(() => {})
    }
  }
}
