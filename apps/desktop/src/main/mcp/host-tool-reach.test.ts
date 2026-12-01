import { afterEach, describe, expect, it, vi } from 'vitest'
import { hostToolReach, setHostToolReach, type HostToolVerdict } from './host-tool-reach'

afterEach(() => setHostToolReach(null))

function install(verdict: HostToolVerdict | null | Error) {
  const check = vi.fn(async () => {
    if (verdict instanceof Error) throw verdict
    return verdict
  })
  setHostToolReach({ covers: (toolName) => toolName === 'layout_act', check })
  return check
}

describe('hostToolReach', () => {
  it('lets every call through when nothing sets rules', async () => {
    expect(await hostToolReach('s1', 'layout_act', {}, 'conn-1')).toEqual({})
  })

  it('asks only about a call from a node, and only for a tool that has a rule', async () => {
    const check = install({ refuse: 'no' })
    // A session on this desktop is never asked about.
    expect(await hostToolReach('s1', 'layout_act', {}, undefined)).toEqual({})
    expect(await hostToolReach('s1', 'layout_act', {}, 'local')).toEqual({})
    // Nor is a tool without a rule: whose session it is is not even worked out.
    expect(await hostToolReach('s1', 'read_manual', {}, 'conn-1')).toEqual({})
    expect(check).not.toHaveBeenCalled()

    expect(await hostToolReach('s1', 'layout_act', { action: 'close_tab' }, 'conn-1')).toEqual({ reply: { content: [{ type: 'text', text: '[Error] no' }], isError: true } })
    expect(check).toHaveBeenCalledWith({ sessionId: 's1', connectionId: 'conn-1', toolName: 'layout_act', args: { action: 'close_tab' } })
  })

  it('refuses the call when whose session it is cannot be told', async () => {
    install(new Error('Could not ask the node whose session this is (rpc timed out). Try again.'))
    const verdict = await hostToolReach('s1', 'layout_act', {}, 'conn-1')
    expect(verdict.reply).toMatchObject({ isError: true, content: [{ text: '[Error] Could not ask the node whose session this is (rpc timed out). Try again.' }] })
  })

  it('hands on an answer given in the tool\'s place, and a file filter for a tool that still runs', async () => {
    const answer = { content: [{ type: 'text' as const, text: '{"scope":"own"}' }] }
    install({ reply: answer })
    expect(await hostToolReach('s1', 'layout_act', {}, 'conn-1')).toEqual({ reply: answer })

    const fileAllowed = (path: string) => path.startsWith('/zone/')
    install({ fileAllowed })
    expect(await hostToolReach('s1', 'layout_act', {}, 'conn-1')).toEqual({ fileAllowed })
    install(null)
    expect(await hostToolReach('s1', 'layout_act', {}, 'conn-1')).toEqual({})
  })
})
