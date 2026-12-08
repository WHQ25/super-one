import { describe, expect, it, vi } from 'vitest'
import type { RelayClient } from '@superone/relay-client'
import type { RemoteHarnessOption } from '@superone/shared/agent-types'
import { harnessFallbackFor, harnessOptionsForEnvironment, prefetchEnvironmentHarnessOptions } from './environment-harness-options'

const env = (environmentId: string) => ({ environmentId })

const desktop: RemoteHarnessOption[] = [{ key: 'claude', provider: 'claude', acpAgentId: null, label: 'Claude Code' }]
const node: RemoteHarnessOption[] = [{ key: 'codex', provider: 'codex', acpAgentId: null, label: 'Codex' }]

function client(reply: () => Promise<unknown>) {
  const rpc = vi.fn(reply)
  return { client: { environmentId: 'desk', rpc } as unknown as RelayClient, rpc }
}

describe('harnessOptionsForEnvironment', () => {
  it('keeps the desktop list for its own projects', async () => {
    const { client: host, rpc } = client(async () => ({ options: node }))
    expect(await harnessOptionsForEnvironment(host, env('desk'), desktop)).toBe(desktop)
    expect(await harnessOptionsForEnvironment(host, undefined, desktop)).toBe(desktop)
    expect(rpc).not.toHaveBeenCalled()
  })

  it("takes a described node's list from the environment list without a read", async () => {
    const { client: host, rpc } = client(async () => ({ options: desktop }))
    expect(await harnessOptionsForEnvironment(host, { environmentId: 'node', harnessOptions: node }, desktop)).toBe(node)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('reads a routed node list once per connection', async () => {
    const { client: host, rpc } = client(async () => ({ options: node }))
    expect(await harnessOptionsForEnvironment(host, env('node'), desktop)).toEqual(node)
    expect(await harnessOptionsForEnvironment(host, env('node'), desktop)).toEqual(node)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('harness.options', {}, { environmentId: 'node' })
  })

  it('falls back to the desktop list for a node that predates harness.options', async () => {
    const { client: host } = client(async () => { throw Object.assign(new Error('unknown method: harness.options'), { code: 'not_found' }) })
    expect(await harnessOptionsForEnvironment(host, env('node'), desktop)).toBe(desktop)
  })

  it('tries a failed read again instead of keeping the desktop list', async () => {
    let fail = true
    const { client: host, rpc } = client(async () => {
      if (fail) throw new Error('rpc timeout: harness.options')
      return { options: node }
    })
    expect(await harnessOptionsForEnvironment(host, env('node'), desktop)).toBe(desktop)
    fail = false
    expect(await harnessOptionsForEnvironment(host, env('node'), desktop)).toEqual(node)
    expect(rpc).toHaveBeenCalledTimes(2)
  })
})

describe('prefetchEnvironmentHarnessOptions', () => {
  it('reads each undescribed node once, ahead of the pick', async () => {
    const { client: host, rpc } = client(async () => ({ options: node }))
    prefetchEnvironmentHarnessOptions(host, [env('desk'), env('node'), env('node-2'), { environmentId: 'described', harnessOptions: node }])
    prefetchEnvironmentHarnessOptions(host, [env('node')])
    expect(rpc).toHaveBeenNthCalledWith(1, 'harness.options', {}, { environmentId: 'node' })
    expect(rpc).toHaveBeenNthCalledWith(2, 'harness.options', {}, { environmentId: 'node-2' })
    expect(await harnessOptionsForEnvironment(host, env('node'), desktop)).toEqual(node)
    expect(rpc).toHaveBeenCalledTimes(2)
  })
})

describe('harnessFallbackFor', () => {
  it('keeps a harness the device can start and moves off one it cannot', () => {
    expect(harnessFallbackFor(node, 'codex')).toBeNull()
    expect(harnessFallbackFor(node, 'claude')).toBe(node[0])
    expect(harnessFallbackFor([], 'claude')).toBeNull()
  })
})
