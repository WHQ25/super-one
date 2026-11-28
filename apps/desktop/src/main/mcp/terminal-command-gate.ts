import type { AgentEvent } from '@superone/shared/agent-types'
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
