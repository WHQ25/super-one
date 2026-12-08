import type { AgentEvent } from '@superone/shared/agent-types'
import type { HarnessId } from '@superone/shared/session-types'
import { authorizeRoutedTerminalCommand, routedRunDecidedByHarness, type RoutedTerminalSubject } from '@superone/runtime/terminal/routed'
import {
  authorizeTerminalCommand as authorizeWithConfirm,
  terminalCommandApprovalLayer,
  type TerminalCommandAuthorization,
  type TerminalCommandConfirm,
  type TerminalCommandGateOptions,
  type TerminalCommandSubject,
  type TerminalRuleStore,
} from '@superone/runtime/terminal/command-gate'
import { awaitTerminalCommandConfirm } from './terminal-command-confirm'

/**
 * Desktop binding of the shared terminal command gate
 * (`@superone/runtime/terminal/command-gate`, docs/features/terminal-agent-tools.md §5):
 * the prompt is a host `permission_request` raised on the session.
 */

export { terminalCommandApprovalLayer }
export type {
  TerminalCommandAuthorization,
  TerminalCommandGateOptions,
  TerminalCommandSubject,
  TerminalRuleStore,
}

export interface TerminalCommandSession {
  sessionId: string
  projectPath: string
  emitHostEvent: (event: AgentEvent) => void
}

/** The terminal prompt as a host permission request on this session. */
export function terminalCommandConfirmFor(emitHostEvent: (event: AgentEvent) => void): TerminalCommandConfirm {
  return (request) => awaitTerminalCommandConfirm({ ...request, emitHostEvent })
}

export function authorizeTerminalCommand(
  rules: TerminalRuleStore,
  session: TerminalCommandSession,
  subject: TerminalCommandSubject,
  opts: TerminalCommandGateOptions = {},
): Promise<TerminalCommandAuthorization> {
  return authorizeWithConfirm(
    rules,
    { sessionId: session.sessionId, projectPath: session.projectPath, confirm: terminalCommandConfirmFor(session.emitHostEvent) },
    subject,
    opts,
  )
}

/** A remembered rule needs the terminal tool deps; without them every command asks. */
const NO_RULES: TerminalRuleStore = { isPreapproved: () => false, remember: () => {} }

export interface RoutedTerminalSession {
  sessionId: string
  projectPath: string
  harnessId?: HarnessId
  permissionMode?: string
  emitHostEvent: (event: AgentEvent) => void
}

/**
 * A command another mesh member runs for this desktop's session, decided as
 * a command here would be (docs/features/terminal-agent-tools.md §5). A `run`
 * the harness already decided passes, and so does every command in a mode in
 * which the harness never asks about its own (`bypassPermissions`); otherwise
 * the member-scoped rules, then the terminal prompt, which like any
 * permission waits without a deadline.
 */
export async function authorizeRoutedTerminal(
  session: RoutedTerminalSession,
  input: { member: string; subject: RoutedTerminalSubject; message: string; signal?: AbortSignal },
): Promise<TerminalCommandAuthorization> {
  if (terminalCommandApprovalLayer(session.harnessId) === 'harness' && session.permissionMode === 'bypassPermissions') {
    return { status: 'allowed' }
  }
  const { getTerminalToolDeps } = await import('./superone-mcp-server')
  const deps = getTerminalToolDeps()
  // The harness gate decides a `run` only with the terminal tools in place.
  if (deps && routedRunDecidedByHarness(session.harnessId, input.subject)) return { status: 'allowed' }
  return authorizeRoutedTerminalCommand({
    rules: deps?.rules ?? NO_RULES,
    member: input.member,
    session: {
      sessionId: session.sessionId,
      projectPath: session.projectPath,
      confirm: (request) => awaitTerminalCommandConfirm({ ...request, emitHostEvent: session.emitHostEvent, waitForever: true }),
    },
    subject: input.subject,
    message: input.message,
    ...(input.signal ? { signal: input.signal } : {}),
  })
}
