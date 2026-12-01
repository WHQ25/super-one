import { describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { SessionBotOwner } from '@superone/runtime/session'
import type { HostActionTerminalResult } from '@superone/shared/environment'
import { createHostActionMcpServer, type HostActionRequestFn } from './host-action-mcp-core'

describe('a bot session on this node', () => {
  const reply = { content: [{ type: 'text' as const, text: '{"status":"ok","delivered":true}' }] }
  const owners = new Map<string, SessionBotOwner>([
    ['home', { botId: 'bot-1', role: 'home' }],
    ['work', { botId: 'bot-1', role: 'work' }],
  ])

  const botWork = vi.fn((_sessionId: string, args: unknown): { status: string } & Record<string, unknown> =>
    (args as { requestId?: string }).requestId === 'host-prompt' ? { status: 'error', message: 'This request needs the user; you cannot answer it.' } : { status: 'ok', outcome: 'allowed' })

  async function connect(sessionId: string, requestHostAction: HostActionRequestFn) {
    const server = createHostActionMcpServer(sessionId, requestHostAction, { resolveBotOwner: (id) => owners.get(id), botWork })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(clientTransport)
    return client
  }

  it('offers notify_user to the bot\'s own sessions only and sends it to the desktop unreplayed', async () => {
    const requestHostAction = vi.fn<HostActionRequestFn>(async () => ({ actionId: 'a1', state: 'succeeded', result: reply }) as HostActionTerminalResult)
    for (const [sessionId, offered] of [['home', true], ['work', false], ['plain', false]] as const) {
      const client = await connect(sessionId, requestHostAction)
      try {
        const names = (await client.listTools()).tools.map((tool) => tool.name)
        for (const name of ['notify_user', 'room_send', 'room_read', 'work_session_answer']) expect(names.includes(name), `${sessionId} ${name}`).toBe(offered)
        // Its templates are its own, in its home here: any session of the bot may save one, and no one else's is offered it.
        expect(names.includes('widget_save'), `${sessionId} widget_save`).toBe(sessionId !== 'plain')
        // Reactions and managing bots are not offered here.
        expect(names).not.toContain('message_react')
        expect(names).not.toContain('bot_apply')
      } finally {
        await client.close()
      }
    }
    const client = await connect('home', requestHostAction)
    try {
      expect(await client.callTool({ name: 'notify_user', arguments: { message: 'Approve the deploy?' } })).toMatchObject(reply)
    } finally {
      await client.close()
    }
    expect(requestHostAction).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'home', toolName: 'notify_user', toolGroup: 'superone', args: { message: 'Approve the deploy?' }, replayPolicy: 'unsafe',
    }))
  })

  it('sends a template to save to the desktop, never replayed', async () => {
    const requestHostAction = vi.fn<HostActionRequestFn>(async () => ({ actionId: 'a1', state: 'succeeded', result: reply }) as HostActionTerminalResult)
    const client = await connect('work', requestHostAction)
    try {
      await client.callTool({ name: 'widget_save', arguments: { id: 'burndown', title: 'Burndown', code: '<div>burndown</div>' } })
    } finally {
      await client.close()
    }
    expect(requestHostAction).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'work', toolName: 'widget_save', toolGroup: 'superone', args: { id: 'burndown', title: 'Burndown', code: '<div>burndown</div>' }, replayPolicy: 'unsafe',
    }))
  })

  it('sends the room tools to the desktop: a post never replayed, a read replayable', async () => {
    const requestHostAction = vi.fn<HostActionRequestFn>(async () => ({ actionId: 'a1', state: 'succeeded', result: reply }) as HostActionTerminalResult)
    const client = await connect('home', requestHostAction)
    try {
      await client.callTool({ name: 'room_send', arguments: { roomId: 'r1', message: '@qa ready?' } })
      await client.callTool({ name: 'room_read', arguments: { roomId: 'r1', afterSeq: 4 } })
    } finally {
      await client.close()
    }
    expect(requestHostAction).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'home', toolName: 'room_send', toolGroup: 'superone', args: { roomId: 'r1', message: '@qa ready?' }, replayPolicy: 'unsafe',
    }))
    expect(requestHostAction).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'home', toolName: 'room_read', toolGroup: 'superone', args: { roomId: 'r1', afterSeq: 4 }, replayPolicy: 'safe',
    }))
  })

  it('answers work_session_answer on this node, as the session it was registered for', async () => {
    const requestHostAction = vi.fn<HostActionRequestFn>()
    const client = await connect('home', requestHostAction)
    try {
      const allowed = await client.callTool({ name: 'work_session_answer', arguments: { sessionId: 'work', requestId: 'r1', decision: 'allow' } })
      expect(allowed).toMatchObject({ content: [{ type: 'text', text: '{"status":"ok","outcome":"allowed"}' }] })
      expect(allowed.isError).toBeFalsy()
      expect(botWork).toHaveBeenLastCalledWith('home', { sessionId: 'work', requestId: 'r1', decision: 'allow' })
      const refused = await client.callTool({ name: 'work_session_answer', arguments: { sessionId: 'work', requestId: 'host-prompt', decision: 'allow' } })
      expect(refused.isError).toBe(true)
    } finally {
      await client.close()
    }
    // It never leaves the node.
    expect(requestHostAction).not.toHaveBeenCalled()
  })
})
