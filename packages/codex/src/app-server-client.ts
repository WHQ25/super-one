import { CODEX_NATIVE_APPROVAL_METHODS, codexNativeApprovalResult } from './native-approval'
import { claimCodexServerRequest, finishCodexServerRequest, resolveCodexServerRequest, resolveCodexTurnRequests, cancelCodexServerRequests } from './server-request-lifecycle'
import { isCodexReviewWorkerTurn, readCodexTurnProvenance } from './protocol-v162'
import { MCP_APPS_EXTENSION } from '@superone/shared/mcp-apps'
import { CODEX_CLIENT_EXTENSIONS } from './client-extensions'
import {
  CodexAppServerInitError,
  JsonRpcError,
  openCodexAppServerTransport,
  type AppServerConnection,
  type AppServerNotification,
  type CodexAppServerTransport,
} from './app-server-transport'
import type { AttachmentCodexInput } from '@superone/runtime/session/attachment-turn'
import { superoneSystemPrompt } from '@superone/shared/superone-system-prompt'
import {
  approvalDenyResult,
  elicitationCancelResult,
  isCodexUserVerificationElicitation,
  isKnownCodexServerRequest,
  JSON_RPC_METHOD_NOT_FOUND,
} from './server-request'
/**
 * Remote-node Codex App Server client on the shared transport
 * (`app-server-transport.ts`).
 *
 * Lifecycle for one turn:
 * - spawn codex binary: `app-server --listen stdio://`
 * - initialize / initialized
 * - thread/start or thread/resume
 * - turn/start → wait for matching turn/completed (not the turn/start RPC alone)
 * - stream item/agentMessage/delta while the turn runs
 * - route elicitation to the host; deny other unsupported approval requests
 *
 * Errors returned to callers are redacted; raw stderr is never the public message.
 */

import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { buildSafeEnv } from '@superone/runtime/spawn-env'
import { redactHarnessDiagnosticText } from '@superone/shared/environment'
import type { AgentEvent } from '@superone/shared/agent-types'
import { resolveCodexPermissionProfile } from './permission-profile'
import { buildCodexSandboxPolicy } from './sandbox-policy'
import {
  createCodexAgentEventMapper,
  deriveCodexFinalResponse,
} from './agent-event-mapper'

export type CodexSpawnFn = (
  command: string,
  args: string[],
  options: {
    env: NodeJS.ProcessEnv
    stdio: ['pipe', 'pipe', 'pipe']
    windowsHide: boolean
  },
) => ChildProcessWithoutNullStreams

export interface CodexAppServerClientOptions {
  binaryPath: string
  env?: NodeJS.ProcessEnv
  cliArgs?: string[]
  spawnFn?: CodexSpawnFn
  signal?: AbortSignal
  clientVersion?: string
  /** Persistent observer; true consumes ambient output outside a turn's queue. */
  onNotification?: (notification: { method: string; params: Record<string, unknown> }) => boolean
  /** User-waiting requests run independently; replies and notifications stay ordered. */
  onServerRequest?: (
    request: { id: string | number; method: string; params: Record<string, unknown> },
    signal: AbortSignal,
  ) => Promise<Record<string, unknown> | undefined>
  /** Native command/file approval handler; only capable hosts opt into managed human checkpoints. */
  onNativeApproval?: CodexAppServerClientOptions['onServerRequest']
  /** Kill escalation timeout after SIGTERM (ms). Default 2000. */
  killTimeoutMs?: number
}

export interface CodexAppServerHandle {
  request(
    method: string,
    params?: Record<string, unknown>,
    options?: { signal?: AbortSignal, timeoutMs?: number },
  ): Promise<Record<string, unknown>>
  notify(method: string, params?: Record<string, unknown>): Promise<void>
  /** Await next server notification; null means an idle poll, connection closure rejects. */
  nextNotification(timeoutMs?: number): Promise<{ method: string; params: Record<string, unknown> } | null>
  /** Cumulative user-input wait time for diagnostics. */
  getUserInputWaitMs?(): number
  /** Key of this connection's MCP Apps catalog cache, which the transport invalidates. */
  readonly catalogKey: object
  close(): Promise<void>
  /** Redacted stderr snippet for logs only — not for client-facing errors. */
  getStderrRedacted(): string
}

const MAX_STDERR_CHARS = 8_000

/** Errors leave the node for remote controllers: redact them, keeping JSON-RPC codes. */
function publicError(err: unknown, headline = 'Codex app-server request failed'): Error {
  if (err instanceof JsonRpcError) return new JsonRpcError(err.code, redactHarnessDiagnosticText(err.message).slice(0, 300))
  return safePublicError(err instanceof Error ? err.message : headline, err)
}

export async function openCodexAppServer(
  opts: CodexAppServerClientOptions,
): Promise<CodexAppServerHandle> {
  if (opts.signal?.aborted) {
    throw new Error('Codex app-server launch interrupted')
  }
  if (!opts.binaryPath || !existsSync(opts.binaryPath)) {
    throw new Error(`Codex binary not found: ${opts.binaryPath || '(empty)'}`)
  }

  const spawnFn = opts.spawnFn ?? defaultSpawn
  // buildSafeEnv merges loopback into NO_PROXY so system HTTP proxies
  // (Clash/Mihomo, etc.) do not intercept SuperOne MCP at 127.0.0.1.
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(buildSafeEnv(opts.env))) if (value !== undefined) env[key] = value
  type Note = { method: string; params: Record<string, unknown> }
  const notificationQueue: Note[] = []
  const notificationWaiters: Array<{
    resolve: (n: Note | null) => void
    reject: (err: Error) => void
    timer: ReturnType<typeof setTimeout>
  }> = []
  let closed = false
  let readError: Error | null = null
  const serverRequests = {}
  const inboundAbort = new AbortController()
  const inbound = new Set<string | number>()

  const failAll = (err: Error) => {
    cancelCodexServerRequests(serverRequests)
    inboundAbort.abort()
    // Reject notification waiters with the connection error so turn loops do not hot-poll.
    while (notificationWaiters.length) {
      const w = notificationWaiters.shift()!
      clearTimeout(w.timer)
      w.reject(err)
    }
  }

  const handleServerRequest = (connection: AppServerConnection, id: string | number, method: string, params: Record<string, unknown>) => {
    const answer = (result: Record<string, unknown>) => {
      void connection.respond(id, result).catch(() => { /* connection closed */ })
    }
    const nativeApproval = CODEX_NATIVE_APPROVAL_METHODS.has(method)
    const handler = nativeApproval ? opts.onNativeApproval
      : method === 'mcpServer/elicitation/request' && !isCodexUserVerificationElicitation(params) ? opts.onServerRequest : undefined
    if (handler) {
      const tracked = claimCodexServerRequest(serverRequests, id, params)
      if (!tracked || inbound.has(id)) return
      const requestSignal = AbortSignal.any([inboundAbort.signal, tracked.controller.signal])
      inbound.add(id)
      connection.beginUserInput?.(id, params.threadId)
      // Do not block the reader on user input: native tools can emit notifications
      // and RPC replies while a form is pending.
      void (async () => {
        let result: Record<string, unknown> = nativeApproval ? { decision: 'cancel' } : elicitationCancelResult()
        try {
          result = await handler({ id, method, params }, requestSignal)
            ?? (nativeApproval ? { decision: 'decline' } : { action: 'decline', content: null, _meta: null })
        } catch { /* cancelled/failed host request */ }
        try {
          if (nativeApproval) result = codexNativeApprovalResult(params, result)
          if (!closed && !requestSignal.aborted) await connection.respond(id, result)
        } catch { /* connection closed */ }
        finally { inbound.delete(id); connection.endUserInput?.(id); finishCodexServerRequest(serverRequests, id, tracked) }
      })()
      return
    }
    if (method === 'mcpServer/elicitation/request' && isCodexUserVerificationElicitation(params)) answer(elicitationCancelResult())
    else if (method === 'mcpServer/elicitation/request') answer({ action: 'decline', content: null, _meta: null })
    else if (nativeApproval) answer({ decision: 'decline' })
    else if (isKnownCodexServerRequest(method)) answer(approvalDenyResult())
    else void connection.respondError(id, JSON_RPC_METHOD_NOT_FOUND, 'Method not found').catch(() => { /* connection closed */ })
  }

  const deliver = (n: AppServerNotification) => {
    if (n.method === 'turn/completed') resolveCodexTurnRequests(serverRequests, n.params)
    if (n.method === 'serverRequest/resolved') resolveCodexServerRequest(serverRequests, n.params)
    const note = { method: n.method, params: n.params }
    try {
      if (opts.onNotification?.(note)) return
    } catch { /* A host observer must not stop the ordered protocol reader. */ }
    const waiter = notificationWaiters.shift()
    if (waiter) {
      clearTimeout(waiter.timer)
      waiter.resolve(note)
      return
    }
    notificationQueue.push(note)
  }

  let child: ChildProcess | null = null
  let transport: CodexAppServerTransport
  try {
    transport = await openCodexAppServerTransport({
      binaryPath: opts.binaryPath,
      args: opts.cliArgs ?? [],
      env,
      spawn: (command, args, options) => {
        child = spawnFn(command, args, { env: options.env, stdio: options.stdio, windowsHide: options.windowsHide })
        return child
      },
      initializeParams: {
        clientInfo: {
          name: 'superone-node',
          title: 'SuperOne Node',
          version: opts.clientVersion ?? '0.0.0',
        },
        capabilities: {
          experimentalApi: true,
          ...(opts.onNativeApproval ? { requiredHumanApproval: true } : {}),
          extensions: opts.onServerRequest ? CODEX_CLIENT_EXTENSIONS : MCP_APPS_EXTENSION,
          // requestAttestation stays omitted (default false). Do not implement
          // inbound attestation/generate this round; unknown inbound methods
          // receive JSON-RPC -32601.
        },
      },
      stderrLimit: MAX_STDERR_CHARS,
    })
  } catch (err) {
    throw safePublicError(err instanceof CodexAppServerInitError ? err.message : 'Codex app-server launch failed', err)
  }
  const { connection } = transport

  // The only reader of the transport: server requests are answered between
  // turns too, so no turn loop may pull from the transport directly.
  void (async () => {
    try {
      while (true) {
        const n = await connection.nextNotification()
        if (n.requestIdRaw !== undefined) handleServerRequest(connection, n.requestIdRaw, n.method, n.params)
        else deliver(n)
      }
    } catch (err) {
      if (closed) return
      readError = publicError(err, 'Codex app-server read failed')
      failAll(readError)
    }
  })()

  /** Bounded until the node shows the writer handoff to the user (plan step 3). */
  const killAfterGrace = () => new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = () => { clearTimeout(timer); resolve() }
    void transport.exited.then(done)
    timer = setTimeout(() => {
      try { child?.kill('SIGKILL') } catch { /* already gone */ }
      timer = setTimeout(done, 500)
    }, opts.killTimeoutMs ?? 2_000)
  })

  const onAbort = () => {
    void transport.close().then(killAfterGrace)
  }
  opts.signal?.addEventListener('abort', onAbort)

  const close = async () => {
    if (closed) return
    closed = true
    cancelCodexServerRequests(serverRequests)
    inboundAbort.abort()
    opts.signal?.removeEventListener('abort', onAbort)
    await transport.close()
    await killAfterGrace()
    // Intentionally do not failAll with "closed" if already exited with an error.
    if (!readError) failAll(new Error('Codex app-server closed'))
  }

  const nextNotification = (timeoutMs = 30_000) =>
    new Promise<Note | null>((resolve, reject) => {
      if (notificationQueue.length) {
        resolve(notificationQueue.shift()!)
        return
      }
      if (readError) {
        reject(readError)
        return
      }
      if (closed) {
        reject(new Error('Codex app-server closed'))
        return
      }
      const timer = setTimeout(() => {
        const idx = notificationWaiters.findIndex((w) => w.timer === timer)
        if (idx >= 0) notificationWaiters.splice(idx, 1)
        // Idle timeout — only "no notification yet", not connection death.
        if (readError) reject(readError)
        else resolve(null)
      }, timeoutMs)
      notificationWaiters.push({ resolve, reject, timer })
    })

  return {
    request: async (method, params, options) => {
      if (closed) throw new Error('Codex app-server connection closed')
      if (opts.signal?.aborted) throw new Error('Codex request interrupted')
      try {
        return await connection.request(method, params, options)
      } catch (err) {
        throw publicError(err)
      }
    },
    notify: async (method, params) => {
      if (closed) throw new Error('Codex app-server connection closed')
      try {
        await connection.notify(method, params)
      } catch (err) {
        throw publicError(err)
      }
    },
    nextNotification,
    getUserInputWaitMs: () => transport.getUserInputWaitMs(),
    catalogKey: connection,
    close,
    getStderrRedacted: () => redactHarnessDiagnosticText(transport.getStderr().slice(-500)),
  }
}

/** Codex app-server turn kinds (desktop `run|steer|review|compact` parity). */
export type CodexTurnKind = 'run' | 'steer' | 'review' | 'compact'

export interface CodexAppServerTurnResult {
  finalText: string
  threadId: string | null
  /** Active turn id from turn/start (for subsequent steer). */
  turnId?: string | null
  /**
   * True when this call was a fire-and-forget steer into an in-flight turn.
   * Callers should not append an assistant transcript block.
   */
  skipAssistantTranscript?: boolean
}

/**
 * Ensure a thread exists on the open client (start or resume).
 * Does not start a turn.
 */
export async function ensureCodexThread(opts: {
  client: CodexAppServerHandle
  cwd: string
  threadId?: string | null
  threadConfig?: Record<string, unknown>
  /** Codex permission preset. Unset uses the desktop default (`auto-review`). */
  permissionPreset?: string | null
  signal?: AbortSignal
  /** Start and resume results, including collaborationMode when the server sends it. */
  onResolved?: (result: Record<string, unknown>) => void
}): Promise<string> {
  if (opts.signal?.aborted) throw new Error('Codex turn interrupted')
  const profile = resolveCodexPermissionProfile(opts.permissionPreset)
  const configPayload = { config: {
    ...opts.threadConfig,
    developer_instructions: superoneSystemPrompt(
      typeof opts.threadConfig?.developer_instructions === 'string' ? opts.threadConfig.developer_instructions : undefined,
    ),
  } }
  let threadId = opts.threadId ?? null

  if (threadId) {
    const resumed = await opts.client.request('thread/resume', {
      threadId,
      cwd: opts.cwd,
      approvalPolicy: profile.approvalPolicy,
      approvalsReviewer: profile.approvalsReviewer,
      sandbox: profile.sandboxMode,
      ...configPayload,
    })
    opts.onResolved?.(resumed)
    const thread = asRecord(resumed.thread)
    threadId = readString(thread?.id) ?? readString(resumed.id) ?? threadId
  } else {
    const started = await opts.client.request('thread/start', {
      cwd: opts.cwd,
      approvalPolicy: profile.approvalPolicy,
      approvalsReviewer: profile.approvalsReviewer,
      sandbox: profile.sandboxMode,
      ...configPayload,
    })
    opts.onResolved?.(started)
    const thread = asRecord(started.thread)
    threadId = readString(thread?.id) ?? readString(started.id)
  }
  if (!threadId) {
    throw new Error('thread/start did not return a thread id')
  }
  return threadId
}

/**
 * Fire-and-forget steer into an active turn (desktop `turn/steer` parity).
 * Does not wait for turn/completed — the original turn continues streaming.
 */
export async function steerCodexAppServerTurn(opts: {
  client: CodexAppServerHandle
  threadId: string
  prompt: string
  input?: AttachmentCodexInput[]
  expectedTurnId?: string | null
  signal?: AbortSignal
  /** Called just before the input is sent (see `TurnRunner` `onInputAccepted`). */
  onInputAccepted?: () => void
  /** Called as soon as app-server acknowledges the steer, while the turn is still streaming. */
  onSteered?: () => void
}): Promise<CodexAppServerTurnResult> {
  if (opts.signal?.aborted) throw new Error('Codex turn interrupted')
  opts.onInputAccepted?.()
  await opts.client.request('turn/steer', {
    threadId: opts.threadId,
    input: opts.input ?? [{ type: 'text', text: opts.prompt }],
    ...(opts.expectedTurnId ? { expectedTurnId: opts.expectedTurnId } : {}),
  })
  opts.onSteered?.()
  return {
    finalText: '',
    threadId: opts.threadId,
    turnId: opts.expectedTurnId ?? null,
    skipAssistantTranscript: true,
  }
}

/**
 * Run one agent turn against an open client.
 * Waits for turn/completed matching the turn id from turn/start
 * (except turnKind=steer, which is fire-and-forget).
 */
export async function runCodexAppServerTurn(opts: {
  client: CodexAppServerHandle
  prompt: string
  input?: AttachmentCodexInput[]
  cwd: string
  additionalDirectories?: string[]
  threadId?: string | null
  model?: string
  /** Codex model reasoning effort (desktop parity). */
  reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra'
  /**
   * Turn kind: run (default), steer, review, compact.
   * steer requires an existing thread + expectedTurnId when possible.
   */
  turnKind?: CodexTurnKind
  /** Genuine provider identities; ignored by steer/review/compact. */
  parentTurnId?: string
  rootTurnId?: string
  /** Desktop collaborationMode payload (object or mode string). */
  collaborationMode?: Record<string, unknown> | string | null
  /** review/start target (uncommitted / branch / commit). */
  reviewTarget?: unknown
  /** Active turn id for steer (from a prior turn/start). */
  expectedTurnId?: string | null
  /**
   * When true, skip thread/start|resume (caller already ensured the thread on
   * a long-lived connection). threadId must be set.
   */
  skipThreadSetup?: boolean
  /** Lossless App Server -> AgentEvent path. Takes precedence over onDelta. */
  onAgentEvent?: (event: AgentEvent) => void
  /** Stable assistant message id used by AgentEvents for this turn. */
  messageId?: string
  /** Legacy text-only stream used when onAgentEvent is absent. */
  onDelta?: (text: string) => void
  signal: AbortSignal
  /**
   * Optional Codex thread config (e.g. `{ mcp_servers: { superone: {...} } }`).
   * Applied on both thread/start and thread/resume so SuperOne MCP attaches every turn.
   */
  threadConfig?: Record<string, unknown>
  /** Codex permission preset. Unset uses the desktop default (`auto-review`). */
  permissionPreset?: string | null
  /**
   * Called just before the request that submits the input (turn/start,
   * turn/steer, review/start, thread/compact/start): from then Codex may act
   * on it even if the response is lost. Thread setup failures come before it.
   */
  onInputAccepted?: () => void
}): Promise<CodexAppServerTurnResult> {
  const turnKind: CodexTurnKind = opts.turnKind ?? 'run'
  let threadId = opts.threadId ?? null

  // Steer injects into an in-flight turn: never thread/resume by default when
  // the caller already has a threadId (long-lived app-server). Explicit
  // skipThreadSetup: false restores the old resume-before-steer behavior.
  const skipSetup =
    opts.skipThreadSetup === true ||
    (turnKind === 'steer' && Boolean(threadId) && opts.skipThreadSetup !== false)

  if (!skipSetup) {
    threadId = await ensureCodexThread({
      client: opts.client,
      cwd: opts.cwd,
      threadId,
      threadConfig: opts.threadConfig,
      permissionPreset: opts.permissionPreset,
      signal: opts.signal,
    })
  } else if (!threadId) {
    throw new Error('skipThreadSetup requires threadId')
  }

  if (opts.signal.aborted) throw new Error('Codex turn interrupted')

  if (turnKind === 'steer') {
    return steerCodexAppServerTurn({
      client: opts.client,
      threadId,
      prompt: opts.prompt,
      input: opts.input,
      expectedTurnId: opts.expectedTurnId,
      signal: opts.signal,
      onInputAccepted: opts.onInputAccepted,
    })
  }

  let turnId: string | null = null
  let initialTurn: Record<string, unknown> | null = null

  const profile = resolveCodexPermissionProfile(opts.permissionPreset)
  const sandboxPolicy = buildCodexSandboxPolicy(opts.cwd, profile, opts.additionalDirectories)

  if (turnKind === 'compact') {
    await opts.client.request('thread/settings/update', {
      threadId,
      approvalPolicy: profile.approvalPolicy,
      approvalsReviewer: profile.approvalsReviewer,
      sandboxPolicy,
    })
    opts.onInputAccepted?.()
    await opts.client.request('thread/compact/start', { threadId })
  } else if (turnKind === 'review') {
    await opts.client.request('thread/settings/update', {
      threadId,
      approvalPolicy: profile.approvalPolicy,
      approvalsReviewer: profile.approvalsReviewer,
      sandboxPolicy,
    })
    opts.onInputAccepted?.()
    const reviewStartResult = await opts.client.request('review/start', compactRecord({
      threadId,
      delivery: 'inline',
      target: opts.reviewTarget ?? { type: 'uncommittedChanges' },
    }))
    initialTurn = asRecord(reviewStartResult.turn)
    turnId = readString(initialTurn?.id)
  } else {
    const collaborationMode = normalizeCollaborationMode(
      opts.collaborationMode,
      opts.model,
      opts.reasoningEffort,
    )
    opts.onInputAccepted?.()
    const turnStartResult = await opts.client.request('turn/start', compactRecord({
      threadId,
      input: opts.input ?? [{ type: 'text', text: opts.prompt, text_elements: [] }],
      ...(opts.parentTurnId ? { parentTurnId: opts.parentTurnId } : {}),
      ...(opts.rootTurnId ? { rootTurnId: opts.rootTurnId } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.reasoningEffort
        ? { effort: opts.reasoningEffort, reasoning_effort: opts.reasoningEffort, summary: 'concise' }
        : {}),
      approvalPolicy: profile.approvalPolicy,
      approvalsReviewer: profile.approvalsReviewer,
      sandboxPolicy,
      ...(collaborationMode ? { collaborationMode } : {}),
    }))

    const turn = asRecord(turnStartResult.turn)
    initialTurn = turn
    turnId = readString(turn?.id)
  }

  let finalText = ''
  const agentEventMapper = opts.onAgentEvent
    ? createCodexAgentEventMapper({
        messageId: opts.messageId ?? `codex_${turnId ?? Date.now()}`,
        emit: opts.onAgentEvent,
        model: opts.model,
        turnId,
        provenance: threadId ? readCodexTurnProvenance(initialTurn, threadId) : null,
        ...(turnKind === 'run' && (opts.parentTurnId || opts.rootTurnId)
          ? { requestedProvenance: { ...(opts.parentTurnId ? { parentTurnId: opts.parentTurnId } : {}), ...(opts.rootTurnId ? { rootTurnId: opts.rootTurnId } : {}) } } : {}),
        turnKind,
      })
    : null
  agentEventMapper?.start(threadId)

  // Long tool work and compaction have no overall deadline. Poll only to
  // observe cancellation; connection failures still reject immediately.
  while (!opts.signal.aborted) {
    let note: { method: string; params: Record<string, unknown> } | null
    try {
      note = await opts.client.nextNotification(5_000)
    } catch (err) {
      // Connection/process failure — surface immediately (no hot-loop).
      const error = err instanceof Error ? err : new Error(String(err))
      agentEventMapper?.fail(error.message, /interrupt|abort/i.test(error.message))
      throw error
    }
    if (!note) {
      if (opts.signal.aborted) break
      continue
    }

    if (turnKind === 'review' && note.method === 'turn/started' && isCodexReviewWorkerTurn(note.params.turn, turnId)) {
      continue
    }

    if (note.method === 'turn/completed' || note.method === 'turn/completed/v2') {
      const completedTurn = asRecord(note.params.turn)
      const completedId = readString(completedTurn?.id)
      if (turnId && completedId && completedId !== turnId) {
        // Unrelated turn — keep waiting.
        continue
      }
    }

    if (agentEventMapper) {
      const applied = agentEventMapper.apply(note)
      if (applied.textDelta) finalText += applied.textDelta
    } else {
      applyAgentDelta(note, (delta) => {
        finalText += delta
        opts.onDelta?.(delta)
      })
    }

    if (note.method === 'turn/completed' || note.method === 'turn/completed/v2') {
      const completedTurn = asRecord(note.params.turn)
      const status = readString(completedTurn?.status) ?? readString(note.params.status)
      if (status === 'failed' || status === 'error') {
        throw new Error('Codex turn failed')
      }
      if (status === 'interrupted' || status === 'cancelled') {
        throw new Error('Codex turn interrupted')
      }
      if (!finalText && completedTurn) {
        finalText = extractAgentTextFromTurn(completedTurn)
      }
      if (!finalText && agentEventMapper) {
        finalText = deriveCodexFinalResponse(agentEventMapper.items())
      }
      if (!finalText && turnKind === 'compact') {
        finalText = 'Conversation compacted.'
      }
      return { finalText, threadId, turnId }
    }
  }

  agentEventMapper?.fail('Codex turn interrupted', true)
  throw new Error('Codex turn interrupted')
}

function normalizeCollaborationMode(
  value: Record<string, unknown> | string | null | undefined,
  model?: string,
  reasoningEffort?: string,
): Record<string, unknown> | undefined {
  if (!value) return undefined
  if (typeof value === 'object' && !Array.isArray(value)) {
    return value
  }
  if (typeof value === 'string' && value.trim() && model) {
    return {
      mode: value.trim(),
      settings: {
        model,
        reasoning_effort: reasoningEffort ?? null,
      },
    }
  }
  return undefined
}

function compactRecord(input: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) output[key] = value
  }
  return output
}

function extractAgentTextFromTurn(turn: Record<string, unknown>): string {
  let text = ''
  const items = Array.isArray(turn.items) ? turn.items : []
  for (const item of items) {
    const rec = asRecord(item)
    if (!rec) continue
    if (readString(rec.type) === 'agentMessage' || readString(rec.itemType) === 'agentMessage') {
      const t = readString(rec.text)
      if (t) text += t
    }
  }
  return text
}

function applyAgentDelta(
  note: { method: string; params: Record<string, unknown> },
  onDelta: (text: string) => void,
): void {
  if (note.method === 'item/agentMessage/delta' || note.method === 'item/agentMessageDelta') {
    const delta =
      readString(note.params.delta) ??
      readString(note.params.text) ??
      readString(asRecord(note.params.item)?.delta)
    if (delta) onDelta(delta)
  }
}

/**
 * Build a client-safe Error: redacted message, no raw stderr secrets.
 */
/**
 * Client-safe Error: redacted message only. Raw stderr is never included —
 * callers must not pass free-form subprocess output into durable/remote paths.
 */
export function safePublicError(headline: string, cause?: unknown): Error {
  const causeMsg = cause instanceof Error ? cause.message : cause != null ? String(cause) : ''
  // Avoid "msg: msg" when callers pass err.message as headline and err as cause.
  const combined =
    causeMsg &&
    (headline === causeMsg || headline.endsWith(`: ${causeMsg}`) || headline.endsWith(causeMsg))
      ? headline
      : [headline, causeMsg].filter(Boolean).join(': ')
  return new Error(redactHarnessDiagnosticText(combined).slice(0, 300))
}

function defaultSpawn(
  command: string,
  args: string[],
  options: {
    env: NodeJS.ProcessEnv
    stdio: ['pipe', 'pipe', 'pipe']
    windowsHide: boolean
  },
): ChildProcessWithoutNullStreams {
  return spawn(command, args, {
    env: options.env,
    stdio: options.stdio,
    windowsHide: options.windowsHide,
  }) as ChildProcessWithoutNullStreams
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}
