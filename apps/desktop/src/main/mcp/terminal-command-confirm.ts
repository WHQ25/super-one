/**
 * Host permission_request prompt for `terminal_tabs run` / `attach` / `close`.
 *
 * Pattern: device_request_control — raise a host permission_request and block until
 * the user answers via Session.respondToPermission, which is what makes it work on ACP
 * and OpenCode as well as Claude and Codex. Raised by `terminal-command-gate.ts` from
 * whichever layer authorizes the command for the session's harness.
 *
 * The subject is the *command*, not the terminal (docs/features/terminal-agent-tools.md
 * §5): the offered rule is a regex over the command, remembered for this chat session
 * or for the project, so the user approves `bun run storybook` the way they would in
 * their shell tool, and control of the tab ends when the command does.
 */

import type { AgentEvent } from '@superone/shared/agent-types'
import {
  TERMINAL_TABS_QUALIFIED,
  terminalCommandConfirmPayload,
  terminalCommandRememberScope,
  type TerminalCommandConfirmRequest,
  type TerminalCommandDecision,
} from '@superone/runtime/terminal/command-gate'
import { HostConfirmRegistry } from '../session/host-confirm-registry'

const CONFIRM_TIMEOUT_MS = 120_000

export { TERMINAL_TABS_QUALIFIED, terminalCommandRememberScope }
export type { TerminalCommandDecision }

const confirms = new HostConfirmRegistry<TerminalCommandDecision>({
  idPrefix: 'terminalcmd',
  timeoutMs: CONFIRM_TIMEOUT_MS,
  timeoutError: () => new Error(`Terminal command approval timed out after ${CONFIRM_TIMEOUT_MS}ms`),
})

/** Settle from `Session.respondToPermission`. */
export function resolveTerminalCommandConfirm(
  requestId: string,
  action: 'accept' | 'decline',
  alwaysAllow = false,
  reason?: string,
  formAnswers?: Record<string, unknown>,
): boolean {
  if (action === 'decline') return confirms.settle(requestId, false, { action: 'decline', reason })
  return confirms.settle(requestId, true, { action: 'accept', remember: terminalCommandRememberScope(alwaysAllow, formAnswers) })
}

export function rejectTerminalCommandConfirm(requestId: string, reason: string): boolean {
  return confirms.settle(requestId, false, { action: 'cancel', reason })
}

export async function awaitTerminalCommandConfirm(
  opts: TerminalCommandConfirmRequest & { emitHostEvent: (event: AgentEvent) => void; waitForever?: boolean },
): Promise<TerminalCommandDecision> {
  return confirms.open(
    { emitHostEvent: opts.emitHostEvent },
    (requestId) => ({ requestId, toolUseId: requestId, ...terminalCommandConfirmPayload(opts) }),
    {
      ...(opts.signal ? { signal: opts.signal } : {}),
      abortError: () => new Error('Terminal command approval cancelled'),
      ...(opts.waitForever ? { waitForever: true } : {}),
    },
  )
}

/** Test helper — drop parked prompts without settling their waiters. */
export function clearTerminalCommandConfirmsForTests(): void {
  confirms.clearForTests()
}
