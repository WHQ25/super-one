import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalCommandAuthorization, TerminalCommandDecision } from '@superone/runtime/terminal/command-gate'

const link = vi.hoisted(() => ({ rpc: vi.fn() }))
const host = vi.hoisted(() => ({ meshMemberLink: vi.fn() }))
const hostActionReply = vi.hoisted(() => vi.fn())
vi.mock('../environment/environment-host', () => ({ getEnvironmentHost: () => host }))
vi.mock('./mesh-target-route', () => ({ hostActionReply }))

const { runTerminalOnMember } = await import('./mesh-terminal-route')

const APPROVAL = { action: 'run', command: 'uname -s', cwd: '/home/node', message: 'Run uname -s?', allowAlwaysAllow: true }
const OK = { content: [{ type: 'text', text: '{"status":"ok"}' }] }

const ALLOWED = async (): Promise<TerminalCommandAuthorization> => ({ status: 'allowed' })
const NO_CONFIRM = async (): Promise<TerminalCommandDecision> => { throw new Error('not asked') }

function run(authorize: () => Promise<TerminalCommandAuthorization>) {
  return runTerminalOnMember({
    member: 'env-node',
    tool: 'terminal_tabs',
    args: { action: 'run', command: 'uname -s', environmentId: 'env-node' },
    sessionId: 'desktop-s1',
    authorize: vi.fn(authorize),
    confirm: vi.fn(NO_CONFIRM),
  })
}

beforeEach(() => {
  link.rpc.mockReset()
  host.meshMemberLink.mockReset().mockReturnValue(link)
  hostActionReply.mockReset()
})

describe('a desktop session\'s terminal call on a node this desktop dialed', () => {
  it('decides the node\'s command as one of this desktop\'s, then runs exactly that', async () => {
    link.rpc.mockResolvedValueOnce({ approval: APPROVAL }).mockResolvedValueOnce({ reply: OK })
    const authorize = vi.fn(ALLOWED)
    const confirm = vi.fn(NO_CONFIRM)
    const reply = await runTerminalOnMember({ member: 'env-node', memberName: 'node', tool: 'terminal_tabs', args: { action: 'run' }, sessionId: 'desktop-s1', authorize, confirm })

    expect(reply).toEqual(OK)
    expect(authorize).toHaveBeenCalledWith({ action: 'run', command: 'uname -s', cwd: '/home/node', host: 'node' }, 'On node: Run uname -s?')
    expect(confirm).not.toHaveBeenCalled()
    expect(link.rpc).toHaveBeenNthCalledWith(1, 'terminal.tool', { tool: 'terminal_tabs', args: { action: 'run' }, sessionId: 'desktop-s1' })
    expect(link.rpc).toHaveBeenNthCalledWith(2, 'terminal.tool', { tool: 'terminal_tabs', args: { action: 'run' }, sessionId: 'desktop-s1', approved: APPROVAL })
  })

  it('names the session\'s repository on both calls, so the node opens the tab in its checkout of it', async () => {
    link.rpc.mockResolvedValueOnce({ approval: APPROVAL }).mockResolvedValueOnce({ reply: OK })
    const repoIdentity = 'git' + ':https://github.com/WHQ25/super-one'
    await runTerminalOnMember({ member: 'env-node', tool: 'terminal_tabs', args: { action: 'run' }, sessionId: 'desktop-s1', repoIdentity, authorize: ALLOWED, confirm: NO_CONFIRM })
    expect(link.rpc).toHaveBeenNthCalledWith(1, 'terminal.tool', expect.objectContaining({ repoIdentity }))
    expect(link.rpc).toHaveBeenNthCalledWith(2, 'terminal.tool', expect.objectContaining({ repoIdentity, approved: APPROVAL }))
  })

  it('runs nothing when the user declines', async () => {
    link.rpc.mockResolvedValueOnce({ approval: APPROVAL })
    const reply = await run(async () => ({ status: 'rejected', reason: 'not now' }))
    expect(JSON.parse(reply.content[0]!.text)).toMatchObject({ status: 'rejected', reason: 'not now' })
    expect(link.rpc).toHaveBeenCalledTimes(1)
  })

  it('asks once, with no rule to remember, before closing a user tab on the node', async () => {
    const close = { action: 'close', command: 'vim', cwd: '/home/node', message: 'Close the terminal tab “vim”?', allowAlwaysAllow: false }
    link.rpc.mockResolvedValueOnce({ approval: close }).mockResolvedValueOnce({ reply: OK })
    const authorize = vi.fn(ALLOWED)
    const confirm = vi.fn(async () => ({ action: 'accept', remember: null }) as TerminalCommandDecision)
    await runTerminalOnMember({ member: 'env-node', tool: 'terminal_tabs', args: { action: 'close', tab: 't1' }, sessionId: 'desktop-s1', authorize, confirm })
    expect(confirm).toHaveBeenCalledWith({ ...close, message: 'On env-node: Close the terminal tab “vim”?', allowAlwaysAllow: false })
    expect(authorize).not.toHaveBeenCalled()
  })

  it('reports a command that changed between the two calls, and the node\'s refusal', async () => {
    link.rpc.mockResolvedValueOnce({ approval: APPROVAL }).mockResolvedValueOnce({ approval: { ...APPROVAL, command: 'other' } })
    const changed = await run(ALLOWED)
    expect(changed.isError).toBe(true)
    expect(changed.content[0]!.text).toContain('changed before it ran')

    link.rpc.mockRejectedValueOnce(new Error('not granted: agent'))
    const refused = await run(ALLOWED)
    expect(refused).toEqual({ content: [{ type: 'text', text: '[Error] not granted: agent' }], isError: true })
  })

  it('sends a call for a member bound to this desktop through its session host', async () => {
    host.meshMemberLink.mockReturnValue(null)
    hostActionReply.mockResolvedValue({ content: [{ type: 'text', text: 'ran on studio' }], isError: false })
    const reply = await run(ALLOWED)
    expect(reply).toEqual({ content: [{ type: 'text', text: 'ran on studio' }] })
    expect(hostActionReply).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'desktop-s1', toolName: 'terminal_tabs' }))
    expect(link.rpc).not.toHaveBeenCalled()
  })
})
