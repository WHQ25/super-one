import { describe, expect, it, vi } from 'vitest'
import type { TopicSubscribeInput } from '@superone/shared/environment'
import type { RpcStreamHandlers } from '@superone/shared/environment/rpc-connection'
import type { TopicRef } from '@superone/shared/environment/topics'
import type { RemoteTopicPosition, RemoteTopicStream } from './remote-topic-followers'
import { followsWorkspaceOnly, openResumableTopicStream, type ParkedTopicReader } from './resumable-topic-stream'

const list: TopicRef = { kind: 'sessionList', environmentId: 'node' }
type Input = Omit<TopicSubscribeInput, 'subscriptionId'>

/** A node feed the test ends; each join records what it subscribed with. */
function node() {
  const joins: Array<{ input: Input; handlers: RpcStreamHandlers; stream: RemoteTopicStream & { close: ReturnType<typeof vi.fn> } }> = []
  let refuse: Error | null = null
  const open = vi.fn(async (input: Input, handlers: RpcStreamHandlers) => {
    if (refuse) throw refuse
    let position: RemoteTopicPosition = { afterSequence: input.afterSequence, epoch: input.epoch, versions: {}, topicCursors: { ...input.topicCursors } }
    const stream = { close: vi.fn(), update: vi.fn(async () => {}), position: () => position }
    joins.push({ input, handlers, stream })
    return Object.assign(stream, { advance: (next: RemoteTopicPosition) => { position = next } })
  })
  const parked = new Set<ParkedTopicReader>()
  const park = (reader: ParkedTopicReader) => { parked.add(reader); return () => { parked.delete(reader) } }
  // As the host releases them: the set empties before each reader is told.
  const release = (tell: (reader: ParkedTopicReader) => void) => { const readers = [...parked]; parked.clear(); for (const reader of readers) tell(reader) }
  const comeBack = () => release(reader => reader.resume())
  const forget = (error: Error) => release(reader => reader.end(error))
  return { open, park, parked, joins, comeBack, forget, refuse: (error: Error | null) => { refuse = error } }
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('resumable routed workspace reader', () => {
  it('waits out the node feed and rejoins from the versions it delivered, without ending', async () => {
    const n = node()
    const onEnd = vi.fn()
    const handlers = { onFrame: vi.fn(), onTopic: vi.fn(), onEnd }
    await openResumableTopicStream(n.open, { afterSequence: '0', topics: [list], topicCursors: {} }, handlers, n.park)
    const first = n.joins[0]!
    ;(first.stream as unknown as { advance(p: RemoteTopicPosition): void }).advance({
      afterSequence: '42', epoch: 'e', versions: {}, topicCursors: { 'sessionList:node': { epoch: 't', version: 7 } },
    })
    first.handlers.onEnd(new Error('node stream closed'))
    expect(onEnd).not.toHaveBeenCalled()
    expect(n.parked.size).toBe(1)

    n.comeBack()
    await flush()
    expect(n.joins[1]!.input).toMatchObject({ afterSequence: '42', epoch: 'e', topics: [list], topicCursors: { 'sessionList:node': { epoch: 't', version: 7 } } })
    // The rejoined stream delivers through the same downstream.
    n.joins[1]!.handlers.onTopic?.({ topic: list, cursor: { epoch: 't', version: 8 }, events: [] })
    expect(handlers.onTopic).toHaveBeenCalledTimes(1)
  })

  it('parks again when the node refuses the rejoin, and takes topics updated meanwhile', async () => {
    const n = node()
    const stream = await openResumableTopicStream(n.open, { afterSequence: '0', topics: [list] }, { onFrame: vi.fn(), onEnd: vi.fn() }, n.park)
    n.joins[0]!.handlers.onEnd(new Error('node stream closed'))
    const projects: TopicRef = { kind: 'projects', environmentId: 'node' }
    await stream.update([list, projects])
    n.refuse(Object.assign(new Error('Remote environment is disconnected'), { code: 'unavailable' }))
    n.comeBack()
    await flush()
    expect(n.parked.size).toBe(1)
    n.refuse(null)
    n.comeBack()
    await flush()
    expect(n.joins[1]!.input.topics).toEqual([list, projects])
  })

  it('ends downstream only when the node is gone, and a closed reader never rejoins', async () => {
    const n = node()
    const onEnd = vi.fn()
    await openResumableTopicStream(n.open, { afterSequence: '0', topics: [list] }, { onFrame: vi.fn(), onEnd }, n.park)
    n.joins[0]!.handlers.onEnd(new Error('node stream closed'))
    const gone = new Error('node forget')
    n.forget(gone)
    expect(onEnd).toHaveBeenCalledWith(gone)

    const closing = await openResumableTopicStream(n.open, { afterSequence: '0', topics: [list] }, { onFrame: vi.fn(), onEnd: vi.fn() }, n.park)
    n.joins[1]!.handlers.onEnd(new Error('node stream closed'))
    closing.close()
    expect(n.parked.size).toBe(0)
    expect(n.open).toHaveBeenCalledTimes(2)
  })

  it('resumes workspace readers only', () => {
    expect(followsWorkspaceOnly([list, { kind: 'terminalList', environmentId: 'node' }])).toBe(true)
    expect(followsWorkspaceOnly([list, { kind: 'session', environmentId: 'node', sessionId: 's' }])).toBe(false)
    expect(followsWorkspaceOnly([])).toBe(false)
  })
})
