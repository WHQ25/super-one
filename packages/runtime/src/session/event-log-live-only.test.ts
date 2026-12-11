import { afterEach, describe, expect, it } from 'vitest'
import type { EnvironmentEventEnvelope } from '@superone/shared/environment'
import { openNodeDatabase, type NodeDatabase } from '../db/database'
import { EventLog } from './event-log'

const dbs: NodeDatabase[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
})

describe('EventLog live-only session events', () => {
  it('publishes a mod audio clip live without storing or replaying it', () => {
    const db = openNodeDatabase(':memory:')
    dbs.push(db)
    const log = new EventLog(db, 'env')
    const seen: EnvironmentEventEnvelope[] = []
    log.onAppend((envelope) => seen.push(envelope))

    const piece = { event: { type: 'mod_audio', frame: { op: 'piece', clipId: 'c', index: 0, of: 1, data: 'AAAA' } } }
    const live = log.appendSession({ sessionId: 's', eventType: 'session.agent_event', payload: piece })
    const durable = log.appendSession({ sessionId: 's', eventType: 'session.agent_event', payload: { event: { type: 'mod_invalidate' } } })

    expect(seen.map((e) => e.eventType)).toEqual(['session.agent_event', 'session.agent_event'])
    expect(live.ephemeral).toBe(true)
    expect(durable.sessionVersion).toBeGreaterThan(live.sessionVersion!)
    const stored = db.prepare('SELECT payload_json FROM environment_events').all() as { payload_json: string }[]
    expect(stored.map((row) => JSON.parse(row.payload_json).event.type)).toEqual(['mod_invalidate'])
    expect(log.streaming()).toEqual([])
    expect(log.streamingAfter('s', 0) ?? []).toEqual([])
  })

  it('publishes a runtime handoff wait live without storing it', () => {
    const db = openNodeDatabase(':memory:')
    dbs.push(db)
    const log = new EventLog(db, 'env')
    const seen: EnvironmentEventEnvelope[] = []
    log.onAppend((envelope) => seen.push(envelope))

    const wait = log.appendSession({ sessionId: 's', eventType: 'session.agent_event', payload: { event: { type: 'runtime_handoff', waiting: true } } })

    expect(seen).toHaveLength(1)
    expect(wait.ephemeral).toBe(true)
    expect(db.prepare('SELECT payload_json FROM environment_events').all()).toEqual([])
  })
})
