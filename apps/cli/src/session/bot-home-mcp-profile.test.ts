import { describe, expect, it, vi } from 'vitest'
import { createHostActionMcpServer } from './host-action-mcp-core'

function registeredToolNames(server: ReturnType<typeof createHostActionMcpServer>): string[] {
  const map = (server as unknown as { _registeredTools?: Record<string, unknown> })._registeredTools ?? {}
  return Object.keys(map)
}

const dummyRequest = vi.fn(async () => ({
  actionId: 'a1',
  state: 'succeeded' as const,
  result: { content: [{ type: 'text', text: '{}' }] },
}))

const dummyCollab = {
  suggestTask: vi.fn(async () => ({ status: 'suggested' })),
  listAgents: vi.fn(async () => []),
  request: vi.fn(async () => ({ status: 'ok' })),
  start: vi.fn(async () => ({ status: 'ok' })),
  send: vi.fn(async () => ({ status: 'ok' })),
  retrieve: vi.fn(async () => ({ status: 'ok' })),
}

describe('CLI Host Action MCP tool profiles for Bot Home', () => {
  it('registers Bot Home explicit tools and omits widget_show and session_suggest_task for remote Bot Home sessions', () => {
    const server = createHostActionMcpServer('remote-home-1', dummyRequest, {
      resolveBotOwner: () => ({ botId: 'b1', role: 'home' }),
      collab: dummyCollab,
    })
    const names = registeredToolNames(server)
    expect(names).toContain('bot_home_read')
    expect(names).toContain('bot_home_post')
    expect(names).toContain('bot_session_list')
    expect(names).toContain('bot_session_read')
    expect(names).toContain('bot_session_handoff')
    expect(names).toContain('widget_list_templates')
    expect(names).toContain('widget_save')
    expect(names).not.toContain('widget_show')
    expect(names).not.toContain('session_suggest_task')
  })

  it('omits Bot Home explicit tools and keeps widget_show and session_suggest_task for Standard and Bot Work sessions', () => {
    const std = createHostActionMcpServer('std-1', dummyRequest, {
      resolveBotOwner: () => null,
      collab: dummyCollab,
    })
    const stdNames = registeredToolNames(std)
    expect(stdNames).not.toContain('bot_home_post')
    expect(stdNames).not.toContain('bot_session_handoff')
    expect(stdNames).toContain('widget_show')
    expect(stdNames).toContain('session_suggest_task')

    const work = createHostActionMcpServer('work-1', dummyRequest, {
      resolveBotOwner: () => ({ botId: 'b1', role: 'work' }),
      collab: dummyCollab,
    })
    const workNames = registeredToolNames(work)
    expect(workNames).not.toContain('bot_home_post')
    expect(workNames).not.toContain('bot_session_handoff')
    expect(workNames).toContain('widget_show')
    expect(workNames).toContain('session_suggest_task')
  })
})
