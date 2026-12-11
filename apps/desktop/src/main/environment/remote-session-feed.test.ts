import { describe, expect, it, vi } from 'vitest'
import type { EnvironmentEventEnvelope } from '@superone/shared/environment'
import type { TerminalEvent } from '@superone/shared/agent-types'
import type { TopicRef } from '@superone/shared/environment/topics'
import { RemoteSessionFeed, type RemoteSessionFeedSource } from './remote-session-feed'
import type { SessionStreamFrame, TopicCatchUpFrame, TopicNoticeFrame } from '@superone/shared/environment'

const envelope = (version: number, aggregateId: string, aggregateType = 'session', eventType = 'session.agent_event') =>
  ({ environmentId: 'env', sequence: String(version), sessionVersion: version, aggregateType, aggregateId, eventType, payload: {} }) as unknown as EnvironmentEventEnvelope

/** A node stream the test pushes into; `fail` ends it with an error. */
function pushSource(head = '7', apply?: (topics: TopicRef[]) => Promise<void>) {
  const queue: EnvironmentEventEnvelope[] = []
  let wake: (() => void) | null = null
  let error: Error | null = null
  let handlers: Parameters<RemoteSessionFeedSource['subscribe']>[2] | null = null
  /** The topics the node applied, in order. */
  const applied: TopicRef[][] = []
  const subscribe = vi.fn(async function* (_after: string, signal: AbortSignal, next: NonNullable<typeof handlers>) {
    handlers = next
    applied.push(next.interest.current())
    next.interest.watch(async (topics) => {
      applied.push(topics)
      next.onUpdateQueued?.(topics)
      await apply?.(topics)
    })
    while (!signal.aborted) {
      if (error) throw error
      const next = queue.shift()
      if (next) yield next
      else await new Promise<void>((resolve) => { wake = resolve })
    }
  })
  const poke = () => { wake?.(); wake = null }
  return {
    head: vi.fn(async () => head),
    subscribe,
    push: (e: EnvironmentEventEnvelope) => { queue.push(e); poke() },
    fail: (err: Error) => { error = err; poke() },
    resnapshot: (ids: string[]) => handlers?.onResnapshot(ids),
    realign: () => handlers?.onRealign(),
    frame: (frame: SessionStreamFrame) => { handlers?.onFrame?.(frame); for (const event of frame.events) queue.push(event); poke() },
    terminal: (event: TerminalEvent) => handlers?.onTerminal?.(event),
    topic: (frame: TopicNoticeFrame) => handlers?.onTopic?.(frame),
    applied,
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('RemoteSessionFeed', () => {
  it('rejects a native join without reading its cut when the upstream rejects its interest', async () => {
    const source = pushSource('7', async topics => { if (topics.length) throw new Error('subscription denied') })
    const feed = new RemoteSessionFeed(source, 'env')
    const catchUp = vi.fn(async () => ({ sequence: '7', epoch: 'e', events: [] }))
    await expect(feed.followTopics({ afterSequence: '7', topics: [{ kind: 'sessionList', environmentId: 'env' }] },
      { onFrame: vi.fn(), onEnd: vi.fn() }, catchUp)).rejects.toThrow('subscription denied')
    expect(catchUp).not.toHaveBeenCalled()
    await flush()
    expect(source.applied.at(-1)).toEqual([])
    feed.close()
  })
  it('restores the accepted interest after a failed update and keeps delivering its original topic', async () => {
    const original: TopicRef[] = [{ kind: 'session', environmentId: 'env', sessionId: 'a' }]
    const source = pushSource('7', async topics => { if (topics.some(topic => topic.kind === 'session' && topic.sessionId === 'b')) throw new Error('subscription denied') })
    const feed = new RemoteSessionFeed(source, 'env')
    const onFrame = vi.fn()
    const stream = await feed.followTopics({ afterSequence: '7', epoch: 'e', topics: original },
      { onFrame, onEnd: vi.fn() }, async () => ({ sequence: '7', epoch: 'e', events: [] }))
    await expect(stream.update([{ kind: 'session', environmentId: 'env', sessionId: 'b' }])).rejects.toThrow('subscription denied')
    await flush()
    expect(source.applied.at(-1)).toEqual(original)
    source.frame({ sequence: '9', epoch: 'e', events: [envelope(8, 'a'), envelope(9, 'b')] })
    expect(onFrame.mock.calls.flatMap(([frame]) => frame.events.map((event: EnvironmentEventEnvelope) => event.aggregateId))).toEqual(['a'])
    stream.close(); feed.close()
  })
  it.each(['epoch', 'utf8', 'realign'] as const)('requests a scoped recovery for %s changes during a native cut', async reason => {
    const source = pushSource()
    const feed = new RemoteSessionFeed(source, 'env')
    const topics: TopicRef[] = [{ kind: 'session', environmentId: 'env', sessionId: 'a' }]
    const onFrame = vi.fn()
    let complete!: (frame: SessionStreamFrame) => void
    const joining = feed.followTopics({ afterSequence: '7', epoch: 'e', topics }, { onFrame, onEnd: vi.fn() },
      () => new Promise(resolve => { complete = resolve }))
    await flush()
    source.frame({ sequence: '8', epoch: reason === 'epoch' ? 'old' : 'e', events: [
      { ...envelope(8, 'a'), payload: { text: reason === 'utf8' ? '汉'.repeat(1_500_000) : 'held' } },
    ] })
    if (reason === 'realign') source.realign()
    complete({ sequence: '7', epoch: 'e', events: [] })
    const stream = await joining
    expect(onFrame.mock.calls.flatMap(([frame]) => frame.events)).toEqual([])
    expect(onFrame).toHaveBeenCalledWith(expect.objectContaining({ epoch: 'e', recover: topics, resnapshot: ['a'] }))
    stream.close(); feed.close()
  })
  it('starts a native workspace reader at the cut\'s notices and holds live notices until them', async () => {
    const source = pushSource()
    const feed = new RemoteSessionFeed(source, 'env')
    // The desktop already follows the node's list, so the node sends no snapshot when the reader joins.
    await feed.observe({ notice: vi.fn() })
    const topic: TopicRef = { kind: 'sessionList', environmentId: 'env' }
    source.topic({ topic, cursor: { epoch: 'e', version: 3 }, events: [], snapshot: {} })
    const onTopic = vi.fn()
    const catchUp = vi.fn()
    let complete!: (frame: TopicCatchUpFrame) => void
    const joining = feed.followTopics({ afterSequence: '7', topics: [topic], topicCursors: {} }, { onFrame: vi.fn(), onTopic, onEnd: vi.fn() },
      () => { catchUp(); return new Promise(resolve => { complete = resolve }) })
    await flush()
    const change = (version: number): TopicNoticeFrame => ({ topic, cursor: { epoch: 'e', version },
      events: [{ type: 'session_list_changed', projectPath: '/p' }] })
    source.topic(change(4))
    source.topic(change(5))
    expect(onTopic).not.toHaveBeenCalled()
    complete({ sequence: '7', epoch: 'e', events: [], notices: [{ topic, cursor: { epoch: 'e', version: 4 }, events: [], snapshot: { activities: [] } }] })
    const stream = await joining
    source.topic(change(6))
    expect(onTopic.mock.calls.map(([frame]) => [frame.cursor.version, 'snapshot' in frame])).toEqual([[4, true], [4, false], [5, false], [6, false]])
    // Where the reader would rejoin: the cut, and the newest version it was given of each topic.
    expect(stream.position()).toEqual({ afterSequence: '7', epoch: 'e', versions: {}, topicCursors: { 'sessionList:env': { epoch: 'e', version: 6 } } })
    stream.close(); feed.close()
  })
  it('shares desktop/native interests and deduplicates a cursor cut against frames held during its read', async () => {
    const source = pushSource()
    const feed = new RemoteSessionFeed(source, 'env')
    const desktop = { event: vi.fn(), end: vi.fn() }
    await feed.follow('a', desktop, async () => 7)
    let complete!: (frame: SessionStreamFrame) => void
    const onFrame = vi.fn()
    const subscribing = feed.followTopics({ afterSequence: '7', epoch: 'e', versions: { a: 7 }, topics: [{ kind: 'session', environmentId: 'env', sessionId: 'a' }] },
      { onFrame, onEnd: vi.fn() }, () => new Promise(resolve => { complete = resolve }))
    await flush()
    const event = (version: number, id = 'a') => ({ ...envelope(version, id), environmentId: 'env' })
    source.frame({ sequence: '10', epoch: 'e', events: [event(8), event(9, 'b'), event(10)] })
    source.frame({ sequence: '11', epoch: 'e', events: [event(11)] })
    complete({ sequence: '10', epoch: 'e', events: [event(8), event(10)] })
    const stream = await subscribing
    expect(onFrame.mock.calls.flatMap(([frame]) => frame.events.map((event: { sessionVersion: number }) => event.sessionVersion))).toEqual([8, 10, 11])
    expect(source.subscribe).toHaveBeenCalledTimes(1)
    expect(source.applied.at(-1)).toEqual([{ kind: 'session', environmentId: 'env', sessionId: 'a' }])
    stream.close(); feed.close()
  })
  it('cancels a joining native reader on node close and excludes output from terminal-list readers', async () => {
    const source = pushSource()
    const feed = new RemoteSessionFeed(source, 'env')
    const onTerminal = vi.fn()
    const stream = await feed.followTopics({ afterSequence: '7', topics: [{ kind: 'terminalList', environmentId: 'env' }] },
      { onFrame: vi.fn(), onTerminal, onEnd: vi.fn() }, async () => ({ sequence: '7', epoch: 'e', events: [] }))
    source.terminal({ type: 'terminal_output', terminalId: 'private', data: 'private screen', fromSeq: 1, toSeq: 1 })
    source.terminal({ type: 'terminal_title_changed', terminalId: 'private', title: 'Shell' })
    expect(onTerminal).toHaveBeenCalledTimes(1)
    stream.close()
    let complete!: (frame: SessionStreamFrame) => void
    const opening = feed.followTopics({ afterSequence: '7', topics: [] }, { onFrame: vi.fn(), onEnd: vi.fn() }, () => new Promise(resolve => { complete = resolve }))
    const rejected = expect(opening).rejects.toThrow('topic stream closed')
    await flush(); feed.close(); complete({ sequence: '7', epoch: 'e', events: [] }); await rejected
  })
  it('opens one stream from the head and routes events to the followers of their session', async () => {
    const source = pushSource()
    const feed = new RemoteSessionFeed(source, 'env')
    const a = { event: vi.fn(), end: vi.fn() }
    const b = { event: vi.fn(), end: vi.fn() }
    await feed.follow('a', a, async () => 7)
    const unfollowB = await feed.follow('b', b, async () => 7)
    expect(source.subscribe).toHaveBeenCalledTimes(1)
    expect(source.subscribe.mock.calls[0][0]).toBe('7')

    source.push(envelope(8, 'a'))
    source.push(envelope(9, 'b'))
    source.push(envelope(10, 'p', 'project'))
    await flush()
    expect(a.event.mock.calls.map(([e]) => e.sequence)).toEqual(['8'])
    expect(b.event.mock.calls.map(([e]) => e.sequence)).toEqual(['9'])

    unfollowB()
    source.push(envelope(11, 'b'))
    await flush()
    expect(b.event).toHaveBeenCalledTimes(1)
    feed.close()
  })

  it('gives a follower only events above its barrier, though the stream lags behind', async () => {
    const source = pushSource('7')
    const feed = new RemoteSessionFeed(source, 'env')
    await feed.observe({})
    // The session is at version 9 while the stream has not read 8 and 9 yet.
    const a = { event: vi.fn(), end: vi.fn() }
    await feed.follow('a', a, async () => 9)
    source.push(envelope(8, 'a'))
    source.push(envelope(9, 'a'))
    source.push(envelope(10, 'a'))
    await flush()
    expect(a.event.mock.calls.map(([e]) => e.sequence)).toEqual(['10'])
    feed.close()
  })

  it('holds events that arrive while the barrier is read and releases those above it', async () => {
    const source = pushSource('7')
    const feed = new RemoteSessionFeed(source, 'env')
    await feed.observe({})
    let release!: (version: number) => void
    const a = { event: vi.fn(), end: vi.fn() }
    const following = feed.follow('a', a, () => new Promise((resolve) => { release = resolve }))
    await flush()
    source.push(envelope(8, 'a'))
    source.push(envelope(9, 'a'))
    await flush()
    expect(a.event).not.toHaveBeenCalled()
    release(8)
    await following
    expect(a.event.mock.calls.map(([e]) => e.sequence)).toEqual(['9'])
    feed.close()
  })

  it('asks the followers of a session the node names to resync', async () => {
    const source = pushSource()
    const feed = new RemoteSessionFeed(source, 'env')
    const a = { event: vi.fn(), end: vi.fn(), resync: vi.fn() }
    const b = { event: vi.fn(), end: vi.fn(), resync: vi.fn() }
    await feed.follow('a', a, async () => 7)
    await feed.follow('b', b, async () => 7)
    source.resnapshot(['a'])
    expect(a.resync).toHaveBeenCalledTimes(1)
    expect(b.resync).not.toHaveBeenCalled()
    feed.close()
  })

  it('hands session-list events to observers', async () => {
    const source = pushSource()
    const feed = new RemoteSessionFeed(source, 'env')
    const seen: string[] = []
    const unobserve = await feed.observe({ event: (e) => seen.push(e.aggregateId) })
    source.push(envelope(8, 'a', 'session', 'session.created'))
    source.push(envelope(9, 'b', 'session', 'session.agent_event'))
    source.push(envelope(10, 'c', 'session', 'session.renamed'))
    await flush()
    expect(seen).toEqual(['a', 'c'])
    unobserve()
    source.push(envelope(11, 'd', 'session', 'session.created'))
    await flush()
    expect(seen).toEqual(['a', 'c'])
    feed.close()
  })

  it("hands a desktop node's list notices to observers, which then stand in for its durable list events", async () => {
    const source = pushSource()
    const feed = new RemoteSessionFeed(source, 'env')
    const notices: TopicNoticeFrame[] = []
    const events: string[] = []
    await feed.observe({ notice: (frame) => notices.push(frame), event: (e) => events.push(e.aggregateId) })
    expect(source.applied.at(-1)).toEqual([
      { kind: 'sessionList', environmentId: 'env' },
      { kind: 'projects', environmentId: 'env' },
      { kind: 'environment', environmentId: 'env' },
    ])
    source.push(envelope(8, 'before', 'session', 'session.created'))
    await flush()
    const renamed: TopicNoticeFrame = { topic: { kind: 'sessionList', environmentId: 'env' }, cursor: { epoch: 'e', version: 1 }, events: [{ type: 'session_list_changed', projectPath: '/p' }] }
    source.topic(renamed)
    source.topic({ topic: { kind: 'projects', environmentId: 'env' }, events: [{ type: 'project_list_changed' }] })
    source.topic({ topic: { kind: 'drafts', environmentId: 'env' }, events: [] })
    source.topic({ topic: { kind: 'sessionList', environmentId: 'other' }, events: [] })
    source.push(envelope(9, 'after', 'session', 'session.created'))
    await flush()
    expect(notices.map((frame) => frame.topic.kind)).toEqual(['sessionList', 'projects'])
    expect(notices[0]).toBe(renamed)
    expect(events).toEqual(['before'])
    feed.close()
  })

  it('subscribes to the union of what it is asked for, and reads a barrier only once the node has the topic', async () => {
    const source = pushSource()
    const feed = new RemoteSessionFeed(source, 'env')
    const unobserve = await feed.observe({})
    const order: string[] = []
    const unfollowA = await feed.follow('a', { event: vi.fn(), end: vi.fn() }, async () => {
      order.push(`barrier with ${JSON.stringify(source.applied.at(-1))}`)
      return 7
    })
    const unfollowA2 = await feed.follow('a', { event: vi.fn(), end: vi.fn() }, async () => 7)
    expect(order).toEqual([`barrier with ${JSON.stringify([{ kind: 'sessionList', environmentId: 'env' }, { kind: 'projects', environmentId: 'env' }, { kind: 'environment', environmentId: 'env' }, { kind: 'session', environmentId: 'env', sessionId: 'a' }])}`])
    const applies = source.applied.length
    unfollowA()
    expect(source.applied).toHaveLength(applies)
    unfollowA2()
    unobserve()
    await flush()
    expect(source.applied.at(-1)).toEqual([])
    feed.close()
  })

  it('reads the barrier once the topic update is queued, without waiting for its ack', async () => {
    let releaseAck!: () => void
    const ack = new Promise<void>((resolve) => { releaseAck = resolve })
    const source = pushSource('7', () => ack)
    const feed = new RemoteSessionFeed(source, 'env')
    const pending = feed.follow('a', { event: vi.fn(), end: vi.fn() }, async () => 7)
    await pending
    expect(source.applied.at(-1)).toEqual([
      { kind: 'session', environmentId: 'env', sessionId: 'a' },
    ])
    releaseAck()
    feed.close()
  })

  it('does not release a follower barrier for a topic update that omits its session', async () => {
    const queue: Array<{ topics: TopicRef[]; release: () => void }> = []
    const source: RemoteSessionFeedSource = {
      head: async () => '7',
      subscribe: async function* (_after, signal, next) {
        next.interest.watch(async (topics) => {
          await new Promise<void>((resolve) => queue.push({ topics, release: resolve }))
          next.onUpdateQueued?.(topics)
        })
        while (!signal.aborted) {
          await new Promise<void>((resolve) => {
            if (signal.aborted) return resolve()
            signal.addEventListener('abort', () => resolve(), { once: true })
          })
        }
        // This source delivers only topic updates, never envelopes.
        yield* []
      },
    }
    const feed = new RemoteSessionFeed(source, 'env')
    const observing = feed.observe({})
    await vi.waitFor(() => expect(queue).toHaveLength(1))
    let barrier = false
    const following = feed.follow('a', { event: vi.fn(), end: vi.fn() }, async () => {
      barrier = true
      return 7
    })
    await vi.waitFor(() => expect(queue).toHaveLength(2))
    expect(queue[0]?.topics.some((topic) => topic.kind === 'session')).toBe(false)
    queue[0]?.release()
    await flush()
    expect(barrier).toBe(false)
    queue[1]?.release()
    await following
    expect(barrier).toBe(true)
    await observing
    feed.close()
  })

  it('asks every follower to read its session again when the link changes tier', async () => {
    const source = pushSource()
    const feed = new RemoteSessionFeed(source, 'env')
    const a = { event: vi.fn(), end: vi.fn(), resync: vi.fn() }
    const b = { event: vi.fn(), end: vi.fn(), resync: vi.fn() }
    await feed.follow('a', a, async () => 7)
    await feed.follow('b', b, async () => 7)
    source.realign()
    expect(a.resync).toHaveBeenCalledTimes(1)
    expect(b.resync).toHaveBeenCalledTimes(1)
    feed.close()
  })

  it('ends every follower when the stream fails, and refuses new follows', async () => {
    const source = pushSource()
    const order: string[] = []
    const feed = new RemoteSessionFeed(source, 'env', () => order.push('failed'))
    const a = { event: vi.fn(), end: () => order.push('end') }
    await feed.follow('a', a, async () => 7)
    source.fail(new Error('not connected'))
    await flush()
    expect(order).toEqual(['end', 'failed'])
    expect(feed.hasFailed()).toBe(true)
    await expect(feed.follow('a', { event: vi.fn(), end: vi.fn() }, async () => 7)).rejects.toThrow('not connected')
  })

  it('retries the head read on the next follow after it fails', async () => {
    const source = pushSource()
    source.head.mockRejectedValueOnce(new Error('offline'))
    const feed = new RemoteSessionFeed(source, 'env')
    await expect(feed.follow('a', { event: vi.fn(), end: vi.fn() }, async () => 7)).rejects.toThrow('offline')
    await feed.follow('a', { event: vi.fn(), end: vi.fn() }, async () => 7)
    expect(source.subscribe).toHaveBeenCalledTimes(1)
    feed.close()
  })

  it('delivers a harness catalog event and ignores other environment rows', async () => {
    const source = pushSource()
    const feed = new RemoteSessionFeed(source, 'env')
    const catalogs: string[][] = []
    const events: string[] = []
    await feed.observe({
      event: (envelope) => events.push(envelope.aggregateId),
      harnessCatalog: (ids) => catalogs.push([...ids]),
    })
    source.push({ ...envelope(8, 'env', 'environment', 'harness_catalog_changed'), payload: { harnessIds: ['claude', 'acp', 'acp-antigravity'] } })
    source.push({ ...envelope(9, 'env', 'environment', 'provider_changed'), payload: { harnessId: 'claude' } })
    source.push({ ...envelope(10, 'env', 'environment', 'harness_catalog_changed'), payload: { harnessIds: 'acp' } })
    await flush()
    expect(catalogs).toEqual([['claude', 'acp', 'acp-antigravity']])
    expect(events).toEqual([])
    feed.close()
  })
})
