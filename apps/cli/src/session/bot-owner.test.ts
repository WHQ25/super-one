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

  async function connect(sessionId: string, requestHostAction: HostActionRequestFn) {
    const server = createHostActionMcpServer(sessionId, requestHostAction, { resolveBotOwner: (id) => owners.get(id) })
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
        for (const name of ['notify_user', 'room_send', 'room_read']) expect(names.includes(name), `${sessionId} ${name}`).toBe(offered)
        // Deciding for a work session and managing bots are not offered here.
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
})
