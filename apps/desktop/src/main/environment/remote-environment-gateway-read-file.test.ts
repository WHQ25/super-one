import { describe, expect, it, vi } from 'vitest'
import { RemoteEnvironmentGateway } from './remote-environment-gateway'
import type { NodeRpcClient } from './node-rpc-client'

const project = { environmentId: 'env-1', projectId: 'proj-1' }

function gateway(answer: Record<string, unknown>) {
  const rpc = vi.fn(async () => answer)
  return { workspace: new RemoteEnvironmentGateway({ rpc } as unknown as NodeRpcClient).workspace, rpc }
}

describe('RemoteEnvironmentGateway workspace.readFile', () => {
  it('sends the blob ids of a conditional read and keeps what the node says about the file', async () => {
    const { workspace, rpc } = gateway({ content: '', hash: '', encoding: 'base64', size: 15, mtimeMs: 1_700_000_000_000.25, oid: 'a'.repeat(40), notModified: true })
    const read = await workspace.readFile({ project, relativePath: 'readme.md', ifNoneMatch: ['a'.repeat(40)] })
    expect(rpc).toHaveBeenCalledWith('workspace.readFile', expect.objectContaining({ projectId: 'proj-1', relativePath: 'readme.md', ifNoneMatch: ['a'.repeat(40)] }))
    expect(read).toEqual({ content: Buffer.alloc(0), hash: '', size: 15, mtimeMs: 1_700_000_000_000.25, oid: 'a'.repeat(40), notModified: true })
  })

  it('decodes content, and sends no condition for a plain read', async () => {
    const { workspace, rpc } = gateway({ content: Buffer.from('hello').toString('base64'), hash: 'h', encoding: 'base64' })
    const read = await workspace.readFile({ project, relativePath: 'readme.md' })
    expect(rpc.mock.calls[0]).toEqual(['workspace.readFile', { projectId: 'proj-1', relativePath: 'readme.md', offset: undefined, limit: undefined }])
    expect(read).toEqual({ content: Buffer.from('hello'), hash: 'h' })
  })
})
