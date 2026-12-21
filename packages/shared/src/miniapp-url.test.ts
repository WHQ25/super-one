import { createHash } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import {
  buildMiniAppUrlHost,
  encodeMiniAppOrigin,
  miniAppInstanceId,
  miniAppPartition,
  miniAppStoreKey,
  NO_PROJECT_KEY,
  parseMiniAppUrlHost,
} from './miniapp-url'

describe('buildMiniAppUrlHost', () => {
  it('builds host with appId and project UUID', () => {
    expect(buildMiniAppUrlHost('hello', 'f3a1b9c2-1234-5678-9abc-def012345678')).toBe(
      'hello.f3a1b9c2-1234-5678-9abc-def012345678',
    )
  })

  it('falls back to no-project key when projectId is null', () => {
    expect(buildMiniAppUrlHost('hello', null)).toBe(`hello.${NO_PROJECT_KEY}`)
  })

  it('falls back to no-project key when projectId is undefined', () => {
    expect(buildMiniAppUrlHost('hello', undefined)).toBe(`hello.${NO_PROJECT_KEY}`)
  })

  it('parses host back into appId and projectId', () => {
    expect(parseMiniAppUrlHost('hello.proj-1')).toEqual({ appId: 'hello', projectId: 'proj-1' })
    expect(parseMiniAppUrlHost('hello')).toEqual({ appId: 'hello', projectId: NO_PROJECT_KEY })
  })
})

describe('environment-scoped miniapp identifiers', () => {
  it('encodes origin deterministically using SHA-256 first 16 hex chars', () => {
    const expected = createHash('sha256').update('env-1\0proj-1').digest('hex').slice(0, 16)
    expect(encodeMiniAppOrigin('env-1', 'proj-1', 'notes')).toBe(`notes.${expected}`)
    expect(encodeMiniAppOrigin('env-1', 'proj-1', 'notes')).toBe(encodeMiniAppOrigin('env-1', 'proj-1', 'notes'))
  })

  it('separates origins across environments and projects', () => {
    const a = encodeMiniAppOrigin('env-1', 'proj-1', 'notes')
    const b = encodeMiniAppOrigin('env-2', 'proj-1', 'notes')
    const c = encodeMiniAppOrigin('env-1', 'proj-2', 'notes')
    expect(a).not.toBe(b)
    expect(a).not.toBe(c)
    expect(b).not.toBe(c)
  })

  it('uses NO_PROJECT_KEY when projectId is null or undefined', () => {
    const expected = createHash('sha256').update(`env-1\0${NO_PROJECT_KEY}`).digest('hex').slice(0, 16)
    expect(encodeMiniAppOrigin('env-1', null, 'notes')).toBe(`notes.${expected}`)
    expect(encodeMiniAppOrigin('env-1', undefined, 'notes')).toBe(`notes.${expected}`)
  })

  it('builds partition deterministically using SHA-256 first 12 hex chars of environmentId', () => {
    const expected = createHash('sha256').update('env-remote').digest('hex').slice(0, 12)
    expect(miniAppPartition('env-remote', 'notes')).toBe(`persist:miniapp-notes-${expected}`)
    expect(miniAppPartition('env-other', 'notes')).not.toBe(miniAppPartition('env-remote', 'notes'))
  })

  it('builds instanceId and storeKey consistently', () => {
    expect(miniAppInstanceId('proj-1', 'notes')).toBe('proj-1:notes')
    expect(miniAppInstanceId(null, 'notes')).toBe(`${NO_PROJECT_KEY}:notes`)
    expect(miniAppStoreKey('env-1', 'proj-1', 'notes')).toBe('env-1:proj-1:notes')
    expect(miniAppStoreKey('env-1', undefined, 'notes')).toBe(`env-1:${NO_PROJECT_KEY}:notes`)
  })
})
