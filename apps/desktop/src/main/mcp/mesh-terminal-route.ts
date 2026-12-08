import type { HostActionToolReply } from '@superone/shared/environment'
import type { TerminalCommandConfirm, TerminalCommandConfirmRequest } from '@superone/runtime/terminal/command-gate'
import type { TerminalToolReply } from '@superone/runtime/terminal/tools'
import { hostActionReply } from './mesh-target-route'

type TerminalToolRpcResult = { approval?: TerminalCommandConfirmRequest; reply?: HostActionToolReply }

function errorReply(text: string): TerminalToolReply {
  return { content: [{ type: 'text', text }], isError: true }
}

/** Another member's reply, in the shape this desktop's terminal tools return. */
function asTerminalReply(reply: HostActionToolReply | undefined, member: string): TerminalToolReply {
  if (!reply) return errorReply(`[Error] ${member} returned no reply.`)
  return reply.isError ? { content: reply.content, isError: true } : { content: reply.content }
}

/**
 * Run a desktop session's `terminal_*` on another mesh member. A node this
 * desktop dialed runs it with `terminal.tool`: the first call returns the
 * command to approve, this desktop asks its user, and the second call runs it.
 * A member bound to this desktop runs it as a Host Action and asks back through
 * this desktop's session host.
 */
export async function runTerminalOnMember(input: {
  member: string
  /** The member's roster name, shown in the approval prompt. */
  memberName?: string
  tool: string
  args: unknown
  sessionId: string
  /** The session's project identity (`git:<origin url>`): the node opens a new tab in its checkout of it. */
  repoIdentity?: string | null
  confirm: TerminalCommandConfirm
  signal?: AbortSignal
}): Promise<TerminalToolReply> {
  const { getEnvironmentHost } = await import('../environment/environment-host')
  const link = getEnvironmentHost().meshMemberLink(input.member)
  if (!link) return asTerminalReply(await hostActionReply({ sessionId: input.sessionId, toolName: input.tool, args: input.args, signal: input.signal }), input.member)
  const call = (approved?: TerminalCommandConfirmRequest) => link.rpc('terminal.tool', {
    tool: input.tool,
    args: input.args,
    sessionId: input.sessionId,
    // On both calls, so the approved command resolves to the same directory.
    ...(input.repoIdentity ? { repoIdentity: input.repoIdentity } : {}),
    ...(approved ? { approved } : {}),
  }) as Promise<TerminalToolRpcResult>
  try {
    const first = await call()
    if (!first.approval) return asTerminalReply(first.reply, input.member)
    // Saved rules do not cover another member's terminal: no "always allow".
    const decision = await input.confirm({ ...first.approval, message: `On ${input.memberName ?? input.member}: ${first.approval.message}`, allowAlwaysAllow: false })
    if (decision.action !== 'accept') {
      const status = decision.action === 'decline' ? 'rejected' : 'cancelled'
      return { content: [{ type: 'text', text: JSON.stringify({ status, reason: decision.reason ?? '', hint: 'Do not retry on your own — wait for the user.' }) }] }
    }
    const second = await call(first.approval)
    if (second.approval) return errorReply(`[Error] The command on ${input.member} changed before it ran; nothing ran. Ask again.`)
    return asTerminalReply(second.reply, input.member)
  } catch (error) {
    return errorReply(`[Error] ${error instanceof Error ? error.message : String(error)}`)
  }
}
