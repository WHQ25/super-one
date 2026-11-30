import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EnvironmentEventEnvelope, SessionStreamFrame } from '@superone/shared/environment'
import { openNodeDatabase, setMeta, type NodeDatabase } from '../db'
import { EventLog } from '../session/event-log'
import { CATCH_UP_MAX_ROWS, openEventStream, type EventStreamCursor } from './event-stream'

const dbs: NodeDatabase[] = []
afterEach(() => { for (const db of dbs.splice(0)) db.close() })

function log(): EventLog {
  const db = openNodeDatabase(':memory:')
  dbs.push(db)
  return new EventLog(db, 'env')
}

/** A host over `events`, paging two durable events at a time. */
function source(events: EventLog) {
  return {
    listEventsAfter: (after: string) => events.listAfter(after, 2),
    streamEpoch: () => events.epoch,
    streamingAfter: (sessionId: string, version: number) => events.streamingAfter(sessionId, version),
    streamingEvents: () => events.streaming(),
    snapshotSequence: () => events.headSequence(),
    onEventsAppended: (fn: (envelope: EnvironmentEventEnvelope) => void) => events.onAppend(fn),
    viewEvent: (envelope: EnvironmentEventEnvelope) => envelope,
  }
}

const durable = (events: EventLog, sessionId: string, n: number) =>
  events.appendSession({ sessionId, eventType: 'session.agent_event', payload: { event: { type: 'status_change', status: 'streaming' }, n } })
const text = (events: EventLog, sessionId: string, messageId: string, chunk: string) =>
  events.appendSession({ sessionId, eventType: 'session.agent_event', payload: { event: { type: 'content_delta', messageId, delta: { type: 'text', text: chunk } } } })
const complete = (events: EventLog, sessionId: string, messageId: string) =>
  events.appendSession({ sessionId, eventType: 'session.agent_event', payload: { event: { type: 'message_complete', messageId } } })

const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve))

function open(events: EventLog, cursor: EventStreamCursor, filter = {}, batchMs?: number) {
  const frames: SessionStreamFrame[] = []
  const stream = openEventStream({ source: source(events), environmentId: 'env', reader: { clientSessionId: 'c' }, cursor, filter, push: (f) => { frames.push(f) }, batchMs })
  const close = () => stream.close()
  const setTopics = stream.setTopics
  const texts = () => frames.flatMap((f) => f.events).map((e) => (e.payload as { event: { delta?: { text: string } } }).event.delta?.text).filter(Boolean)
  return { frames, close, texts, setTopics }
}

describe('openEventStream', () => {
  it('stops a replay far behind at the head and has the reader recover its topics', () => {
    const events = log()
    durable(events, 's1', 1)
    const other = durable(events, 'other', 2)
    // An endless log of another session's events: only the row budget ends the read.
    const read = vi.spyOn(events, 'listAfter').mockImplementation(() => Array.from({ length: 1000 }, () => other))
    const topics = [{ kind: 'session' as const, environmentId: 'env', sessionId: 's1' }, { kind: 'terminal' as const, environmentId: 'env', terminalId: 't1' }]
    const { frames } = open(events, { afterSequence: '0' }, { topics })
    expect(read).toHaveBeenCalledTimes(CATCH_UP_MAX_ROWS / 1000)
    expect(frames).toEqual([{ sequence: events.headSequence(), epoch: events.epoch, events: [], resnapshot: ['s1'], recover: topics }])
  })

  it('does not read the log for topics no logged event belongs to', () => {
    const events = log()
    durable(events, 's1', 1)
    const read = vi.spyOn(events, 'listAfter')
    const { frames } = open(events, { afterSequence: '0' }, {
      topics: [{ kind: 'terminalList', environmentId: 'env' }, { kind: 'drafts', environmentId: 'env' }],
    })
    expect(read).not.toHaveBeenCalled()
    expect(frames).toEqual([])
  })

  it('resnapshots when the cursor is older than retained history', () => {
    const db = openNodeDatabase(':memory:')
    dbs.push(db)
    const events = new EventLog(db, 'env')
    durable(events, 's1', 1)
    durable(events, 's1', 2)
    durable(events, 's1', 3)
    setMeta(db, 'event_retention_floor', '2')

    const { frames } = open(events, { afterSequence: '0' }, {
      topics: [{ kind: 'session', environmentId: 'env', sessionId: 's1' }],
    })

    expect(frames[0]?.events).toEqual([])
    expect(frames[0]?.resnapshot).toEqual(['s1'])
    expect(frames[0]?.sequence).toBe('3')
    expect(frames[0]?.recover).toEqual([{ kind: 'session', environmentId: 'env', sessionId: 's1' }])
  })

  it('catches up from the cursor in pages, then pushes new events as they commit', async () => {
    const events = log()
    for (let n = 1; n <= 3; n++) durable(events, 's1', n)
    const { frames } = open(events, { afterSequence: '1' })

    expect(frames.map((f) => f.events.map((e) => e.sequence))).toEqual([['2', '3']])

    durable(events, 's1', 4)
    durable(events, 's1', 5)
    expect(frames).toHaveLength(1)
    await flush()
    expect(frames.map((f) => f.sequence)).toEqual(['3', '5'])
    expect(frames.every((f) => f.epoch === events.epoch)).toBe(true)
  })

  it('filters by aggregate and still advances the cursor past dropped events', async () => {
    const events = log()
    const { frames } = open(events, { afterSequence: '0' }, { aggregateIds: new Set(['s1']) })

    durable(events, 's2', 1)
    durable(events, 's1', 2)
    durable(events, 's2', 3)
    await flush()

    expect(frames).toEqual([expect.objectContaining({ sequence: '3', events: [expect.objectContaining({ aggregateId: 's1' })] })])
  })

  it('stops pushing once closed', async () => {
    const events = log()
    const { frames, close } = open(events, { afterSequence: '0' })
    close()
    durable(events, 's1', 1)
    await flush()
    expect(frames).toEqual([])
  })

  it('streams text deltas live without storing them, in order with durable events', async () => {
    const events = log()
    const { frames, texts } = open(events, { afterSequence: '0' })
    durable(events, 's1', 1)
    text(events, 's1', 'm1', 'a')
    text(events, 's1', 'm1', 'b')
    await flush()

    expect(texts()).toEqual(['a', 'b'])
    expect(frames.flatMap((f) => f.events.map((e) => e.sessionVersion))).toEqual([1, 2, 3])
    expect(events.listAfter('0')).toHaveLength(1)
  })

  it('resumes a session above its version: missed text from the ring, merged with durable events', () => {
    const events = log()
    durable(events, 's1', 1)
    text(events, 's1', 'm1', 'a')
    // The reader saw up to here.
    text(events, 's1', 'm1', 'b')
    durable(events, 's1', 2)
    text(events, 's1', 'm1', 'c')

    const { frames, texts } = open(events, { afterSequence: '1', epoch: events.epoch, versions: { s1: 2 } })
    expect(texts()).toEqual(['b', 'c'])
    expect(frames.flatMap((f) => f.events.map((e) => e.sessionVersion))).toEqual([3, 4, 5])
    expect(frames.some((f) => f.resnapshot)).toBe(false)
  })

  it('names a session to resnapshot when its missed text is committed away, and streams it on from there', async () => {
    const events = log()
    text(events, 's1', 'm1', 'a')
    text(events, 's1', 'm1', 'b')
    complete(events, 's1', 'm1')

    const { frames, texts } = open(events, { afterSequence: '0', epoch: events.epoch, versions: { s1: 1 } })
    expect(frames[0]?.resnapshot).toEqual(['s1'])
    expect(frames[0]?.recover).toEqual([{ kind: 'session', environmentId: 'env', sessionId: 's1' }])
    expect(frames.flatMap((f) => f.events)).toEqual([])

    text(events, 's1', 'm2', 'c')
    await flush()
    expect(texts()).toEqual(['c'])
  })

  it('names every known session to resnapshot after the node restarted', () => {
    const events = log()
    durable(events, 's1', 1)
    const { frames } = open(events, { afterSequence: '1', epoch: 'previous-process', versions: { s1: 1, s2: 4 } })
    expect(frames[0]?.resnapshot?.sort()).toEqual(['s1', 's2'])
  })

  it('starts a reader without versions at the streaming events after its cursor', () => {
    const events = log()
    text(events, 's1', 'm1', 'before')
    durable(events, 's1', 1)
    text(events, 's1', 'm1', 'after')
    const { texts } = open(events, { afterSequence: '1' })
    expect(texts()).toEqual(['after'])
  })

  it('follows only the subscribed topics, a wildcard covering every session', async () => {
    const events = log()
    durable(events, 's1', 1)
    durable(events, 's2', 2)
    const one = open(events, { afterSequence: '0' }, { topics: [{ kind: 'session', environmentId: 'env', sessionId: 's2' }] })
    const all = open(events, { afterSequence: '0' }, { topics: [{ kind: 'session', environmentId: 'env', sessionId: '*' }] })
    const elsewhere = open(events, { afterSequence: '0' }, { topics: [{ kind: 'session', environmentId: 'other', sessionId: '*' }] })
    durable(events, 's1', 3)
    await flush()
    expect(one.frames.flatMap((f) => f.events.map((e) => e.aggregateId))).toEqual(['s2'])
    expect(all.frames.flatMap((f) => f.events.map((e) => e.aggregateId))).toEqual(['s1', 's2', 's1'])
    expect(elsewhere.frames.flatMap((f) => f.events)).toEqual([])
    // The cursor still moves past what the topic filter dropped.
    expect(one.frames.at(-1)?.sequence).toBe('2')
  })

  it('names only the subscribed topics to recover after the node restarted', () => {
    const events = log()
    const { frames } = open(events, { afterSequence: '0', epoch: 'previous-process', versions: { s1: 1, s2: 4 } }, {
      topics: [{ kind: 'session', environmentId: 'env', sessionId: 's2' }],
    })
    expect(frames[0]?.recover).toEqual([{ kind: 'session', environmentId: 'env', sessionId: 's2' }])
  })
})

describe('openEventStream flow control', () => {
  function flowControl(budgetBytes: number) {
    let congested = false
    const listeners = new Set<() => void>()
    return {
      flow: { congested: () => congested, onDrain: (l: () => void) => { listeners.add(l); return () => listeners.delete(l) }, budgetBytes },
      setCongested(value: boolean) {
        congested = value
        if (!value) for (const l of listeners) l()
      },
    }
  }

  function openWithFlow(events: EventLog, budgetBytes: number) {
    const control = flowControl(budgetBytes)
    const frames: SessionStreamFrame[] = []
    openEventStream({ source: source(events), environmentId: 'env', reader: { clientSessionId: 'c' }, cursor: { afterSequence: '0' }, filter: {}, push: (f) => { frames.push(f) }, flow: control.flow })
    return { frames, control }
  }

  it('holds events while the link is congested and sends them on drain', async () => {
    const events = log()
    const { frames, control } = openWithFlow(events, 1_000_000)
    control.setCongested(true)
    text(events, 's1', 'm', 'a')
    text(events, 's1', 'm', 'b')
    await flush()
    expect(frames).toEqual([])
    control.setCongested(false)
    expect(frames.flatMap((f) => f.events).map((e) => (e.payload as { event: { delta: { text: string } } }).event.delta.text)).toEqual(['a', 'b'])
    expect(frames[0]!.resnapshot).toBeUndefined()
  })

  it('past the budget, drops held streaming events for a resnapshot and keeps durable ones', async () => {
    const events = log()
    const { frames, control } = openWithFlow(events, 500)
    control.setCongested(true)
    for (let i = 0; i < 20; i++) text(events, 's1', 'm', `chunk-${i}`)
    complete(events, 's1', 'm')
    text(events, 's1', 'm2', 'dropped too')
    control.setCongested(false)
    const frame = frames.at(-1)!
    expect(frame.resnapshot).toEqual(['s1'])
    expect(frame.recover).toEqual([{ kind: 'session', environmentId: 'env', sessionId: 's1' }])
    expect(frame.events.every((e) => !e.ephemeral)).toBe(true)
    expect(frame.events.map((e) => (e.payload as { event: { type: string } }).event.type)).toContain('message_complete')

    text(events, 's1', 'm3', 'after')
    await flush()
    expect(frames.at(-1)!.events.map((e) => (e.payload as { event: { delta?: { text: string } } }).event.delta?.text)).toEqual(['after'])
  })
})

describe('openEventStream topic changes', () => {
  it('follows a topic added in place from then on, and stops one removed', async () => {
    const events = log()
    const { frames, setTopics } = open(events, { afterSequence: '0' }, { topics: [{ kind: 'sessionList', environmentId: 'env' }] })
    events.appendSession({ sessionId: 's1', eventType: 'session.created', payload: {} })
    durable(events, 's1', 1)
    await flush()
    expect(frames.flatMap((f) => f.events.map((e) => e.eventType))).toEqual(['session.created'])

    setTopics([{ kind: 'session', environmentId: 'env', sessionId: 's1' }])
    durable(events, 's1', 2)
    await flush()
    expect(frames.at(-1)!.events.map((e) => (e.payload as { n: number }).n)).toEqual([2])

    setTopics([])
    durable(events, 's1', 3)
    await flush()
    expect(frames.at(-1)!.events.map((e) => (e.payload as { n: number }).n)).toEqual([2])
  })
})

describe('openEventStream batching', () => {
  afterEach(() => { vi.useRealTimers() })

  it('lets deltas and bookkeeping wait to share a frame, and sends them with the next event that cannot wait', async () => {
    vi.useFakeTimers()
    const events = log()
    const { frames, texts } = open(events, { afterSequence: '0' }, {}, 33)
    text(events, 's1', 'm1', 'a')
    events.appendSession({ sessionId: 's1', eventType: 'session.agent_event', payload: { event: { type: 'message_usage', messageId: 'm1' } } })
    text(events, 's1', 'm1', 'b')
    await flush()
    expect(frames).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(33)
    expect(frames).toHaveLength(1)
    expect(texts()).toEqual(['a', 'b'])
    expect(frames[0]!.sequence).toBe('1')

    text(events, 's1', 'm1', 'c')
    complete(events, 's1', 'm1')
    await flush()
    expect(frames).toHaveLength(2)
    expect(frames[1]!.events.map((e) => (e.payload as { event: { type: string } }).event.type)).toEqual(['content_delta', 'message_complete'])
    await vi.advanceTimersByTimeAsync(33)
    expect(frames).toHaveLength(2)
  })
})
