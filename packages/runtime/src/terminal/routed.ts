import type { TerminalToolHost } from './agent-terminal'
import type { TerminalCommandConfirm, TerminalRuleStore } from './command-gate'
import { executeTerminalTool, isTerminalToolName, MAX_WAIT_TIMEOUT_MS, type TerminalToolReply } from './tools'

/** A routed call never matches a saved rule: every `run` / `attach` asks on the session host. */
const ALWAYS_ASK: TerminalRuleStore = {
  isPreapproved: () => false,
  remember: () => {},
}

/** A routed call outlives the longest `terminal_wait_for`, with room for the hop. */
export const ROUTED_TERMINAL_DEADLINE_MS = MAX_WAIT_TIMEOUT_MS + 30_000

/** The owner id of tabs a routed caller opens here: one per member and session. */
export function routedTerminalOwner(member: string, sessionId: string): string {
  return `mesh:${member}:${sessionId}`
}

/**
 * Run a `terminal_*` call another mesh member's session routed to this host,
 * on this host's PTYs. The caller sees the user's tabs and the tabs it opened
 * (owner {@link routedTerminalOwner}); `run` without `cwd` starts in
 * `projectRoot`, this host's checkout of the session's repository, or else in
 * `homeDir`, and a new tab's reply names the directory. No harness answered
 * for it, so every `run` / `attach` goes through `confirm`, which asks on the
 * caller's session host. Saved rules here do not apply, and replies carry no
 * layout note or spilled file the caller could not read.
 */
export function runRoutedTerminalTool(input: {
  manager: TerminalToolHost
  toolName: string
  args: unknown
  caller: { member: string; sessionId: string }
  homeDir: string
  projectRoot?: string | null
  confirm: TerminalCommandConfirm
  signal?: AbortSignal
}): Promise<TerminalToolReply> {
  if (!isTerminalToolName(input.toolName)) {
    return Promise.resolve({ content: [{ type: 'text', text: `[Error] Unknown terminal tool ${input.toolName}.` }], isError: true })
  }
  // The selector named this host; the handler must not read it as another member.
  const { environmentId: _member, ...args } = (input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {}) as Record<string, unknown>
  return executeTerminalTool(input.toolName, args, {
    terminals: { manager: input.manager, rules: ALWAYS_ASK },
    session: {
      sessionId: routedTerminalOwner(input.caller.member, input.caller.sessionId),
      projectPath: input.homeDir,
      cwd: input.projectRoot || input.homeDir,
    },
    confirm: input.confirm,
    // The caller cannot see this host's directories: say where the tab opened.
    openedTabNote: async (terminalId) => ({ cwd: input.manager.get(terminalId)?.cwd }),
    ...(input.signal ? { signal: input.signal } : {}),
  })
}
