import { describe, expect, it, vi } from 'vitest'
import type { RelayClient } from '@superone/relay-client'
import type { RemoteHarnessOption } from '@superone/shared/agent-types'
import { harnessFallbackFor, harnessOptionsForEnvironment } from './environment-harness-options'

const desktop: RemoteHarnessOption[] = [{ key: 'claude', provider: 'claude', acpAgentId: null, label: 'Claude Code' }]
const node: RemoteHarnessOption[] = [{ key: 'codex', provider: 'codex', acpAgentId: null, label: 'Codex' }]

function client(reply: () => Promise<unknown>) {
  const rpc = vi.fn(reply)
  return { client: { environmentId: 'desk', rpc } as unknown as RelayClient, rpc }
}

describe('harnessOptionsForEnvironment', () => {
  it('keeps the desktop list for its own projects', async () => {
    const { client: host, rpc } = client(async () => ({ options: node }))
    expect(await harnessOptionsForEnvironment(host, 'desk', desktop)).toBe(desktop)
    expect(await harnessOptionsForEnvironment(host, undefined, desktop)).toBe(desktop)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('reads a routed node list once per connection', async () => {
    const { client: host, rpc } = client(async () => ({ options: node }))
    expect(await harnessOptionsForEnvironment(host, 'node', desktop)).toEqual(node)
    expect(await harnessOptionsForEnvironment(host, 'node', desktop)).toEqual(node)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('harness.options', {}, { environmentId: 'node' })
  })

  it('falls back to the desktop list for a node that predates harness.options', async () => {
    const { client: host } = client(async () => { throw Object.assign(new Error('unknown method: harness.options'), { code: 'not_found' }) })
    expect(await harnessOptionsForEnvironment(host, 'node', desktop)).toBe(desktop)
  })

  it('tries a failed read again instead of keeping the desktop list', async () => {
    let fail = true
    const { client: host, rpc } = client(async () => {
      if (fail) throw new Error('rpc timeout: harness.options')
      return { options: node }
    })
    expect(await harnessOptionsForEnvironment(host, 'node', desktop)).toBe(desktop)
    fail = false
    expect(await harnessOptionsForEnvironment(host, 'node', desktop)).toEqual(node)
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
