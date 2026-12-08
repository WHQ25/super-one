import type { HostActionToolReply } from '@superone/shared/environment'
import type { TerminalCommandAuthorization, TerminalCommandConfirm, TerminalCommandConfirmRequest } from '@superone/runtime/terminal/command-gate'
import type { RoutedTerminalSubject } from '@superone/runtime/terminal/routed'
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
 * command to approve, this desktop decides it like one of its own commands
 * (`authorize`), and the second call runs it. Closing a user tab there is a
 * plain question (`confirm`). A member bound to this desktop runs it as a Host
 * Action and asks back through this desktop's session host.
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
  /** Decides a `run` / `attach` on the member: mode, member-scoped rules, then the terminal prompt. */
  authorize: (subject: RoutedTerminalSubject, message: string) => Promise<TerminalCommandAuthorization>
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
    const approval = first.approval
    const host = input.memberName ?? input.member
    const message = `On ${host}: ${approval.message}`
    const refused = approval.action === 'close'
      ? await input.confirm({ ...approval, message, allowAlwaysAllow: false }).then(
        (decision) => (decision.action === 'accept' ? null : { status: decision.action === 'decline' ? 'rejected' : 'cancelled', reason: decision.reason ?? '' }),
        (error: unknown) => ({ status: 'cancelled', reason: error instanceof Error ? error.message : String(error) }),
      )
      : await input.authorize({
        action: approval.action,
        command: approval.command,
        cwd: approval.cwd,
        ...(approval.rule ? { rule: approval.rule } : {}),
        ...(approval.tabTitle ? { tabTitle: approval.tabTitle } : {}),
        ...(approval.description ? { description: approval.description } : {}),
        host,
      }, message).then((auth) => (auth.status === 'allowed' ? null : auth))
    if (refused) {
      return { content: [{ type: 'text', text: JSON.stringify({ ...refused, hint: 'Do not retry on your own — wait for the user.' }) }] }
    }
    const second = await call(first.approval)
    if (second.approval) return errorReply(`[Error] The command on ${input.member} changed before it ran; nothing ran. Ask again.`)
    return asTerminalReply(second.reply, input.member)
  } catch (error) {
    return errorReply(`[Error] ${error instanceof Error ? error.message : String(error)}`)
  }
}
