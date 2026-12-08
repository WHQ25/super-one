import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalCommandDecision } from '@superone/runtime/terminal/command-gate'

const link = vi.hoisted(() => ({ rpc: vi.fn() }))
const host = vi.hoisted(() => ({ meshMemberLink: vi.fn() }))
const hostActionReply = vi.hoisted(() => vi.fn())
vi.mock('../environment/environment-host', () => ({ getEnvironmentHost: () => host }))
vi.mock('./mesh-target-route', () => ({ hostActionReply }))

const { runTerminalOnMember } = await import('./mesh-terminal-route')

const APPROVAL = { action: 'run', command: 'uname -s', cwd: '/home/node', message: 'Run uname -s?', allowAlwaysAllow: true }
const OK = { content: [{ type: 'text', text: '{"status":"ok"}' }] }

function run(confirm: () => Promise<TerminalCommandDecision>) {
  return runTerminalOnMember({
    member: 'env-node',
    tool: 'terminal_tabs',
    args: { action: 'run', command: 'uname -s', environmentId: 'env-node' },
    sessionId: 'desktop-s1',
    confirm: vi.fn(confirm),
  })
}

beforeEach(() => {
  link.rpc.mockReset()
  host.meshMemberLink.mockReset().mockReturnValue(link)
  hostActionReply.mockReset()
})

describe('a desktop session\'s terminal call on a node this desktop dialed', () => {
  it('asks this desktop\'s user for the node\'s command, without "always allow", then runs exactly that', async () => {
    link.rpc.mockResolvedValueOnce({ approval: APPROVAL }).mockResolvedValueOnce({ reply: OK })
    const confirm = vi.fn(async () => ({ action: 'accept', remember: 'project' }) as TerminalCommandDecision)
    const reply = await runTerminalOnMember({ member: 'env-node', tool: 'terminal_tabs', args: { action: 'run' }, sessionId: 'desktop-s1', confirm })

    expect(reply).toEqual(OK)
    expect(confirm).toHaveBeenCalledWith({ ...APPROVAL, message: 'On env-node: Run uname -s?', allowAlwaysAllow: false })
    expect(link.rpc).toHaveBeenNthCalledWith(1, 'terminal.tool', { tool: 'terminal_tabs', args: { action: 'run' }, sessionId: 'desktop-s1' })
    expect(link.rpc).toHaveBeenNthCalledWith(2, 'terminal.tool', { tool: 'terminal_tabs', args: { action: 'run' }, sessionId: 'desktop-s1', approved: APPROVAL })
  })

  it('names the session\'s repository on both calls, so the node opens the tab in its checkout of it', async () => {
    link.rpc.mockResolvedValueOnce({ approval: APPROVAL }).mockResolvedValueOnce({ reply: OK })
    const repoIdentity = 'git' + ':https://github.com/WHQ25/super-one'
    await runTerminalOnMember({ member: 'env-node', tool: 'terminal_tabs', args: { action: 'run' }, sessionId: 'desktop-s1', repoIdentity, confirm: vi.fn(async () => ({ action: 'accept', remember: null }) as TerminalCommandDecision) })
    expect(link.rpc).toHaveBeenNthCalledWith(1, 'terminal.tool', expect.objectContaining({ repoIdentity }))
    expect(link.rpc).toHaveBeenNthCalledWith(2, 'terminal.tool', expect.objectContaining({ repoIdentity, approved: APPROVAL }))
  })

  it('runs nothing when the user declines', async () => {
    link.rpc.mockResolvedValueOnce({ approval: APPROVAL })
    const reply = await run(async () => ({ action: 'decline', reason: 'not now' }))
    expect(JSON.parse(reply.content[0]!.text)).toMatchObject({ status: 'rejected', reason: 'not now' })
    expect(link.rpc).toHaveBeenCalledTimes(1)
  })

  it('reports a command that changed between the two calls, and the node\'s refusal', async () => {
    link.rpc.mockResolvedValueOnce({ approval: APPROVAL }).mockResolvedValueOnce({ approval: { ...APPROVAL, command: 'other' } })
    const changed = await run(async () => ({ action: 'accept', remember: null }))
    expect(changed.isError).toBe(true)
    expect(changed.content[0]!.text).toContain('changed before it ran')

    link.rpc.mockRejectedValueOnce(new Error('not granted: agent'))
    const refused = await run(async () => ({ action: 'accept', remember: null }))
    expect(refused).toEqual({ content: [{ type: 'text', text: '[Error] not granted: agent' }], isError: true })
  })

  it('sends a call for a member bound to this desktop through its session host', async () => {
    host.meshMemberLink.mockReturnValue(null)
    hostActionReply.mockResolvedValue({ content: [{ type: 'text', text: 'ran on studio' }], isError: false })
    const reply = await run(async () => ({ action: 'accept', remember: null }))
    expect(reply).toEqual({ content: [{ type: 'text', text: 'ran on studio' }] })
    expect(hostActionReply).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'desktop-s1', toolName: 'terminal_tabs' }))
    expect(link.rpc).not.toHaveBeenCalled()
  })
})
