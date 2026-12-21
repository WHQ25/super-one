import { describe, expect, it } from 'vitest'
import {
  isTopicWildcard,
  readTopicRef,
  sameTopic,
  TOPIC_KINDS,
  topicHasLoggedEvents,
  topicKey,
  topicWildcardKey,
} from './topics'

describe('miniapp topics', () => {
  it('includes miniappHosts and miniapp in TOPIC_KINDS', () => {
    expect(TOPIC_KINDS).toContain('miniappHosts')
    expect(TOPIC_KINDS).toContain('miniapp')
  })

  it('parses miniappHosts and miniapp topic refs from wire input', () => {
    expect(readTopicRef({ kind: 'miniappHosts', environmentId: 'env-1' })).toEqual({
      kind: 'miniappHosts',
      environmentId: 'env-1',
    })
    expect(readTopicRef({ kind: 'miniapp', environmentId: 'env-1', instanceId: 'proj-1:notes' })).toEqual({
      kind: 'miniapp',
      environmentId: 'env-1',
      instanceId: 'proj-1:notes',
    })
    expect(readTopicRef({ kind: 'miniapp', environmentId: 'env-1' })).toBeNull()
    expect(readTopicRef({ kind: 'miniappHosts' })).toBeNull()
  })

  it('computes keys, equality, and live-only classification', () => {
    const hosts = { kind: 'miniappHosts' as const, environmentId: 'env-1' }
    const app = { kind: 'miniapp' as const, environmentId: 'env-1', instanceId: 'proj-1:notes' }
    expect(topicKey(hosts)).toBe('miniappHosts:env-1')
    expect(topicKey(app)).toBe('miniapp:env-1:proj-1:notes')
    expect(sameTopic(app, { kind: 'miniapp', environmentId: 'env-1', instanceId: 'proj-1:notes' })).toBe(true)
    expect(isTopicWildcard(app)).toBe(false)
    expect(topicWildcardKey(app)).toBeNull()
    expect(topicHasLoggedEvents(hosts)).toBe(false)
    expect(topicHasLoggedEvents(app)).toBe(false)
  })
})
