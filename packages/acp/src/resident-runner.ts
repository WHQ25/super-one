/**
 * Node ACP turn runner that keeps one agent process per SuperOne session, on the
 * same driver desktop uses (`createAcpRuntime`). Turns, steer, interrupt and the
 * host's idle reaper all act on that resident runtime.
 */
import { createHash, randomUUID } from 'node:crypto'
import type { AgentEvent, PermissionMode, RewindFilesResult } from '@superone/shared/agent-types'
import { isAntigravityAcpAgent } from '@superone/shared/acp-brand'
import { antigravityAccountId } from '@superone/shared/antigravity-auth'
import { MonitorSessionHold } from '@superone/shared/monitor-session-hold'
import type {
  AmbientInteractionHost,
  PendingInteraction,
  TurnRunner,
} from '@superone/runtime/session'
import {
  createAcpRuntime,
  type AcpRuntime,
  type AcpRuntimeHost,
  type AcpRuntimeOptions,
} from './acp-runtime'
import { describeAcpRequestFailure } from './acp-request-error'
import { rewindPreviewFromPoints, rewindResultFromExecute } from './acp-xai-session-ops'
import type { GrokRewindRequest } from './grok-rewind'
import { antigravityPermissionLaunchProfile } from './antigravity-launch'
import {
  antigravityPermissionRequestOptions,
  extractAntigravitySecurityWarning,
  isAntigravitySandboxBypassRequest,
} from './antigravity-protocol'
import { mapPermissionDecision, mapPermissionRequest } from './permission-map'
import {
  formatGrokAskUserAccepted,
  formatGrokAskUserCancelled,
  formatGrokElicitOutcome,
  formatGrokExitPlanCancelled,
  formatGrokExitPlanFromDecision,
  formatGrokScheduledTaskPrompt,
  grokElicitToPendingInteraction,
} from './xai-elicit'

type TurnInput = Parameters<TurnRunner>[0]
type TurnResult = Awaited<ReturnType<TurnRunner>>

/** The agent a turn runs; null when the harness has no runnable binary. */
export interface ResidentAcpLaunch {
  agentId: string
  command?: string
  args?: string[]
  env?: Record<string, string>
}

export interface ResidentAcpRunnerOptions {
  /** Host services for the runtime a turn opens (one per SuperOne session). */
  createHost: (input: TurnInput) => AcpRuntimeHost
  resolveLaunch: (input: TurnInput) => ResidentAcpLaunch | null
  resolveProjectPath?: (projectId: string) => string | null
  /** In-process agent for tests. */
  streamFactory?: AcpRuntimeOptions['streamFactory']
}

const ACP_SESSION_RESUME_PREFIX = 'acp-session:'

export function acpSessionIdFromResume(providerResume: string | null | undefined): string | null {
  const raw = providerResume?.trim() ?? ''
  if (!raw.startsWith(ACP_SESSION_RESUME_PREFIX)) return null
  return raw.slice(ACP_SESSION_RESUME_PREFIX.length).trim() || null
}

const acpResume = (sessionId: string) => `${ACP_SESSION_RESUME_PREFIX}${sessionId}`

interface TurnSlot {
  input: TurnInput
  /** Assistant message the next events land on; a steer moves it. */
  liveId: string
  /** Ids this prompt owns; after a steer they fold onto `liveId`. */
  promptIds: Set<string>
  sealed: Array<{ id: string; beforeUserId: string }>
  text: Map<string, string>
  split: boolean
  terminal: boolean
}

interface Live {
  sessionId: string
  runtime: AcpRuntime
  host: AcpRuntimeHost
  key: string
  agentId: string
  permissionMode: PermissionMode
  lastUsedAt: number
  turn: TurnSlot | null
  ambientEvent?: (event: AgentEvent) => void
  ambientInteractions?: AmbientInteractionHost
  /** Withdraws prompts raised outside a turn when the runtime goes away. */
  abort: AbortController
  pendingInteractions: number
  selfInterjections: Set<string>
  pendingInjects: string[]
  ambientPrompt: Promise<void> | null
  hold: MonitorSessionHold
}

function launchKey(parts: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function newMessageId(): string {
  return `acp_${randomUUID()}`
}

export type ResidentAcpTurnRunner = TurnRunner & {
  /**
   * Grok rewind on the runtime that holds the session. Null when no runtime
   * does, so a one-shot load cannot race a resident process for the session.
   */
  rewindLive(sessionId: string, promptIndex: number, mode: GrokRewindRequest): Promise<RewindFilesResult> | null
}

export function createResidentAcpTurnRunner(opts: ResidentAcpRunnerOptions): ResidentAcpTurnRunner {
  const pending = new Map<string, Promise<Live>>()
  const active = new Map<string, Live>()

  /** Turn events, or ambient ones when no turn is open. A steer folds the sealed reply's late events onto the live one. */
  /** Desktop's backend holds the same way: a live monitor or background Bash keeps the session `background`. */
  function emit(live: Live, event: AgentEvent, deliver = (next: AgentEvent) => route(live, next)): void {
    live.hold.note(event)
    deliver(live.hold.adjust(event))
    const follow = live.hold.followUp()
    if (follow) deliver(follow)
  }

  /** Session-scoped output (agent wakes, task notifications) goes to the session, never into a turn. */
  function emitAmbient(live: Live, event: AgentEvent): void {
    emit(live, event, (next) => live.ambientEvent?.(next))
  }

  function route(live: Live, event: AgentEvent): void {
    const turn = live.turn
    if (!turn) {
      live.ambientEvent?.(event)
      return
    }
    let routed: AgentEvent | null = event
    if (turn.split) {
      if (event.type === 'message_start') {
        if (event.message.id !== turn.liveId) {
          turn.promptIds.add(event.message.id)
          routed = null
        }
      } else if ('messageId' in event && typeof event.messageId === 'string'
        && event.messageId !== turn.liveId && turn.promptIds.has(event.messageId)) {
        routed = { ...event, messageId: turn.liveId } as AgentEvent
      }
    }
    if (!routed) return
    if (routed.type === 'content_delta' && routed.delta.type === 'text') {
      turn.text.set(routed.messageId, (turn.text.get(routed.messageId) ?? '') + routed.delta.text)
    }
    if ((routed.type === 'message_complete' || routed.type === 'message_interrupted' || routed.type === 'message_error')
      && routed.messageId === turn.liveId) {
      turn.terminal = true
    }
    turn.input.onAgentEvent?.(routed)
  }

  /** Ask the turn's controller, or the session's ambient one between turns. */
  async function ask<T>(
    live: Live,
    pick: (turn: TurnInput | null, ambient: AmbientInteractionHost | undefined) =>
      ((interaction: PendingInteraction) => Promise<T>) | null,
    interaction: PendingInteraction,
  ): Promise<T | null> {
    const waiter = pick(live.turn?.input ?? null, live.turn ? undefined : live.ambientInteractions)
    if (!waiter) return null
    live.pendingInteractions += 1
    try {
      return await waiter(interaction)
    } finally {
      live.pendingInteractions -= 1
    }
  }

  function gates(holder: { live: Live | null }, antigravity: boolean, host: AcpRuntimeHost): Pick<AcpRuntimeOptions,
    'permission' | 'askUserQuestion' | 'exitPlanMode' | 'mcpElicit' | 'scheduledTaskInject'
    | 'onSessionInterjection' | 'onSessionEvent' | 'onPermissionModeResolved' | 'onFolderTrust'> {
    const current = () => {
      if (!holder.live) throw new Error('ACP runtime is not ready')
      return holder.live
    }
    let elicitCancel: (() => void) | null = null
    let elicitId: string | undefined
    return {
      permission: {
        async request(params) {
          const live = current()
          const mapped = mapPermissionRequest(params, antigravity ? antigravityPermissionRequestOptions : undefined)
          const interaction: PendingInteraction = {
            interactionId: mapped.request.requestId,
            kind: 'permission',
            toolName: mapped.request.toolName,
            toolUseId: mapped.request.toolUseId,
            input: mapped.request.input,
            ...(mapped.request.decisionReason ? { decisionReason: mapped.request.decisionReason } : {}),
            ...(mapped.request.blockedPath ? { blockedPath: mapped.request.blockedPath } : {}),
            // A sandbox escape or a PolicyGuardian warning is never granted by mode or tool name.
            ...(antigravity && (isAntigravitySandboxBypassRequest(params) || extractAntigravitySecurityWarning(params.options))
              ? { requiresHumanApproval: true }
              : {}),
            createdAt: Date.now(),
          }
          const decision = await ask(live, (turn, ambient) =>
            turn?.onPermission ?? (ambient ? (i) => ambient.onPermission(i, live.abort.signal) : null), interaction)
          return mapPermissionDecision(mapped.options, decision === 'allow', false)
        },
      },
      askUserQuestion: {
        async request(params) {
          const live = current()
          const raw = params as unknown as Record<string, unknown>
          const toolCallId = typeof raw.toolCallId === 'string' ? raw.toolCallId
            : typeof raw.tool_call_id === 'string' ? raw.tool_call_id
            : `acp_ask_${Date.now().toString(36)}`
          try {
            const answers = await ask(live, (turn, ambient) =>
              turn?.onQuestion ?? (ambient ? (i) => ambient.onQuestion(i, live.abort.signal) : null), {
              interactionId: toolCallId,
              kind: 'question',
              toolUseId: toolCallId,
              input: raw,
              createdAt: Date.now(),
            })
            return answers === null ? formatGrokAskUserCancelled() : formatGrokAskUserAccepted(answers)
          } catch {
            return formatGrokAskUserCancelled()
          }
        },
      },
      exitPlanMode: {
        async request(params) {
          const live = current()
          const raw = params as unknown as Record<string, unknown>
          const toolCallId = typeof raw.toolCallId === 'string' ? raw.toolCallId
            : typeof raw.tool_call_id === 'string' ? raw.tool_call_id
            : `acp_plan_${Date.now().toString(36)}`
          const planContent = typeof raw.planContent === 'string' ? raw.planContent
            : typeof raw.plan_content === 'string' ? raw.plan_content
            : ''
          try {
            const result = await ask(live, (turn, ambient) =>
              turn?.onPlan ?? (ambient ? (i) => ambient.onPlan(i, live.abort.signal) : null), {
              interactionId: toolCallId,
              kind: 'plan',
              toolUseId: toolCallId,
              input: { planContent, ...raw },
              createdAt: Date.now(),
            })
            return result ? formatGrokExitPlanFromDecision(result.decision, result.options) : formatGrokExitPlanCancelled()
          } catch {
            return formatGrokExitPlanCancelled()
          }
        },
      },
      mcpElicit: {
        async request(params) {
          const live = current()
          const parsed = grokElicitToPendingInteraction(params)
          if (!parsed) return formatGrokElicitOutcome(false)
          elicitCancel?.()
          const withdrawn = new AbortController()
          const cancelled = new Promise<'deny'>((resolve) => {
            elicitCancel = () => { withdrawn.abort(); resolve('deny') }
          })
          elicitId = parsed.elicitationId
          const signal = AbortSignal.any([live.abort.signal, withdrawn.signal])
          try {
            const decision = await Promise.race([
              ask(live, (turn, ambient) =>
                turn?.onPermission ?? (ambient ? (i) => ambient.onPermission(i, signal) : null), parsed.interaction),
              cancelled,
            ])
            return formatGrokElicitOutcome(decision === 'allow' && !withdrawn.signal.aborted)
          } catch {
            return formatGrokElicitOutcome(false)
          } finally {
            elicitCancel = null
            elicitId = undefined
          }
        },
        complete(payload) {
          if (!elicitId || elicitId === payload.elicitationId) elicitCancel?.()
        },
      },
      scheduledTaskInject: {
        request(payload) {
          const prompt = payload.prompt.trim()
          if (!prompt) return
          const live = current()
          live.pendingInjects.push(formatGrokScheduledTaskPrompt(prompt, payload.taskId, payload.humanSchedule))
          if (!live.turn) void flushInjects(live, host)
        },
      },
      onSessionInterjection(payload) {
        const live = current()
        if (payload.interjectionId && live.selfInterjections.delete(payload.interjectionId)) return
        emit(live, {
          type: 'user_message_appended',
          message: {
            id: payload.interjectionId ?? `interject_${randomUUID()}`,
            role: 'user',
            status: 'complete',
            content: [{ type: 'text', text: payload.text }],
            createdAt: new Date().toISOString(),
            providerId: 'local',
          },
        })
      },
      onSessionEvent(event) {
        const live = holder.live
        if (live) emitAmbient(live, event)
      },
      onPermissionModeResolved(mode) {
        const live = holder.live
        if (!live) return
        live.permissionMode = mode
        emit(live, { type: 'agent_setting_change', patch: { permissionMode: mode } })
      },
      // Adding the project or choosing the cwd is the trust decision, as on desktop.
      onFolderTrust: async () => 'trust',
    }
  }

  /** Grok scheduled tasks frame a prompt the host must send; between turns it runs as agent-initiated output. */
  async function flushInjects(live: Live, host: AcpRuntimeHost): Promise<void> {
    if (live.ambientPrompt || live.turn) return
    const run = async () => {
      while (!live.turn && live.pendingInjects.length > 0 && active.get(live.sessionId) === live) {
        const text = live.pendingInjects.shift()!
        const messageId = newMessageId()
        const publish = (event: AgentEvent) => emitAmbient(live, event)
        publish({
          type: 'message_start',
          message: { id: messageId, role: 'assistant', status: 'streaming', content: [], createdAt: new Date().toISOString(), providerId: 'acp' },
        })
        try {
          await live.runtime.prompt(text, messageId, publish)
        } catch (err) {
          host.log.warn('[acp-resident] scheduled task prompt failed:', err)
        }
      }
    }
    live.ambientPrompt = run().finally(() => { live.ambientPrompt = null })
    await live.ambientPrompt
  }

  async function open(input: TurnInput, host: AcpRuntimeHost, launch: ResidentAcpLaunch, cwd: string, key: string): Promise<Live> {
    const holder: { live: Live | null } = { live: null }
    const antigravity = isAntigravityAcpAgent(launch.agentId)
    const permissionMode = (input.permissionMode ?? 'default') as PermissionMode
    const runtime = await createAcpRuntime({
      host,
      launch: {
        agentId: launch.agentId,
        command: launch.command,
        args: launch.args,
        env: { ...launch.env, ...(input.sessionDir ? { SUPERONE_SESSION_DIR: input.sessionDir } : {}) },
        cwd,
        defaultCwd: cwd,
        ...(antigravity ? { accountId: antigravityAccountId(input.session.apiProviderId) ?? undefined } : {}),
      },
      superoneSessionId: input.session.sessionId,
      permissionMode,
      resumeSessionId: acpSessionIdFromResume(input.session.providerResume) ?? undefined,
      systemPromptAppend: input.systemPromptAppend,
      additionalRoots: input.additionalDirectories,
      signal: input.signal,
      ...(opts.streamFactory ? { streamFactory: opts.streamFactory } : {}),
      ...gates(holder, antigravity, host),
      onModelConfig: (config) => {
        const live = holder.live
        if (live) emit(live, { type: 'acp_models', ...config, agentId: launch.agentId, status: 'ready' })
      },
    })
    const live: Live = {
      sessionId: input.session.sessionId,
      runtime,
      host,
      key,
      agentId: launch.agentId,
      permissionMode,
      lastUsedAt: Date.now(),
      turn: null,
      abort: new AbortController(),
      pendingInteractions: 0,
      selfInterjections: new Set(),
      pendingInjects: [],
      ambientPrompt: null,
      hold: new MonitorSessionHold(),
    }
    holder.live = live
    active.set(live.sessionId, live)
    return live
  }

  async function release(sessionId: string): Promise<void> {
    const entry = pending.get(sessionId)
    pending.delete(sessionId)
    const live = await entry?.catch(() => null)
    if (!live) return
    if (active.get(sessionId) === live) active.delete(sessionId)
    live.abort.abort()
    await live.runtime.close().catch((err) => live.host.log.warn('[acp-resident] close failed:', err))
  }

  async function ensureLive(input: TurnInput, host: AcpRuntimeHost, launch: ResidentAcpLaunch, cwd: string, key: string): Promise<Live> {
    const id = input.session.sessionId
    const existing = active.get(id)
    if (existing && existing.runtime.isClosed()) {
      // The agent exited between turns; the next one resumes its session.
      existing.host.log.warn('[acp-resident] agent process for %s exited; starting a new one', id)
      await release(id)
    } else if (existing && existing.key !== key) {
      if (existing.turn || existing.ambientPrompt || existing.runtime.isPromptActive?.()) {
        throw new Error('Wait for the ACP agent to become idle before changing its launch configuration')
      }
      await release(id)
    }
    let entry = pending.get(id)
    if (!entry) {
      entry = open(input, host, launch, cwd, key)
      pending.set(id, entry)
    }
    return entry.catch((err) => {
      if (pending.get(id) === entry) pending.delete(id)
      throw err
    })
  }

  async function applyModel(runtime: AcpRuntime, model: string | null | undefined): Promise<void> {
    const target = model?.trim()
    if (!target || target === 'default') return
    const config = runtime.getModelConfig()
    if (config?.selectedModelId === target) return
    if (config?.configId) await runtime.setConfigOption(config.configId, target)
    else await runtime.setModel(target)
  }

  const runner = (async (input: TurnInput): Promise<TurnResult> => {
    const launch = opts.resolveLaunch(input)
    if (!launch || (!launch.command?.trim() && !opts.streamFactory)) {
      throw new Error('ACP agent command not configured')
    }
    if (input.signal.aborted) throw new Error('ACP turn interrupted')
    const cwd = input.session.cwd?.trim()
      || opts.resolveProjectPath?.(input.session.projectId)
      || process.env.SUPERONE_DEFAULT_CWD
      || process.cwd()
    const antigravity = isAntigravityAcpAgent(launch.agentId)
    const mode = (input.permissionMode ?? 'default') as PermissionMode
    const host = opts.createHost(input)
    const key = launchKey({
      cwd,
      agentId: launch.agentId,
      command: launch.command,
      args: launch.args,
      env: launch.env,
      account: antigravity ? input.session.apiProviderId ?? null : null,
      append: input.systemPromptAppend ?? null,
      roots: input.additionalDirectories ?? [],
      // Session MCP servers are fixed at session/new; a bot's MCP change needs a new session.
      mcp: host.mcp.withSessionServers([], input.session.sessionId, cwd),
      // agy takes its permission sandbox as launch flags; a profile change needs a new process.
      profile: antigravity ? antigravityPermissionLaunchProfile(mode) : null,
    })
    const live = await ensureLive(input, host, launch, cwd, key)
    if (live.turn) throw new Error('ACP session already has an active turn')
    live.lastUsedAt = Date.now()
    live.ambientEvent = input.onAmbientEvent
    live.ambientInteractions = input.ambientInteractions
    const { runtime } = live
    if (mode !== live.permissionMode) {
      await runtime.setPermissionMode(mode)
      live.permissionMode = mode
    }
    await applyModel(runtime, input.model)

    const messageId = input.messageId ?? newMessageId()
    const turn: TurnSlot = {
      input,
      liveId: messageId,
      promptIds: new Set([messageId]),
      sealed: [],
      text: new Map(),
      split: false,
      terminal: false,
    }
    live.turn = turn
    const cancel = () => { void runtime.cancel().catch(() => {}) }
    input.signal.addEventListener('abort', cancel, { once: true })
    try {
      emit(live, {
        type: 'message_start',
        message: { id: messageId, role: 'assistant', status: 'streaming', content: [], createdAt: new Date().toISOString(), providerId: 'acp' },
      })
      emit(live, { type: 'status_change', status: 'streaming' })
      const models = runtime.getModelConfig()
      if (models) emit(live, { type: 'acp_models', ...models, agentId: launch.agentId, status: 'ready' })
      // Grok's rewind index is this user message. Antigravity has no rewind.
      if (input.clientMessageId && !antigravity) {
        emit(live, {
          type: 'checkpoint_captured',
          messageId,
          userMessageId: input.clientMessageId,
          checkpointId: input.clientMessageId,
          resumePointId: input.clientMessageId,
        })
      }
      input.onProviderResume?.(acpResume(runtime.sessionId))
      const images = input.images?.map((image, index) => ({
        ...image,
        id: image.id ?? `attachment-${index}`,
        name: image.name ?? 'Attachment',
        path: image.originalPath ?? '',
      }))
      try {
        await runtime.prompt(input.text, messageId, (event) => emit(live, event), images, {
          onInputAccepted: input.onInputAccepted,
        })
      } catch (err) {
        if (!turn.terminal && !input.signal.aborted) {
          const errorInfo = describeAcpRequestFailure(err)
          emit(live, { type: 'message_error', messageId: turn.liveId, error: errorInfo.raw, errorInfo })
          emit(live, { type: 'status_change', status: 'error' })
        }
        if (!input.signal.aborted) throw err
      }
      if (input.signal.aborted) {
        if (!turn.terminal) {
          emit(live, { type: 'message_interrupted', messageId: turn.liveId })
          emit(live, { type: 'status_change', status: 'idle' })
        }
        throw new Error('ACP turn interrupted')
      }
      const ids = [...turn.sealed.map((segment) => segment.id), turn.liveId]
      const finalText = ids.map((id) => turn.text.get(id) ?? '').join('')
      return {
        finalText,
        providerResume: acpResume(runtime.sessionId),
        ...(turn.sealed.length
          ? {
              assistantSegments: [...turn.sealed, { id: turn.liveId }].map((segment) => ({
                ...segment,
                text: turn.text.get(segment.id) ?? '',
              })),
            }
          : {}),
      } satisfies TurnResult
    } finally {
      input.signal.removeEventListener('abort', cancel)
      live.turn = null
      live.lastUsedAt = Date.now()
      if (live.pendingInjects.length) void flushInjects(live, live.host)
    }
  }) as ResidentAcpTurnRunner

  runner.rewindLive = (sessionId, promptIndex, mode) => {
    const live = active.get(sessionId)
    if (!live || live.runtime.isClosed()) return null
    if (live.turn || live.runtime.isPromptActive?.()) {
      return Promise.resolve({ canRewind: false, supportsCodeOnly: true, error: 'Wait for Grok to finish before rewinding' })
    }
    live.lastUsedAt = Date.now()
    const rewind = mode === 'preview'
      ? live.runtime.rewindPoints().then((points) => rewindPreviewFromPoints(points, promptIndex))
      : live.runtime.rewindExecute({ targetPromptIndex: promptIndex, mode, force: true }).then(rewindResultFromExecute)
    return rewind.catch((err: unknown) => ({
      canRewind: false,
      supportsCodeOnly: true,
      error: err instanceof Error ? err.message : String(err),
    }))
  }

  runner.steer = async (session, input, delivery) => {
    const live = active.get(session.sessionId)
    const turn = live?.turn
    if (!live || !turn) throw new Error('Queued input can only steer an active ACP turn')
    delivery.assertControl()
    live.selfInterjections.add(input.clientMessageId)
    const images = input.images?.map((image, index) => ({
      ...image,
      id: image.id ?? `attachment-${index}`,
      name: image.name ?? 'Attachment',
      path: image.originalPath ?? '',
    }))
    try {
      delivery.onInputAccepted()
      await live.runtime.interject(input.text, input.clientMessageId, images)
    } catch (err) {
      live.selfInterjections.delete(input.clientMessageId)
      throw err
    }
    if (live.turn !== turn) {
      delivery.onConsumed()
      return
    }
    // The steered message sits between the sealed reply and its continuation.
    const sealedId = turn.liveId
    const nextId = newMessageId()
    // Straight to the turn: it is not the live reply's terminal event.
    turn.input.onAgentEvent?.({ type: 'message_complete', messageId: sealedId, metadata: { queuedTurnCount: 1 } })
    turn.sealed.push({ id: sealedId, beforeUserId: input.clientMessageId })
    turn.promptIds.add(sealedId)
    turn.promptIds.add(nextId)
    turn.liveId = nextId
    turn.split = true
    delivery.onConsumed()
    emit(live, {
      type: 'message_start',
      message: { id: nextId, role: 'assistant', status: 'streaming', content: [], createdAt: new Date().toISOString(), providerId: 'acp' },
    })
    emit(live, { type: 'status_change', status: 'streaming' })
  }

  runner.interruptSession = async (sessionId) => {
    const live = active.get(sessionId)
    if (!live || live.turn) return
    live.pendingInjects.length = 0
    if (live.runtime.isPromptActive?.()) await live.runtime.cancel().catch(() => {})
  }

  runner.disposeSession = (sessionId) => release(sessionId)

  runner.disposeAll = async () => {
    await Promise.all([...new Set([...pending.keys(), ...active.keys()])].map((id) => release(id)))
  }

  runner.listActiveRuntimes = () =>
    [...active.values()].map((live) => ({
      sessionId: live.sessionId,
      lastActivityAt: live.lastUsedAt,
      busy: Boolean(
        live.turn
        || live.ambientPrompt
        || live.pendingInteractions > 0
        || live.runtime.isPromptActive?.()
        || live.runtime.hasActiveBackgroundWork?.(),
      ),
    }))

  return runner
}
