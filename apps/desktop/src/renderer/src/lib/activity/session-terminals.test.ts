import { afterEach, describe, expect, it } from 'vitest'
import { remoteSessionKey, remoteTerminalKey, routedTerminalOwner } from '@superone/shared/remote-resource-key'
import type { EnvironmentBucket } from '@/lib/multi-host/types'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import { terminalLayoutOwner } from './session-terminals'

function bucket(environmentId: string, connectionId: string, kind: EnvironmentBucket['kind']): EnvironmentBucket {
  return { environmentId, connectionId, label: environmentId, kind, connection: 'connected', projectsStatus: 'ready', projectsError: null, checkouts: [] }
}

describe('terminalLayoutOwner', () => {
  afterEach(() => useMultiHostSidebarStore.setState({ environments: [] }))

  it("keeps a local session's id and joins a node's with its connection", () => {
    expect(terminalLayoutOwner({ terminalId: 't1', agentSessionId: 'sess-1' })).toBe('sess-1')
    expect(terminalLayoutOwner({ terminalId: remoteTerminalKey('cli-1', 't1'), agentSessionId: 'sess-1' })).toBe(remoteSessionKey('cli-1', 'sess-1'))
    expect(terminalLayoutOwner({ terminalId: 't1' })).toBeUndefined()
  })

  it("docks a tab this desktop opened for a node's session in that session", () => {
    useMultiHostSidebarStore.setState({ environments: [bucket('env-desktop', 'local', 'local'), bucket('env-node', 'cli-1', 'cli-node')] })
    expect(terminalLayoutOwner({ terminalId: 't1', agentSessionId: routedTerminalOwner('env-node', 'sess-1') }))
      .toBe(remoteSessionKey('cli-1', 'sess-1'))
  })

  it("docks a node's tab opened for this desktop's session in that session", () => {
    useMultiHostSidebarStore.setState({ environments: [bucket('env-desktop', 'local', 'local'), bucket('env-node', 'cli-1', 'cli-node')] })
    expect(terminalLayoutOwner({ terminalId: remoteTerminalKey('cli-1', 't1'), agentSessionId: routedTerminalOwner('env-desktop', 'sess-1') }))
      .toBe('sess-1')
  })

  it('leaves the owner of a member this desktop does not show as it is', () => {
    const owner = routedTerminalOwner('env-elsewhere', 'sess-1')
    expect(terminalLayoutOwner({ terminalId: 't1', agentSessionId: owner })).toBe(owner)
  })
})
