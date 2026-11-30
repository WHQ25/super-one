import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openNodeDatabase, type NodeDatabase } from '../db/database'
import {
  assertNotPeeredElsewhere,
  describeLaunchedPeer,
  detachSpawnChild,
  readCallerMailbox,
  resolveSendChannel,
} from './mailbox'
import { CollaborationStore } from './store'
import { DETACHED_FROM_PARENT, HANDOFF_NO_MAILBOX } from './text'
import { CollaborationWakeQueue } from './wake-queue'

let db: NodeDatabase
let store: CollaborationStore
const titles: Record<string, string> = { parent: 'Parent task', peer: 'Existing review' }
const sessionTitle = (id: string) => titles[id] ?? null

beforeEach(() => {
  db = openNodeDatabase(':memory:')
  store = new CollaborationStore(db)
})

afterEach(() => {
  db.close()
})

function spawn(parent: string, child: string, title = 'Ada') {
  const grantId = store.createGrant({
    kind: 'spawn', parentSessionId: parent, agentId: 'claude-base', config: { launchId: `${parent}-${child}`, title },
  })
  store.bindStartedSession(store.grantById(grantId)!, child, { title })
  return grantId
}

function link(initiator: string, peer: string, started = true) {
  const grantId = store.createGrant({
    kind: 'link', parentSessionId: initiator, childSessionId: peer, agentId: '',
    config: { launchId: `${initiator}-${peer}`, title: 'Peer' },
  })
  if (started) store.markStarted(grantId)
  return grantId
}

function send(from: string, to: string | undefined, content: string) {
  const channel = resolveSendChannel(store, from, to, sessionTitle)
  store.appendMessage({
    grantId: channel.grant.grant_id,
    senderSessionId: from,
    recipientSessionId: channel.peer.sessionId,
    content,
  })
  return channel
}

describe('resolveSendChannel', () => {
  it('lets a spawn child reach its parent without naming it', () => {
    spawn('parent', 'child')
    const channel = send('child', undefined, 'done')
    expect(channel.peer).toMatchObject({ sessionId: 'parent', relation: 'parent', title: 'Parent task' })
  })

  it('requires `to` once the caller has several peers and lists them', () => {
    spawn('parent', 'child-a', 'Ada')
    spawn('parent', 'child-b', 'Bo')
    expect(() => resolveSendChannel(store, 'parent', undefined, sessionTitle))
      .toThrow(/child-a .*child-b/)
    expect(send('parent', 'child-b', 'hi').peer).toMatchObject({ sessionId: 'child-b', title: 'Bo', relation: 'child' })
  })

  it('resolves legacy grant config without concatenating role', () => {
    const grantId = store.createGrant({
      kind: 'spawn',
      parentSessionId: 'parent',
      agentId: 'claude-base',
      config: { launchId: 'legacy-1', name: 'Ada', role: 'Dev' },
    })
    store.bindStartedSession(store.grantById(grantId)!, 'legacy-child', { name: 'Ada', role: 'Dev' })
    const grant = store.grantById(grantId)!
    expect(describeLaunchedPeer(grant).title).toBe('Ada')
  })

  it('opens a link channel only once the link is started, for both sides', () => {
    const grantId = link('parent', 'peer', false)
    expect(() => resolveSendChannel(store, 'parent', 'peer', sessionTitle)).toThrow(/not one of your collaboration peers/)
    store.markStarted(grantId)
    expect(send('parent', 'peer', 'hi').peer.relation).toBe('link')
    expect(send('peer', undefined, 'yo').peer).toMatchObject({ sessionId: 'parent', relation: 'link', title: 'Parent task' })
  })

  it('lets several sessions link the same peer, each over its own channel', () => {
    link('lead-a', 'peer')
    link('lead-b', 'peer')
    expect(send('lead-a', 'peer', 'from a').peer.sessionId).toBe('peer')
    expect(send('lead-b', 'peer', 'from b').peer.sessionId).toBe('peer')
    expect(() => resolveSendChannel(store, 'peer', undefined, sessionTitle)).toThrow(/lead-a .*lead-b/)
    expect(send('peer', 'lead-b', 'to b').grant.parent_session_id).toBe('lead-b')
  })

  it('keeps the parent as a linked spawn child\'s default recipient', () => {
    spawn('parent', 'child')
    link('lead', 'child')
    expect(send('child', undefined, 'done').peer).toMatchObject({ sessionId: 'parent', relation: 'parent' })
    expect(send('child', 'lead', 'answer').peer).toMatchObject({ sessionId: 'lead', relation: 'link' })
    expect(send('lead', 'child', 'question').peer.relation).toBe('link')
  })

  it('explains that a handoff has no mailbox', () => {
    const grantId = store.createGrant({
      kind: 'handoff', parentSessionId: 'parent', agentId: 'claude-base', config: { launchId: 'h' },
    })
    store.bindStartedSession(store.grantById(grantId)!, 'sibling', {})
    expect(() => resolveSendChannel(store, 'parent', 'sibling', sessionTitle)).toThrow(HANDOFF_NO_MAILBOX)
    expect(() => resolveSendChannel(store, 'sibling', 'parent', sessionTitle)).toThrow(HANDOFF_NO_MAILBOX)
  })

  it('refuses a stranger and names the real peers', () => {
    spawn('parent', 'child')
    expect(() => resolveSendChannel(store, 'parent', 'stranger', sessionTitle))
      .toThrow(/stranger is not one of your collaboration peers\. Your peers: child/)
    expect(() => resolveSendChannel(store, 'loner', undefined, sessionTitle)).toThrow(/no collaboration peers/)
  })
})

describe('readCallerMailbox', () => {
  it('drains every peer and always lists peers', () => {
    spawn('parent', 'child')
    link('parent', 'peer')
    send('child', undefined, 'from child')
    send('peer', 'parent', 'from peer')

    const first = readCallerMailbox(store, 'parent', {}, sessionTitle)
    expect(first.messages.map((m) => [m.fromSessionId, m.from.relation, m.content])).toEqual([
      ['child', 'child', 'from child'],
      ['peer', 'link', 'from peer'],
    ])
    expect(first.peers.map((p) => p.sessionId)).toEqual(['child', 'peer'])

    const again = readCallerMailbox(store, 'parent', {}, sessionTitle)
    expect(again.messages).toEqual([])
    expect(again.peers).toHaveLength(2)
  })

  it('reads only the requested peers and leaves the rest unread', () => {
    spawn('parent', 'child')
    link('parent', 'peer')
    send('child', undefined, 'from child')
    send('peer', 'parent', 'from peer')

    expect(readCallerMailbox(store, 'parent', { from: ['peer'] }, sessionTitle).messages.map((m) => m.content))
      .toEqual(['from peer'])
    expect(readCallerMailbox(store, 'parent', {}, sessionTitle).messages.map((m) => m.content))
      .toEqual(['from child'])
    expect(() => readCallerMailbox(store, 'parent', { from: ['stranger'] }, sessionTitle))
      .toThrow(/Not your collaboration peers: stranger/)
  })

  describe('within its budget', () => {
    const contents = (limit: number, deferAck = false) =>
      readCallerMailbox(store, 'parent', { limit, deferAck }, sessionTitle).messages.map((m) => m.content)

    it('returns at most `limit` messages even with more peers than that, and the rest later', () => {
      for (const child of ['a', 'b', 'c']) {
        spawn('parent', child)
        send(child, undefined, `${child}1`)
      }
      expect(contents(2)).toEqual(['a1', 'b1'])
      expect(contents(2)).toEqual(['c1'])
      expect(contents(2)).toEqual([])
    })

    it('shares the budget across peers so a busy one cannot starve the others', () => {
      spawn('parent', 'a')
      spawn('parent', 'b')
      for (let n = 1; n <= 3; n++) send('a', undefined, `a${n}`)
      send('b', undefined, 'b1')
      expect(contents(2)).toEqual(['a1', 'b1'])
      send('a', undefined, 'a4')
      send('b', undefined, 'b2')
      expect(contents(3)).toEqual(['a2', 'a3', 'b2'])
      expect(contents(1)).toEqual(['a4'])
    })

    it('loads only the bodies it returns, however large the backlog', () => {
      for (let n = 0; n < 40; n++) {
        spawn('parent', `c${n}`)
        for (let m = 0; m < 30; m++) send(`c${n}`, undefined, 'x'.repeat(1_000))
      }
      let bodies = 0
      const counting = new Proxy(db, {
        get(target, key) {
          if (key !== 'prepare') return Reflect.get(target, key, target)
          return (sql: string) => {
            const statement = target.prepare(sql)
            if (!/\bcontent\b/.test(sql)) return statement
            return new Proxy(statement, {
              get(stmt, method) {
                const value = Reflect.get(stmt, method, stmt)
                if (method !== 'get' && method !== 'all') return typeof value === 'function' ? value.bind(stmt) : value
                return (...args: unknown[]) => {
                  const result = value.apply(stmt, args)
                  bodies += Array.isArray(result) ? result.length : result ? 1 : 0
                  return result
                }
              },
            })
          }
        },
      })
      const read = readCallerMailbox(new CollaborationStore(counting), 'parent', { limit: 10 }, sessionTitle)
      expect(read.messages).toHaveLength(10)
      expect(bodies).toBeLessThanOrEqual(10)
    })

    it('acknowledges only the prefix it returned', () => {
      spawn('parent', 'a')
      for (let n = 1; n <= 3; n++) send('a', undefined, `a${n}`)
      const read = readCallerMailbox(store, 'parent', { limit: 1, deferAck: true }, sessionTitle)
      expect(read.messages.map((m) => m.content)).toEqual(['a1'])
      store.ackMailbox('parent', read.acks)
      expect(contents(5)).toEqual(['a2', 'a3'])
    })
  })

  describe('with a deferred acknowledgement', () => {
    const read = () => readCallerMailbox(store, 'parent', { deferAck: true }, sessionTitle)
    const contents = (result: ReturnType<typeof read>) => result.messages.map((m) => m.content)

    it('returns the same messages again until they are acknowledged', () => {
      spawn('parent', 'child')
      send('child', undefined, 'one')
      const first = read()
      // The reply never reached the reader.
      const again = read()
      expect(again.messages.map((m) => m.messageId)).toEqual(first.messages.map((m) => m.messageId))
      store.ackMailbox('parent', again.acks)
      expect(read().messages).toEqual([])
    })

    it('acknowledges only the batch it returned, not messages that arrived after', () => {
      spawn('parent', 'child')
      send('child', undefined, 'one')
      const first = read()
      send('child', undefined, 'two')
      store.ackMailbox('parent', first.acks)
      expect(contents(read())).toEqual(['two'])
    })

    it('never moves the cursor back when overlapping reads are acknowledged out of order', () => {
      spawn('parent', 'child')
      send('child', undefined, 'one')
      const older = read()
      send('child', undefined, 'two')
      const newer = read()
      expect(contents(newer)).toEqual(['one', 'two'])
      store.ackMailbox('parent', newer.acks)
      store.ackMailbox('parent', older.acks)
      expect(read().messages).toEqual([])
    })
  })
})

describe('detachSpawnChild', () => {
  const wakeStates = () => Object.fromEntries((db.prepare('SELECT session_id, notification_id, state FROM collaboration_wakes').all() as
    Array<{ session_id: string; notification_id: string; state: string }>).map((row) => [`${row.session_id}/${row.notification_id}`, row.state]))

  function queue() {
    // Never admits, so every enqueued wake stays queued.
    const wakes = new CollaborationWakeQueue(db, { admit: async () => {}, canAdmit: () => false, warn: () => {} })
    return wakes
  }

  it('closes the channel both ways, hands over unread mail, and withdraws its queued wakes', () => {
    const wakes = queue()
    spawn('parent', 'child')
    spawn('parent', 'other', 'Bo')
    send('child', undefined, 'final report')
    send('parent', 'child', 'please also check X')
    wakes.enqueue('parent', 'collab-stop:child:1', 'child stopped')
    wakes.enqueue('parent', 'collab-stop:other:1', 'other stopped')
    const messageIds = store.messageIdsOf(store.spawnGrantForChild('child')!.grant_id)
    for (const id of messageIds) {
      wakes.enqueue('parent', `collab-message:${id}`, 'mail')
      wakes.enqueue('child', `collab-message:${id}`, 'mail')
    }

    const result = detachSpawnChild(store, wakes, 'parent', 'child', sessionTitle)

    expect(result).toMatchObject({ status: 'detached', sessionId: 'child', title: 'Ada' })
    expect(result.messages?.map((message) => message.content)).toEqual(['final report'])
    expect(() => resolveSendChannel(store, 'child', undefined, sessionTitle)).toThrow(DETACHED_FROM_PARENT)
    expect(() => resolveSendChannel(store, 'child', 'parent', sessionTitle)).toThrow(DETACHED_FROM_PARENT)
    expect(() => resolveSendChannel(store, 'parent', 'child', sessionTitle)).toThrow(/detached session child.*mode: "link"/)
    expect(readCallerMailbox(store, 'parent', {}, sessionTitle).peers.map((peer) => peer.sessionId)).toEqual(['other'])
    // An independent top-level session now, outside the parent's hierarchy.
    expect(store.spawnGrantForChild('child')).toBeNull()
    expect(store.isSpawnChild('child')).toBe(false)
    expect(store.detachedGrantFor('child')).toMatchObject({ parent_session_id: 'parent', kind: 'handoff' })
    // The parent's unread mail to the child is settled, not left unreadable.
    expect(store.peekMailbox('child', [store.detachedGrantFor('child')!.grant_id], 10)).toEqual([])
    const states = wakeStates()
    expect(states['parent/collab-stop:child:1']).toBe('cancelled')
    expect(states['parent/collab-stop:other:1']).toBe('queued')
    for (const id of messageIds) {
      expect(states[`parent/collab-message:${id}`]).toBe('cancelled')
      expect(states[`child/collab-message:${id}`]).toBe('cancelled')
    }
    wakes.dispose()
  })

  it('is idempotent and refuses sessions that are not the caller\'s spawn children', () => {
    const wakes = queue()
    spawn('parent', 'child')
    link('parent', 'peer')
    detachSpawnChild(store, wakes, 'parent', 'child', sessionTitle)
    expect(detachSpawnChild(store, wakes, 'parent', 'child', sessionTitle)).toMatchObject({ alreadyDetached: true })
    expect(() => detachSpawnChild(store, wakes, 'parent', 'peer', sessionTitle)).toThrow(/not a spawn child of yours/)
    expect(() => detachSpawnChild(store, wakes, 'child', 'parent', sessionTitle)).toThrow(/not a spawn child of yours/)
    wakes.dispose()
  })

  it('withdraws stop wakes named after the sessions the child continues', () => {
    const wakes = queue()
    spawn('parent', 'child')
    wakes.enqueue('parent', 'collab-stop:child:1', 'child stopped')
    store.continueSession('child', 'child-next')
    detachSpawnChild(store, wakes, 'parent', 'child', sessionTitle)
    expect(wakeStates()['parent/collab-stop:child:1']).toBe('cancelled')
    expect(store.detachedGrantFor('child-next')).not.toBeNull()
    wakes.dispose()
  })

  it('lets a later link reconnect the former parent and child', () => {
    const wakes = queue()
    spawn('parent', 'child')
    detachSpawnChild(store, wakes, 'parent', 'child', sessionTitle)
    expect(() => assertNotPeeredElsewhere(store, 'parent', 'child')).not.toThrow()
    link('parent', 'child')
    expect(send('child', undefined, 'back').peer).toMatchObject({ sessionId: 'parent', relation: 'link' })
    expect(send('parent', 'child', 'hi').peer).toMatchObject({ sessionId: 'child', relation: 'link' })
    wakes.dispose()
  })
})

describe('assertNotPeeredElsewhere', () => {
  it('rejects a second channel to an existing peer but keeps own links re-requestable', () => {
    link('peer', 'parent')
    expect(() => assertNotPeeredElsewhere(store, 'parent', 'peer')).toThrow(/already one of your collaboration peers/)
    link('other', 'target')
    expect(() => assertNotPeeredElsewhere(store, 'other', 'target')).not.toThrow()
  })
})

describe('CollaborationStore.lastMessageTimes', () => {
  it('reports when a session last sent and received, across channels', () => {
    spawn('parent', 'child')
    expect(store.lastMessageTimes('child')).toEqual({ sentAt: null, receivedAt: null })
    send('parent', 'child', 'task update')
    const afterReceive = store.lastMessageTimes('child')
    expect(afterReceive.sentAt).toBeNull()
    expect(afterReceive.receivedAt).not.toBeNull()
    send('child', undefined, 'done')
    const afterSend = store.lastMessageTimes('child')
    expect(afterSend.sentAt! >= afterReceive.receivedAt!).toBe(true)
    expect(store.lastMessageTimes('parent').receivedAt).toBe(afterSend.sentAt)
  })
})
