import { describe, expect, it } from 'vitest'
import type { ChatMessage, ContentBlock } from '@superone/shared/agent-types'
import { dedicatedToolHeader } from './dedicated-tool-headers'
import { DEDICATED_HEADER_FIXTURES } from './dedicated-tool-headers.test-fixtures'
import { projectWindowMessage } from './window-projection'

function turn(toolName: string, input: Record<string, unknown>, summary: string, isError = false): ChatMessage {
  return { id: 'm', role: 'assistant', status: 'complete', createdAt: '', providerId: 'claude', content: [
    { type: 'tool_use', toolName, toolUseId: 'call', input: JSON.stringify(input), status: 'complete' },
    { type: 'tool_result', toolUseId: 'call', summary, isError },
  ] }
}

const shell = (message: ChatMessage) => {
  const content = projectWindowMessage(message).content
  const call = content.find((block): block is Extract<ContentBlock, { toolUseId: string; toolName: string }> => 'toolName' in block)
  const result = content.find((block) => block.type === 'tool_result')
  return { call, result: result?.type === 'tool_result' ? result : undefined }
}

describe('dedicated tool headers', () => {
  it.each(DEDICATED_HEADER_FIXTURES.map((fixture) => [fixture.name, fixture] as const))('%s: the shell carries a header without the body', (_name, fixture) => {
    const { call, result } = shell(turn(fixture.toolName, fixture.input, fixture.summary, fixture.isError))
    expect(call?.remoteDetail).toBeTruthy()
    expect(call?.remoteHeader).toBe(true)
    expect(result?.summary).toBeTruthy()
    if (fixture.secret) expect(JSON.stringify(projectWindowMessage(turn(fixture.toolName, fixture.input, fixture.summary, fixture.isError)))).not.toContain(fixture.secret)
  })

  it('reduces results to the fields the collapsed row reads', () => {
    expect(dedicatedToolHeader('mcp__superone__browser_tabs', 'tabs[2]{id,title,url}:\n  t1,A,https://a.test\n  t2,B,https://b.test', false)).toBe('tabs[2]')
    expect(JSON.parse(dedicatedToolHeader('mcp__superone__browser_tabs', JSON.stringify({ ok: true, closed: [{ url: 'https://a.test' }] }), false)!)).toEqual({ ok: true, closed: [0] })
    expect(JSON.parse(dedicatedToolHeader('mcp__superone__device_list', JSON.stringify({ running: [{ name: 'A' }], recent: [{ name: 'B' }, { name: 'C' }] }), false)!)).toEqual({ total: 3 })
    expect(JSON.parse(dedicatedToolHeader('mcp__superone__terminal_snapshot', JSON.stringify({ tab: 't', screen: ['secret'] }), false)!)).toEqual({ tab: 't', screen: [''] })
    expect(JSON.parse(dedicatedToolHeader('mcp__superone__session_collab_start', JSON.stringify({ title: 'T', config: { model: 'm' } }), false)!)).toEqual({ title: 'T', config: {} })
    expect(JSON.parse(dedicatedToolHeader('mcp__superone__session_read', 'title: Plan · 3 messages\n\nbody', false)!)).toEqual({ remoteRows: 0, title: 'Plan' })
  })

  it('keeps the error line a failed row prints, clipped', () => {
    const long = `[Error] ${'x'.repeat(500)}`
    expect(dedicatedToolHeader('mcp__superone__browser_act', long, true)).toHaveLength(200)
    expect(dedicatedToolHeader('mcp__superone__browser_act', '[denied] The user declined', true)).toBe('[denied] The user declined')
  })

  it('keeps the screenshot fields the media gallery reads', () => {
    const header = JSON.parse(dedicatedToolHeader('mcp__superone__browser_snapshot', JSON.stringify({ screenshot: { path: '/sync/a.png', width: 10, height: 10 }, ok: true, page: 'p' }), false)!)
    expect(header).toEqual({ ok: true, screenshot: { path: '/sync/a.png', width: 10, height: 10 } })
  })

  it('leaves tools without a header family to load their result', () => {
    expect(dedicatedToolHeader('mcp__superone__automation_list', '{"automations":[]}', false)).toBeUndefined()
    expect(dedicatedToolHeader('mcp__github__list_issues', '{}', false)).toBeUndefined()
    const { call, result } = shell(turn('mcp__superone__automation_list', {}, '{"automations":[{"name":"secret"}]}'))
    expect(call?.remoteHeader).toBeUndefined()
    expect(result?.summary).toBe('')
  })

  it('marks the archive list headers it already sent', () => {
    const { call } = shell(turn('mcp__superone__session_list', {}, JSON.stringify({ sessions: [{ id: 'a' }] })))
    expect(call?.remoteHeader).toBe(true)
  })
})
