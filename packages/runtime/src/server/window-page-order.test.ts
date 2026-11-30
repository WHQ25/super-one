import { randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ADMIN_PAIRING_SCOPES, DATABASE_SCHEMA_GENERATION, PROTOCOL_GENERATION } from '@superone/shared/environment'
import { WireDecoder } from '@superone/shared/environment/wire'
import { TRANSCRIPT_WINDOW_METHOD, type TranscriptWindowPatch } from '@superone/shared/environment/transcript-window'
import { conversation, textMessage } from '@superone/shared/transcript-window/window-fixtures'
import { applyWindowPatch, applyWindowResult, windowLookup, type TranscriptWindowState } from '@superone/shared/transcript-window/window-store'
import { WindowViews } from '../stream/delivery/window-views'
import { createConnectionRpc } from './connection-rpc'
import { createFramedWire } from './connection-wire'
import { nodeWireCompression } from './wire-compression'

const BUDGET = { maxBytes: 16 * 1024, maxFragments: 16, targetChars: 2000 }

afterEach(() => { vi.useRealTimers() })

/**
 * A client holding the tail of a session, the node's live patch for a new
 * message, then the older page the client asked for: the node serves the page
 * after it diffed the patch.
 */
function patchThenPage() {
  const views = new WindowViews()
  let messages = conversation(60)
  const serve = (request: Parameters<WindowViews['serve']>[0]['request']) =>
    views.serve({ sessionId: 's', holder: 'h', messages, request, budget: BUDGET })
  const tail = serve({})
  const client = applyWindowResult(null, tail, windowLookup(null)).state
  messages = [...messages, textMessage('m60', 'assistant', 'Arrived while the page was asked for')]
  const [{ patch }] = views.patches('s', messages)
  const page = serve({ anchor: client.older!, direction: 'before' })
  return { client, patch, page }
}

const ids = (state: TranscriptWindowState) => state.messages.map((message) => message.id)

describe('a window page and the patches queued before it', () => {
  it('loses the page rows, without reporting stale, when the page overtakes the patch', () => {
    const { client, patch, page } = patchThenPage()
    // A patch for a new tail message names the whole held order.
    expect(patch.order).toEqual([...ids(client), 'm60'])
    expect(page.messages.length).toBeGreaterThan(0)

    const joined = applyWindowResult(client, page, windowLookup(client), 'older').state
    const overtaken = applyWindowPatch(joined, patch, windowLookup(joined))
    expect(overtaken.stale).toBe(false)
    expect(ids(overtaken.state)).toEqual([...ids(client), 'm60'])

    // In wire order the client ends with the page and the new message.
    const patched = applyWindowPatch(client, patch, windowLookup(client)).state
    const inOrder = applyWindowResult(patched, page, windowLookup(patched), 'older').state
    expect(ids(inOrder)).toEqual([...page.messages.map((message) => message.id), ...ids(client), 'm60'])
  })

  it('sends the page behind stream frames queued above the mark, while other replies overtake them', async () => {
    vi.useFakeTimers()
    const { patch, page } = patchThenPage()
    let buffered = 0
    const frames: Uint8Array[] = []
    // The socket fills up once the first fragment of the stream frame is out.
    const wire = createFramedWire({ write: (frame) => { frames.push(frame); buffered += 2 * 1024 * 1024 }, buffered: () => buffered })
    const rpc = createConnectionRpc({
      identity: { environmentId: 'env' },
      client: { clientSessionId: 'c', scopes: [...ADMIN_PAIRING_SCOPES], devicePublicKeyFingerprint: 'f', devicePublicKeyPem: '' },
      wire,
      route: 'relay',
      surface: 'phone',
      context: {} as never,
      dispatch: async (method) => ({ result: method === TRANSCRIPT_WINDOW_METHOD ? page : { ok: true } }),
      isRevoked: () => false,
      close: () => {},
    })
    await rpc(() => ({ type: 'handshake', requestId: 'hs', payload: { protocol: { ...PROTOCOL_GENERATION }, databaseSchema: { ...DATABASE_SCHEMA_GENERATION } } }))
    buffered = 0
    frames.length = 0
    const envelope = (requestId: string, method: string) =>
      ({ type: 'rpc', requestId, method, payload: {}, environmentId: 'env', protocolVersion: PROTOCOL_GENERATION.current })

    // Incompressible padding keeps the patch frame over one fragment.
    const pushed: { type: 'stream'; patch: TranscriptWindowPatch; padding: string } = { type: 'stream', patch, padding: randomBytes(400 * 1024).toString('base64') }
    wire.push(pushed)
    expect(frames).toHaveLength(1)
    await rpc(() => envelope('page', TRANSCRIPT_WINDOW_METHOD))
    await rpc(() => envelope('health', 'environment.health'))
    // The socket sends a frame between retries.
    for (let i = 0; i < 8; i++) {
      buffered = 0
      await vi.advanceTimersByTimeAsync(20)
    }

    const decoder = new WireDecoder(nodeWireCompression)
    const order = frames.flatMap((frame) => {
      const message = decoder.decode(frame) as { type: string; requestId?: string } | undefined
      return message ? [message.requestId ?? message.type] : []
    })
    expect(order).toEqual(['health', 'stream', 'page'])
  })
})
