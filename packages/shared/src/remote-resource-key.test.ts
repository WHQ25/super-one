import { describe, expect, it } from 'vitest'
import {
  displayHostPath,
  hostPathsEqual,
  normalizeHostPath,
  parseRemoteProjectKey,
  parseRoutedTerminalOwner,
  projectBelongsToHost,
  remoteActiveFileRoot,
  remoteProjectKey,
  routedTerminalOwner,
} from './remote-resource-key'

describe('normalizeHostPath', () => {
  it('collapses dot segments, slash direction, and a trailing slash', () => {
    expect(normalizeHostPath('/work/app/')).toBe('/work/app')
    expect(normalizeHostPath('/work/app/.')).toBe('/work/app')
    expect(normalizeHostPath('/work/app/../app')).toBe('/work/app')
    expect(normalizeHostPath('C:\\work\\app\\.')).toBe('C:/work/app')
    expect(hostPathsEqual('/work/app', '/work/app/.')).toBe(true)
    expect(hostPathsEqual('/work/app', '/work/app/../app')).toBe(true)
    expect(hostPathsEqual('/work/app', '/work/link/app')).toBe(false)
  })
})

describe('remoteActiveFileRoot', () => {
  const project = 'remote:env-1:/work/app'

  it('keeps a lexical alias of the project root on the project key', () => {
    expect(remoteActiveFileRoot(project, '/work/app/.')).toBe(project)
    expect(remoteActiveFileRoot(project, '/work/app/../app')).toBe(project)
    expect(remoteActiveFileRoot(project, '/work/./app/wt')).toBe('remote:env-1:/work/app/wt')
  })
})

describe('remote project keys', () => {
  it('round-trips connection id and host path', () => {
    const key = remoteProjectKey('env-1', '/work/app')
    expect(key).toBe('remote:env-1:/work/app')
    expect(parseRemoteProjectKey(key)).toEqual({ connectionId: 'env-1', path: '/work/app' })
    expect(displayHostPath(key)).toBe('/work/app')
    expect(displayHostPath('/local/only')).toBe('/local/only')
  })

  it('classifies project ownership by host', () => {
    expect(projectBelongsToHost(null, 'local')).toBe(true)
    expect(projectBelongsToHost('/Users/dev/app', 'local')).toBe(true)
    expect(projectBelongsToHost('/Users/dev/app', 'env-1')).toBe(false)
    expect(projectBelongsToHost('remote:env-1:/work/app', 'env-1')).toBe(true)
    expect(projectBelongsToHost('remote:env-1:/work/app', 'env-2')).toBe(false)
    expect(projectBelongsToHost('remote:env-1:/work/app', 'local')).toBe(false)
  })
})

describe('routedTerminalOwner', () => {
  it('names the member and its session, and reads them back', () => {
    const owner = routedTerminalOwner('env-node', 'sess-1')
    expect(owner).toBe('mesh:env-node:sess-1')
    expect(parseRoutedTerminalOwner(owner)).toEqual({ member: 'env-node', sessionId: 'sess-1' })
    expect(parseRoutedTerminalOwner('sess-1')).toBeNull()
    expect(parseRoutedTerminalOwner('mesh::sess-1')).toBeNull()
    expect(parseRoutedTerminalOwner('mesh:env-node:')).toBeNull()
  })
})
