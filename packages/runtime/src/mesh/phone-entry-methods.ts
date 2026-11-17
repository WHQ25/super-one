/**
 * Phone-entry methods a CLI node serves. The table is the node phone entry in
 * `docs/architecture/remote-node-service.md` §19. Methods that are not
 * `runtime` have no handler here. Session rows use the phone projection.
 */

import { compactChatCoreState } from '@superone/chat-core'

export const NODE_PHONE_ENTRY_TABLE = [
  { method: 'session.restore', disposition: 'runtime' },
  { method: 'session.list', disposition: 'runtime' },
  { method: 'session.send', disposition: 'runtime' },
  { method: 'session.attachment', disposition: 'runtime' },
  { method: 'client.markSeen', disposition: 'native' },
  { method: 'client.markUnseen', disposition: 'native' },
  { method: 'client.appendLog', disposition: 'native' },
  { method: 'environment.descriptor', disposition: 'native' },
  { method: 'client.pairNode', disposition: 'unavailable' },
  { method: 'client.mintNodeCode', disposition: 'unavailable' },
  { method: 'composer.open', disposition: 'unavailable' },
  { method: 'session.voiceStart', disposition: 'unavailable' },
  { method: 'mcpApps.request', disposition: 'unavailable' },
  { method: 'media.listProviders', disposition: 'unavailable' },
  { method: 'widget.saveTemplate', disposition: 'unavailable' },
  { method: 'files.videoPoster', disposition: 'unavailable' },
  { method: 'environment.favicon', disposition: 'unavailable' },
  { method: 'git.setDefaultClonePath', disposition: 'unavailable' },
] as const

export type NodePhoneEntryMethod = (typeof NODE_PHONE_ENTRY_TABLE)[number]['method']

export interface NodePhoneSession {
  id: string
  title: string
  harness: string
  state?: Record<string, unknown>
}

export interface NodePhoneEntryPorts {
  sessions: NodePhoneSession[]
  send(input: { sessionId: string; text: string }): { ok: true } | Promise<{ ok: true }>
  upload(input: { sessionId: string; name: string; bytes: Uint8Array }): { uploadId: string } | Promise<{ uploadId: string }>
}

const RUNTIME_METHODS = new Set<string>(
  NODE_PHONE_ENTRY_TABLE.filter((row) => row.disposition === 'runtime').map((row) => row.method),
)

export function nodePhoneEntryPoint(method: string): boolean {
  return RUNTIME_METHODS.has(method)
}

function projectSession(session: NodePhoneSession) {
  return {
    id: session.id,
    title: session.title,
    harness: session.harness,
    projection: 'phone' as const,
    state: compactChatCoreState(session.state ?? {}),
  }
}

function record(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {}
}

/**
 * The node phone entry. It does not import the desktop. A method this table
 * does not move has no function to call.
 */
export function createNodePhoneEntry(ports: NodePhoneEntryPorts) {
  const handlers: Record<string, (payload: unknown) => Promise<{ result: unknown }>> = {
    'session.restore': async () => ({ result: { projection: 'phone', sessions: ports.sessions.map(projectSession) } }),
    'session.list': async () => ({ result: { projection: 'phone', sessions: ports.sessions.map(projectSession) } }),
    'session.send': async (payload) => {
      const body = record(payload)
      const sent = await ports.send({ sessionId: String(body.sessionId ?? ''), text: String(body.text ?? '') })
      return { result: { ...sent, projection: 'phone' } }
    },
    'session.attachment': async (payload) => {
      const body = record(payload)
      const bytes = body.bytes instanceof Uint8Array ? body.bytes : new Uint8Array()
      const uploaded = await ports.upload({ sessionId: String(body.sessionId ?? ''), name: String(body.name ?? ''), bytes })
      return { result: { ...uploaded, projection: 'phone', bytes: bytes.byteLength } }
    },
  }
  return {
    projection: 'phone' as const,
    entryPoints(): string[] {
      return Object.keys(handlers)
    },
    async dispatch(method: string, payload: unknown): Promise<{ result?: unknown; error?: { code: string; message: string; details?: { unsupported: true; method: string } } }> {
      const handler = handlers[method]
      if (!handler || !nodePhoneEntryPoint(method)) {
        return {
          error: {
            code: 'not_found',
            message: 'no entry point',
            details: { unsupported: true, method },
          },
        }
      }
      return handler(payload)
    },
  }
}
