import { describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { HostActionTerminalResult } from '@superone/shared/environment'
import { FORWARDED_COLLAB_HOST_ACTION_DEADLINE_MS } from '@superone/shared/collab-agent-catalog'
import type { SessionMailboxHost } from '@superone/runtime/session'
import { createHostActionMcpServer, type HostActionRequestFn, type NodeCollabToolHandlers } from './host-action-mcp-core'
import { nodeMailboxHost } from './collab-mailbox-forward'

type Reply = { isError?: boolean; content: Array<{ type: string; text: string }> }

const textReply = (value: unknown, isError = false) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  ...(isError ? { isError: true } : {}),
})

/**
 * A node with one desktop-controlled session `s1`, the controller `desk-1`.
 * `local-c` is a child of `s1` in this node's mailbox, from launch `l-here`.
 */
function harness(options: { meshEnabled?: boolean; hasChannels?: boolean; controller?: string | null; spawnChild?: boolean } = {}) {
  const sessions = new Map<string, { controllerClientSessionId: string | null; mailboxHost?: SessionMailboxHost | null }>([
    ['s1', { controllerClientSessionId: options.controller === undefined ? 'desk-1' : options.controller }],
  ])
  const localPeers = new Set(options.hasChannels ? ['local-c'] : [])
  const localLaunches = new Set(options.hasChannels ? ['l-here'] : [])
  const holdLocally = (launchId: string) => localLaunches.add(launchId)
  const desktopReplies: Record<string, unknown> = {
    session_collab_request: { status: 'approved', launches: [{ launchId: 'l1' }] },
    session_collab_start: { status: 'started', sessionId: 'child-b' },
    session_collab_send: { status: 'sent', peerSessionId: 'child-b' },
    session_collab_retrieve: {
      status: 'messages',
      messages: [{ messageId: 'm-b', fromSessionId: 'child-b', content: 'from B' }],
      peers: [{ sessionId: 'child-b', relation: 'child' }],
    },
    session_collab_detach: { status: 'detached', sessionId: 'child-b' },
    session_collab_list_agents: { environments: [{ environmentId: 'env-b', label: 'Node B', agents: [] }] },
  }
  const requestHostAction = vi.fn<HostActionRequestFn>(async (input) => ({
    actionId: 'a1',
    state: 'succeeded',
    result: textReply(desktopReplies[input.toolName]),
  }) as HostActionTerminalResult)
  const local: NodeCollabToolHandlers = {
    listAgents: () => [{ id: 'codex-base', name: 'Codex', harnessId: 'codex' }] as never,
    request: vi.fn(async () => ({ status: 'approved', local: true })),
    start: vi.fn(async () => ({ status: 'started', local: true })),
    send: vi.fn(async () => ({ status: 'sent', peerSessionId: 'local-c' })),
    retrieve: vi.fn(async () => localPeers.size > 0
      ? {
          status: 'messages',
          messages: [{ messageId: 'm-c', fromSessionId: 'local-c', content: 'from C' }],
          peers: [{ sessionId: 'local-c', relation: 'child' }],
        }
      : { status: 'empty', messages: [], peers: [] }),
    detach: vi.fn(async () => ({ status: 'detached', local: true })),
  }
  const mailboxHost = nodeMailboxHost({
    environmentId: 'env-a',
    meshEnabled: () => options.meshEnabled ?? true,
    session: (id) => sessions.get(id),
    hasChannels: () => localPeers.size > 0,
    hasPeer: (_id, peer) => localPeers.has(peer),
    hasLaunch: (_id, launchId) => localLaunches.has(launchId),
    isSpawnChild: () => options.spawnChild ?? false,
    setMailboxHost: (id, host) => { sessions.get(id)!.mailboxHost = host },
  })
  const call = async (name: string, args: Record<string, unknown>, sessionId = 's1') => {
    const server = createHostActionMcpServer(sessionId, requestHostAction, {
      collab: local,
      externalMailbox: (id) => (sessions.get(id)?.mailboxHost ? 'host' : null),
      mailboxHost,
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(clientTransport)
    try {
      return await client.callTool({ name, arguments: args }) as Reply
    } finally {
      await client.close()
    }
  }
  const json = (reply: Reply) => JSON.parse(reply.content[0]!.text) as Record<string, unknown>
  return { sessions, desktopReplies, requestHostAction, local, call, json, holdLocally }
}

const elsewhere = { launches: [{ launchId: 'l1', agentId: 'claude-base', environment: 'env-b', summary: 's', title: 'Builder' }] }
const here = { launches: [{ launchId: 'l-here', agentId: 'codex-base', summary: 's', title: 'Here' }] }

describe('a node session launching on another machine', () => {
  it('asks its controlling desktop instead of refusing, and shares its mailbox with it', async () => {
    const { sessions, requestHostAction, local, call, json } = harness()
    expect(json(await call('session_collab_request', elsewhere))).toMatchObject({ status: 'approved' })
    expect(requestHostAction).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      toolName: 'session_collab_request',
      replayPolicy: 'unsafe',
      deadlineMs: FORWARDED_COLLAB_HOST_ACTION_DEADLINE_MS,
      args: elsewhere,
    }))
    expect(local.request).not.toHaveBeenCalled()
    // The desktop's approval is recorded: l1 starts there.
    expect(sessions.get('s1')!.mailboxHost).toEqual({ clientSessionId: 'desk-1', forwardedLaunchIds: ['l1'] })

    // The child on another machine is the desktop's: its start, mail and detach go there.
    for (const [tool, args] of [
      ['session_collab_start', { launchId: 'l1', task: 'Build it' }],
      ['session_collab_send', { to: 'child-b', content: 'hi' }],
      ['session_collab_detach', { sessionId: 'child-b' }],
    ] as const) {
      requestHostAction.mockClear()
      const reply = await call(tool, args)
      expect(reply.isError).toBeFalsy()
      expect(requestHostAction).toHaveBeenCalledWith(expect.objectContaining({ toolName: tool, args }))
    }
    for (const handler of [local.start, local.send, local.detach]) expect(handler).not.toHaveBeenCalled()
  })

  it('still launches on this node itself after the move, with no Host Action', async () => {
    const { requestHostAction, local, call } = harness()
    await call('session_collab_request', elsewhere)
    requestHostAction.mockClear()
    for (const request of [here, { launches: [{ ...here.launches[0], environment: 'env-a' }] }]) {
      expect((await call('session_collab_request', request)).isError).toBeFalsy()
    }
    expect(local.request).toHaveBeenCalledTimes(2)
    expect(requestHostAction).not.toHaveBeenCalled()
  })

  it('routes start and detach to the side that owns the launch or child', async () => {
    const { sessions, requestHostAction, local, call } = harness({ hasChannels: true })
    // Collaborators already on this node do not keep the session from launching elsewhere.
    await call('session_collab_request', elsewhere)
    expect(sessions.get('s1')!.mailboxHost).toMatchObject({ clientSessionId: 'desk-1' })
    requestHostAction.mockClear()
    await call('session_collab_start', { launchId: 'l-here', task: 'Here' })
    await call('session_collab_detach', { sessionId: 'local-c' })
    expect(local.start).toHaveBeenCalledWith('s1', { launchId: 'l-here', task: 'Here' })
    expect(local.detach).toHaveBeenCalledWith('s1', { sessionId: 'local-c' })
    expect(requestHostAction).not.toHaveBeenCalled()
    await call('session_collab_start', { launchId: 'l1', task: 'There' })
    await call('session_collab_detach', { sessionId: 'child-b' })
    expect(requestHostAction.mock.calls.map(([input]) => input.toolName)).toEqual(['session_collab_start', 'session_collab_detach'])
    expect(local.start).toHaveBeenCalledTimes(1)
    expect(local.detach).toHaveBeenCalledTimes(1)
  })

  it('starts a launch on this node with no desktop connected and no Host Action', async () => {
    const { sessions, requestHostAction, local, call } = harness({ hasChannels: true })
    await call('session_collab_request', elsewhere)
    sessions.get('s1')!.controllerClientSessionId = null
    requestHostAction.mockClear()
    expect((await call('session_collab_start', { launchId: 'l-here', task: 'Here' })).isError).toBeFalsy()
    expect(local.start).toHaveBeenCalledWith('s1', { launchId: 'l-here', task: 'Here' })
    expect(requestHostAction).not.toHaveBeenCalled()
  })

  it('refuses a launch on this node that reuses a launchId the desktop approved', async () => {
    const { requestHostAction, local, call } = harness()
    await call('session_collab_request', elsewhere)
    requestHostAction.mockClear()
    const refused = await call('session_collab_request', { launches: [{ ...here.launches[0], launchId: 'l1' }] })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toMatch(/l1 is already approved on the desktop/)
    expect(local.request).not.toHaveBeenCalled()
    expect(requestHostAction).not.toHaveBeenCalled()
  })

  it('starts nothing for a launchId held on both sides', async () => {
    const { requestHostAction, local, call, holdLocally } = harness()
    await call('session_collab_request', elsewhere)
    holdLocally('l1')
    requestHostAction.mockClear()
    const conflict = await call('session_collab_start', { launchId: 'l1', task: 'Which?' })
    expect(conflict.isError).toBe(true)
    expect(conflict.content[0]!.text).toMatch(/approved both on this node and on the desktop.*launchId you have not used/)
    expect(local.start).not.toHaveBeenCalled()
    expect(requestHostAction).not.toHaveBeenCalled()
  })

  it('refuses before asking a launch elsewhere that reuses a launchId approved here', async () => {
    const { requestHostAction, call } = harness({ hasChannels: true })
    const refused = await call('session_collab_request', { launches: [{ ...elsewhere.launches[0], launchId: 'l-here' }] })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toMatch(/l-here is already approved on this node/)
    expect(requestHostAction).not.toHaveBeenCalled()
  })

  it('sends to a child on this node here and to a child elsewhere through the desktop; without `to`, to both', async () => {
    const { requestHostAction, local, call, json } = harness({ hasChannels: true })
    await call('session_collab_request', elsewhere)
    requestHostAction.mockClear()
    expect(json(await call('session_collab_send', { to: 'local-c', content: 'hi C' }))).toMatchObject({ peerSessionId: 'local-c' })
    expect(requestHostAction).not.toHaveBeenCalled()
    expect(json(await call('session_collab_send', { to: 'child-b', content: 'hi B' }))).toMatchObject({ peerSessionId: 'child-b' })
    expect(requestHostAction).toHaveBeenCalledTimes(1)
    expect(local.send).toHaveBeenCalledTimes(1)

    const both = json(await call('session_collab_send', { content: 'all' }))
    expect(both).toEqual({ status: 'sent', sent: [{ status: 'sent', peerSessionId: 'local-c' }, { status: 'sent', peerSessionId: 'child-b' }] })
  })

  it('retrieves from both mailboxes, each in its own order, and routes `from` to the owner', async () => {
    const { requestHostAction, local, call, json } = harness({ hasChannels: true })
    await call('session_collab_request', elsewhere)
    requestHostAction.mockClear()
    const all = json(await call('session_collab_retrieve', {}))
    expect(all).toMatchObject({
      status: 'messages',
      messages: [{ messageId: 'm-c' }, { messageId: 'm-b' }],
      peers: [{ sessionId: 'local-c' }, { sessionId: 'child-b' }],
    })

    requestHostAction.mockClear()
    await call('session_collab_retrieve', { from: ['local-c'] })
    expect(local.retrieve).toHaveBeenLastCalledWith('s1', { from: ['local-c'] })
    expect(requestHostAction).not.toHaveBeenCalled()
    await call('session_collab_retrieve', { from: ['local-c', 'child-b'] })
    expect(local.retrieve).toHaveBeenLastCalledWith('s1', { from: ['local-c'] })
    expect(requestHostAction).toHaveBeenLastCalledWith(expect.objectContaining({ args: { from: ['child-b'] } }))
    vi.mocked(local.retrieve).mockClear()
    await call('session_collab_retrieve', { from: ['child-b'] })
    expect(local.retrieve).not.toHaveBeenCalled()
  })

  it('keeps its mailbox here when the desktop does not approve', async () => {
    const { sessions, desktopReplies, call } = harness()
    desktopReplies.session_collab_request = { status: 'error', message: 'This desktop has not granted Node A Agent.' }
    const refused = await call('session_collab_request', elsewhere)
    expect(refused.content[0]!.text).toMatch(/not granted Node A Agent/)
    desktopReplies.session_collab_request = { status: 'rejected' }
    await call('session_collab_request', elsewhere)
    expect(sessions.get('s1')!.mailboxHost).toBeUndefined()
  })

  it('refuses a request mixing launches here and elsewhere', async () => {
    const { requestHostAction, local, call } = harness()
    const mixed = await call('session_collab_request', { launches: [...elsewhere.launches, ...here.launches] })
    expect(mixed.isError).toBe(true)
    expect(mixed.content[0]!.text).toMatch(/approved separately/)
    expect(requestHostAction).not.toHaveBeenCalled()
    expect(local.request).not.toHaveBeenCalled()
  })

  it('is refused before asking outside a mesh, without a controlling desktop, or as a child of a session here', async () => {
    for (const options of [{ meshEnabled: false }, { controller: null }, { spawnChild: true }]) {
      const { requestHostAction, call } = harness(options)
      const refused = await call('session_collab_request', elsewhere)
      expect(refused.isError).toBe(true)
      expect(requestHostAction).not.toHaveBeenCalled()
    }
  })

  it('keeps this node\'s mail reachable under another controller, and says where the rest is', async () => {
    const { sessions, requestHostAction, call, json } = harness({ hasChannels: true })
    await call('session_collab_request', elsewhere)
    sessions.get('s1')!.controllerClientSessionId = 'desk-2'
    requestHostAction.mockClear()
    const read = json(await call('session_collab_retrieve', {}))
    expect(read).toMatchObject({ status: 'messages', messages: [{ messageId: 'm-c' }] })
    expect(read.unavailable).toMatch(/launched them from/)
    const refused = await call('session_collab_send', { to: 'child-b', content: 'hi' })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toMatch(/launched them from/)
    expect((await call('session_collab_send', { to: 'local-c', content: 'hi' })).isError).toBeFalsy()
    expect(requestHostAction).not.toHaveBeenCalled()
  })

  it('lists its own agents with the machines its desktop lets it launch on', async () => {
    const { requestHostAction, call } = harness()
    const listed = JSON.parse((await call('session_collab_list_agents', {})).content[0]!.text)
    expect(listed).toEqual({
      agents: [{ id: 'codex-base', name: 'Codex', harnessId: 'codex' }],
      environments: [{ environmentId: 'env-b', label: 'Node B', agents: [] }],
    })
    expect(requestHostAction).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'session_collab_list_agents' }))
    // One agent on another machine is the desktop's answer.
    await call('session_collab_list_agents', { id: 'claude-base', environment: 'env-b' })
    expect(requestHostAction).toHaveBeenLastCalledWith(expect.objectContaining({
      toolName: 'session_collab_list_agents', args: { id: 'claude-base', environment: 'env-b' },
    }))
  })

  it('still launches on this node without asking the desktop', async () => {
    const { requestHostAction, local, call } = harness()
    await call('session_collab_request', here)
    expect(local.request).toHaveBeenCalled()
    expect(requestHostAction).not.toHaveBeenCalled()
  })
})
