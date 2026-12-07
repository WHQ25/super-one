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

/** A node with one desktop-controlled session `s1`, the controller `desk-1`. */
function harness(options: { meshEnabled?: boolean; hasChannels?: boolean; controller?: string | null } = {}) {
  const sessions = new Map<string, { controllerClientSessionId: string | null; mailboxHost?: SessionMailboxHost | null }>([
    ['s1', { controllerClientSessionId: options.controller === undefined ? 'desk-1' : options.controller }],
  ])
  const desktopReplies: Record<string, unknown> = {
    session_collab_request: { status: 'approved', launches: [{ launchId: 'l1' }] },
    session_collab_start: { status: 'started', sessionId: 'child-b' },
    session_collab_send: { status: 'sent' },
    session_collab_retrieve: { status: 'empty' },
    session_collab_detach: { status: 'detached' },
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
    send: vi.fn(async () => ({ status: 'sent', local: true })),
    retrieve: vi.fn(async () => ({ status: 'empty', local: true })),
    detach: vi.fn(async () => ({ status: 'detached', local: true })),
  }
  const mailboxHost = nodeMailboxHost({
    environmentId: 'env-a',
    meshEnabled: () => options.meshEnabled ?? true,
    session: (id) => sessions.get(id),
    hasChannels: () => options.hasChannels ?? false,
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
  return { sessions, desktopReplies, requestHostAction, local, call }
}

const elsewhere = { launches: [{ launchId: 'l1', agentId: 'claude-base', environment: 'env-b', summary: 's', title: 'Builder' }] }

describe('a node session launching on another machine', () => {
  it('asks its controlling desktop instead of refusing, then keeps its whole mailbox there', async () => {
    const { sessions, requestHostAction, local, call } = harness()
    const approved = await call('session_collab_request', {
      launches: [...elsewhere.launches, { launchId: 'l2', agentId: 'codex-base', summary: 's', title: 'Here' }],
    })
    expect(JSON.parse(approved.content[0]!.text)).toMatchObject({ status: 'approved' })
    expect(requestHostAction).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      toolName: 'session_collab_request',
      replayPolicy: 'unsafe',
      deadlineMs: FORWARDED_COLLAB_HOST_ACTION_DEADLINE_MS,
      // A launch that names no machine runs on this node, so the desktop is told which one.
      args: { launches: [expect.objectContaining({ environment: 'env-b' }), expect.objectContaining({ launchId: 'l2', environment: 'env-a' })] },
    }))
    expect(local.request).not.toHaveBeenCalled()
    expect(sessions.get('s1')!.mailboxHost).toEqual({ clientSessionId: 'desk-1' })

    // From now on every collaboration tool goes to the desktop, later local launches included.
    for (const [tool, args] of [
      ['session_collab_start', { launchId: 'l1', task: 'Build it' }],
      ['session_collab_send', { content: 'hi' }],
      ['session_collab_retrieve', {}],
      ['session_collab_detach', { sessionId: 'child-b' }],
      ['session_collab_request', { launches: [{ launchId: 'l3', agentId: 'codex-base', summary: 's', title: 'Local' }] }],
    ] as const) {
      requestHostAction.mockClear()
      const reply = await call(tool, args)
      expect(reply.isError).toBeFalsy()
      expect(requestHostAction).toHaveBeenCalledWith(expect.objectContaining({ toolName: tool }))
    }
    expect(requestHostAction).toHaveBeenCalledWith(expect.objectContaining({
      args: { launches: [expect.objectContaining({ launchId: 'l3', environment: 'env-a' })] },
    }))
    for (const handler of [local.request, local.start, local.send, local.retrieve, local.detach]) {
      expect(handler).not.toHaveBeenCalled()
    }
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

  it('is refused before asking when the session already has collaborators on this node', async () => {
    const { requestHostAction, call } = harness({ hasChannels: true })
    const refused = await call('session_collab_request', elsewhere)
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toMatch(/already collaborates with sessions on this node/)
    expect(requestHostAction).not.toHaveBeenCalled()
  })

  it('is refused before asking outside a mesh or without a controlling desktop', async () => {
    for (const options of [{ meshEnabled: false }, { controller: null }]) {
      const { requestHostAction, call } = harness(options)
      const refused = await call('session_collab_request', elsewhere)
      expect(refused.isError).toBe(true)
      expect(requestHostAction).not.toHaveBeenCalled()
    }
  })

  it('tells a different controller where the mailbox is', async () => {
    const { sessions, requestHostAction, call } = harness()
    await call('session_collab_request', elsewhere)
    sessions.get('s1')!.controllerClientSessionId = 'desk-2'
    requestHostAction.mockClear()
    const refused = await call('session_collab_retrieve', {})
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toMatch(/mailbox is on the SuperOne desktop it launched agents from/)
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
    await call('session_collab_request', { launches: [{ launchId: 'l1', agentId: 'codex-base', summary: 's', title: 'Here' }] })
    expect(local.request).toHaveBeenCalled()
    expect(requestHostAction).not.toHaveBeenCalled()
  })
})
