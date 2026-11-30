import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WindowViews } from '@superone/runtime/stream/delivery/window-views'
import { PROTOCOL_GENERATION, SESSION_DURABLE_EVENT, type EnvironmentEventEnvelope, type ExecutionEnvironmentDescriptor, type TopicSubscribeInput } from '@superone/shared/environment'
import { RpcConnection, type RpcStreamHandlers } from '@superone/shared/environment/rpc-connection'
import type { TranscriptWindowRequest } from '@superone/shared/environment/transcript-window'
import type { AgentEvent } from '@superone/shared/agent-types'
import { conversation, textMessage } from '@superone/shared/transcript-window/window-fixtures'
import type { TranscriptWindowSync } from '@superone/shared/transcript-window/window-sync'

vi.mock('electron', () => ({
  safeStorage: { isEncryptionAvailable: () => false },
  app: { getPath: () => tmpdir() },
}))

import { EnvironmentHost } from './environment-host'
import { EnvironmentRpcClient, type TopicStream } from './environment-rpc-client'
import { RemoteEnvironmentGateway } from './remote-environment-gateway'
import { DESKTOP_WINDOW_BUDGET } from './remote-transcript-window'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const target = { sessionId: 's', projectPath: '/proj', providerId: 'claude' }
const cursor = { sequence: '1', epoch: 'e', version: 1 }

/**
 * Desktop main over a real RPC connection, gateway and session feed, against
 * a node that holds windows in a `WindowViews`. `nextPage` decides what the
 * node does when the next window read arrives.
 */
async function connectedHost() {
  const node = { messages: conversation(200), views: new WindowViews(), stream: '' }
  let version = 1
  let nextPage: ((requestId: string, request: TranscriptWindowRequest & { holder: string }) => void) | null = null
  const serve = (request: TranscriptWindowRequest & { holder: string }) => ({
    ...node.views.serve({ sessionId: 's', holder: request.holder, messages: node.messages, request, budget: request.budget ?? DESKTOP_WINDOW_BUDGET }),
    sessionId: 's', schema: 1, state: {}, cursor,
  })
  const reply = (requestId: string, result: unknown) => connection.receive({ type: 'rpc_result', requestId, result })
  const connection: RpcConnection = new RpcConnection((sent) => {
    const { requestId, method, payload } = sent as { requestId: string; method: string; payload: Record<string, unknown> }
    if (method === 'topic.subscribe') node.stream = String(payload.subscriptionId)
    const page = method === 'session.transcriptWindow' && nextPage
    if (page) {
      nextPage = null
      page(requestId, payload as unknown as TranscriptWindowRequest & { holder: string })
      return
    }
    const result = method === 'session.transcriptWindow' ? serve(payload as unknown as TranscriptWindowRequest & { holder: string })
      : method === 'session.snapshot' ? { snapshotSequence: '1' } : {}
    queueMicrotask(() => reply(requestId, result))
  }, {
    protocolVersion: PROTOCOL_GENERATION.current, newId: randomUUID,
    responseError: (err) => Object.assign(new Error(err.message), err), timeoutError: () => new Error('timeout'),
  })
  class Client extends EnvironmentRpcClient {
    readonly tier = 'relay' as const
    rpc<T>(method: string, payload: unknown = {}, environmentId = 'env') {
      return connection.request<T>(method, payload, { environmentId, idempotencyKey: randomUUID(), timeoutMs: 5000 })
    }
    getDescriptor(): Promise<ExecutionEnvironmentDescriptor> { throw new Error('unused') }
    async subscribeEvents(input: Omit<TopicSubscribeInput, 'subscriptionId'>, handlers: RpcStreamHandlers): Promise<TopicStream> {
      const subscriptionId = randomUUID()
      connection.openStream(subscriptionId, handlers)
      await this.rpc('topic.subscribe', { ...input, subscriptionId })
      return { close: () => { connection.closeStream(subscriptionId) }, update: async (topics) => { await this.rpc('topic.update', { subscriptionId, topics }) } }
    }
    subscribeDetail(): Promise<never> { throw new Error('unused') }
    unsubscribeDetail(): Promise<never> { throw new Error('unused') }
  }
  const gateway = new RemoteEnvironmentGateway(new Client())

  const dir = mkdtempSync(join(tmpdir(), 'eh-window-order-'))
  dirs.push(dir)
  const host = new EnvironmentHost(dir)
  const raw = host as unknown as { remoteWindows: Map<string, TranscriptWindowSync>; resolveRemote: (connectionId: string) => unknown }
  raw.resolveRemote = () => ({ gateway, environmentId: 'env', connectionId: 'c' })
  const resyncs: unknown[] = []
  host.onRemoteSessionResync((session) => { resyncs.push(session) })
  host.setAgentEventSink(() => {})
  await host.openRemoteSession('c', { ...target, transcript: true })
  await vi.waitFor(() => expect(node.stream).not.toBe(''))
  const held = () => raw.remoteWindows.get('c:s')!

  const envelope = (event: AgentEvent): EnvironmentEventEnvelope => ({
    eventId: `e${++version}`, sequence: '1', timestamp: 0, aggregateType: 'session', aggregateId: 's',
    eventType: SESSION_DURABLE_EVENT.agentEvent, eventVersion: 1, payload: { event }, environmentId: 'env', sessionVersion: version, ephemeral: true,
  })
  /**
   * The node diffs a live patch for a new message, then serves the older page.
   * In wire order the stream frame (a few events, then the patch) comes first
   * and the page right behind it, in one socket read.
   */
  const pageAfterPatch = () => {
    nextPage = (requestId, request) => setTimeout(() => {
      node.messages = [...node.messages, textMessage('m200', 'assistant', 'New')]
      const [{ holder, patch }] = node.views.patches('s', node.messages)
      const events = [
        ...Array.from({ length: 4 }, () => envelope({ type: 'session_title_changed', sessionId: 's', title: 'Title' } as AgentEvent)),
        envelope({ type: 'transcript_window', holder, patch }),
      ]
      const page = serve(request)
      connection.receive({ type: 'stream', subscriptionId: node.stream, frame: { sequence: '1', epoch: 'e', events } })
      reply(requestId, page)
    })
    return host.openRemoteSession('c', { ...target, transcript: true, anchor: held().current.older!, direction: 'before' })
  }
  return { host, held, pageAfterPatch, resyncs }
}

describe('a window page right behind a live patch on the wire', () => {
  it('applies the patch before it joins the page', async () => {
    const { host, held, pageAfterPatch, resyncs } = await connectedHost()
    const tail = held().current.messages.map((message) => message.id)
    const page = await pageAfterPatch()
    const ids = held().current.messages.map((message) => message.id)
    expect(ids.slice(-tail.length - 1)).toEqual([...tail, 'm200'])
    expect(ids.length).toBeGreaterThan(tail.length + 1)
    expect(page.messages.map((message) => message.id)).toEqual(ids)
    // Nothing later rewrites the joined window.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(held().current.messages.map((message) => message.id)).toEqual(ids)
    expect(resyncs).toEqual([])
    host.dispose()
  })
})
