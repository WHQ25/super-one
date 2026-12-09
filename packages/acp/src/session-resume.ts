import {
  methods,
  type ActiveSession,
  type ClientConnection,
  type SessionConfigOption,
} from '@agentclientprotocol/sdk'

export type AcpSessionUpdateMessage = Awaited<ReturnType<ActiveSession['nextUpdate']>>

interface AttachedSessionResponse {
  sessionId: string
  configOptions?: SessionConfigOption[] | null
  models?: unknown
  modes?: unknown
  _meta?: Record<string, unknown> | null
  [key: string]: unknown
}

/** `attachSession` is private in the SDK typings; it routes updates for an existing id. */
interface AcpAgentWithAttach {
  attachSession(response: AttachedSessionResponse): ActiveSession
}

export interface AcpSessionResumeRequest {
  cwd: string
  mcpServers: unknown[]
  additionalDirectories?: string[]
  _meta?: Record<string, unknown>
}

/**
 * Attach routing for `sessionId` before `request` runs, so updates the agent
 * sends during the request are not dropped, then fold the response's session
 * state into the attached session.
 */
async function attachThenRequest(
  connection: ClientConnection,
  sessionId: string,
  request: (attached: ActiveSession) => Promise<unknown>,
): Promise<ActiveSession> {
  const response: AttachedSessionResponse = { sessionId }
  const attached = (connection.agent as unknown as AcpAgentWithAttach).attachSession(response)
  try {
    const result = await request(attached) as Partial<AttachedSessionResponse> | null | undefined
    if (result && typeof result === 'object') {
      for (const key of ['configOptions', 'models', 'modes', '_meta'] as const) {
        if (result[key] !== undefined) response[key] = result[key] as never
      }
    }
    return attached
  } catch (err) {
    try { attached.dispose() } catch { /* ignore */ }
    throw err
  }
}

/**
 * Discard historical session/update events replayed by session/load.
 * The quiet-timeout read stays pending: ACP's queue is FIFO, so abandoning
 * that `nextUpdate()` would steal the first live event from the pump.
 */
export async function drainLoadReplay(
  session: ActiveSession,
  maxQuietMs = 40,
  maxEvents = 20_000,
): Promise<{ drained: number; held: Promise<AcpSessionUpdateMessage> | null }> {
  let drained = 0
  for (;;) {
    if (drained >= maxEvents) return { drained, held: null }
    const pending = session.nextUpdate()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const msg = await Promise.race([
        pending.then((m) => ({ kind: 'msg' as const, m })),
        new Promise<{ kind: 'quiet' }>((resolve) => {
          timer = setTimeout(() => resolve({ kind: 'quiet' }), maxQuietMs)
        }),
      ])
      if (msg.kind === 'quiet') return { drained, held: pending }
      drained += 1
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}

/**
 * `session/load` with the history replay discarded. `held` is the pending read
 * the pump must consume before calling `nextUpdate()` again.
 */
export async function loadAcpSession(
  connection: ClientConnection,
  sessionId: string,
  request: AcpSessionResumeRequest,
): Promise<{ session: ActiveSession; held: Promise<AcpSessionUpdateMessage> | null; drained: number }> {
  const session = await attachThenRequest(connection, sessionId, () =>
    connection.agent.request(methods.agent.session.load, { sessionId, ...request } as never))
  try {
    const replay = await drainLoadReplay(session)
    return { session, held: replay.held, drained: replay.drained }
  } catch (err) {
    try { session.dispose() } catch { /* ignore */ }
    throw err
  }
}

/** `session/resume`: reattach without a history replay (Antigravity). */
export function resumeAcpSession(
  connection: ClientConnection,
  sessionId: string,
  request: AcpSessionResumeRequest,
): Promise<ActiveSession> {
  const method = (methods.agent.session as Record<string, unknown>).resume ?? 'session/resume'
  return attachThenRequest(connection, sessionId, () =>
    connection.agent.request(method as never, { sessionId, ...request } as never))
}
