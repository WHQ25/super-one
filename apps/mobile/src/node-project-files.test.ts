import { describe, expect, it, vi } from 'vitest'
import { remoteProjectKey } from '@superone/shared/remote-resource-key'
import { hostProjectRoot } from './project-rpc'
import { freeFileName, listDirectory, makeDirectory, NODE_UPLOAD_MAX_BYTES, nodeFolder, uploadToNodeProject } from './node-project-files'

const NODE_PROJECT = remoteProjectKey('conn-1', '/srv/app')

function client(answers: Record<string, unknown> = {}) {
  const rpc = vi.fn(async (method: string) => answers[method])
  const resolveProject = vi.fn(async () => ({ projectId: 'p-1', environmentId: 'env-node' }))
  return { rpc, resolveProject } as unknown as Parameters<typeof listDirectory>[0] & { rpc: typeof rpc }
}

describe('node project files', () => {
  it('addresses node folders relative to the project root', () => {
    expect(hostProjectRoot(NODE_PROJECT)).toBe('/srv/app')
    expect(hostProjectRoot('/Users/me/app')).toBe('/Users/me/app')
    expect(nodeFolder('/Users/me/app', '/Users/me/app/src')).toBeNull()
    expect(nodeFolder(null, '/srv/app')).toBeNull()
    expect(nodeFolder(NODE_PROJECT, '/srv/app')).toEqual({ projectKey: NODE_PROJECT, relativePath: '' })
    expect(nodeFolder(NODE_PROJECT, '/srv/app/src/lib')).toEqual({ projectKey: NODE_PROJECT, relativePath: 'src/lib' })
    // Same path on the desktop's disk would be a different machine's folder.
    expect(() => nodeFolder(NODE_PROJECT, '/srv/other')).toThrow('outside the node project')
  })

  it('lists a node folder from the node, directories first', async () => {
    const c = client({ 'workspace.listDir': [
      { name: 'z.txt', path: 'src/z.txt', type: 'file' },
      { name: 'b', path: 'src/b', type: 'directory' },
      { name: 'a.txt', path: 'src/a.txt', type: 'file' },
      { name: 'link', path: 'src/link', type: 'symlink' },
    ] })
    await expect(listDirectory(c, '/srv/app/src', NODE_PROJECT)).resolves.toEqual([
      { name: 'b', isDirectory: true }, { name: 'a.txt', isDirectory: false },
      { name: 'link', isDirectory: false }, { name: 'z.txt', isDirectory: false },
    ])
    expect(c.rpc).toHaveBeenCalledWith('workspace.listDir', { relativePath: 'src', projectId: 'p-1' }, { environmentId: 'env-node' })
    await listDirectory(c, '/srv/app', NODE_PROJECT)
    expect(c.rpc).toHaveBeenLastCalledWith('workspace.listDir', { relativePath: '.', projectId: 'p-1' }, { environmentId: 'env-node' })
  })

  it('keeps desktop folders on the desktop', async () => {
    const c = client({ 'files.listDir': { items: [{ name: 'a', isDirectory: true }] } })
    await expect(listDirectory(c, '/Users/me/app', '/Users/me/app')).resolves.toEqual([{ name: 'a', isDirectory: true }])
    expect(c.rpc).toHaveBeenCalledWith('files.listDir', { path: '/Users/me/app', showHidden: true })
    const failing = client({ 'files.mkdir': { error: 'EEXIST' } })
    await expect(makeDirectory(failing, '/Users/me/app', 'x', null)).resolves.toBe('EEXIST')
  })

  it('creates node folders through workspace.mkdir', async () => {
    const c = client()
    await expect(makeDirectory(c, '/srv/app/src', 'new', NODE_PROJECT)).resolves.toBeUndefined()
    expect(c.rpc).toHaveBeenCalledWith('workspace.mkdir', { relativePath: 'src/new', projectId: 'p-1' }, { environmentId: 'env-node' })
    await expect(makeDirectory(c, '/srv/app', '../up', NODE_PROJECT)).resolves.toBe('Invalid directory name')
    expect(c.rpc).toHaveBeenCalledTimes(1)
  })

  it('names an upload like the desktop so nothing is overwritten', () => {
    expect(freeFileName('a.png', new Set(['b.png']))).toBe('a.png')
    expect(freeFileName('a.png', new Set(['a.png', 'a (1).png']))).toBe('a (2).png')
    expect(freeFileName('.env', new Set(['.env']))).toBe('.env (1)')
    expect(freeFileName('README', new Set(['README']))).toBe('README (1)')
  })

  it('uploads into a node folder under a free name', async () => {
    const c = client({ 'workspace.listDir': [{ name: 'photo.jpg', path: 'docs/photo.jpg', type: 'file' }] })
    const saved = await uploadToNodeProject(c, NODE_PROJECT, '/srv/app/docs', { name: 'photo.jpg', size: 3, base64: async () => 'AAAA' })
    expect(saved).toBe('/srv/app/docs/photo (1).jpg')
    expect(c.rpc).toHaveBeenLastCalledWith('workspace.writeFile',
      { relativePath: 'docs/photo (1).jpg', content: 'AAAA', encoding: 'base64', projectId: 'p-1' },
      { timeoutMs: 120_000, environmentId: 'env-node' })
  })

  it('refuses an upload too large for the node route before reading it', async () => {
    const c = client()
    const base64 = vi.fn(async () => '')
    await expect(uploadToNodeProject(c, NODE_PROJECT, '/srv/app', { name: 'big.bin', size: NODE_UPLOAD_MAX_BYTES + 1, base64 }))
      .rejects.toThrow('too large')
    expect(base64).not.toHaveBeenCalled()
    expect(c.rpc).not.toHaveBeenCalled()
  })
})
