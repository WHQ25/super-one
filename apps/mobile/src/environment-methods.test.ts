import { describe, expect, it, vi } from 'vitest'
import { environmentServes, forgetEnvironmentMethods, projectServes } from './environment-methods'

function client(methods: string[] | Error) {
  const rpc = vi.fn(async (method: string, _payload?: unknown, _options?: { environmentId?: string }) => {
    if (method !== 'environment.descriptor') throw new Error(`unexpected ${method}`)
    if (methods instanceof Error) throw methods
    return { capabilities: { methods } }
  })
  return { rpc, resolveProject: async () => ({ environmentId: 'node-1', projectId: 'p' }) }
}

describe('environment methods', () => {
  it('answers from the descriptor of the environment asked about, read once per connection', async () => {
    const host = client(['mcp.status'])
    expect(await environmentServes(host as never, 'node-1', 'mcp.status')).toBe(true)
    expect(await environmentServes(host as never, 'node-1', 'session.setGoal')).toBe(false)
    expect(host.rpc).toHaveBeenCalledTimes(1)
    expect(host.rpc.mock.calls[0]?.[2]).toEqual({ environmentId: 'node-1' })
  })

  it("resolves a project's host before asking", async () => {
    const host = client(['session.recap'])
    expect(await projectServes(host as never, '/work/app', 'session.recap')).toBe(true)
    expect(host.rpc.mock.calls[0]?.[2]).toEqual({ environmentId: 'node-1' })
  })

  it('treats an unreadable descriptor as unknown and reads again next time', async () => {
    const host = client(new Error('timeout'))
    expect(await environmentServes(host as never, 'node-1', 'mcp.status')).toBe(true)
    expect(await environmentServes(host as never, 'node-1', 'mcp.status')).toBe(true)
    expect(host.rpc).toHaveBeenCalledTimes(2)
  })

  it('reads again after the connection is forgotten', async () => {
    const host = client([])
    expect(await environmentServes(host as never, 'node-1', 'mcp.status')).toBe(false)
    forgetEnvironmentMethods(host as never)
    await environmentServes(host as never, 'node-1', 'mcp.status')
    expect(host.rpc).toHaveBeenCalledTimes(2)
  })
})
