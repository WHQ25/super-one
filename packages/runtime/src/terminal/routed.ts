import { routedTerminalOwner } from '@superone/shared/remote-resource-key'
import type { HarnessId } from '@superone/shared/session-types'
import type { TerminalToolHost } from './agent-terminal'
import {
  authorizeTerminalCommand,
  terminalCommandApprovalLayer,
  type TerminalCommandAuthorization,
  type TerminalCommandConfirm,
  type TerminalCommandSubject,
  type TerminalRuleStore,
} from './command-gate'
import { memberTerminalRules } from './session-rules'
import { executeTerminalTool, isTerminalToolName, MAX_WAIT_TIMEOUT_MS, type TerminalToolReply } from './tools'

/** The member keeps no rules for a routed call: every `run` / `attach` is decided on the session host. */
const ALWAYS_ASK: TerminalRuleStore = {
  isPreapproved: () => false,
  remember: () => {},
}

/** A routed call outlives the longest `terminal_wait_for`, with room for the hop. */
export const ROUTED_TERMINAL_DEADLINE_MS = MAX_WAIT_TIMEOUT_MS + 30_000

export { routedTerminalOwner }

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

/**
 * The command a member asks its session host to approve: what the member
 * resolved the routed `run` / `attach` to (`invocation.raiseInteraction`'s
 * `terminal`). The member runs only this command once approved.
 */
export interface RoutedTerminalSubject {
  action: 'run' | 'attach'
  command: string
  cwd: string
  rule?: string
  tabTitle?: string
  description?: string
  /** The member's own name, shown in the prompt. */
  host?: string
}

const SUBJECT_TEXT_LIMIT = 4_000

/** A well-formed subject from the wire, or null (an older member sends none). */
export function parseRoutedTerminalSubject(value: unknown): RoutedTerminalSubject | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  const text = (key: string) => (typeof v[key] === 'string' && v[key] && (v[key] as string).length <= SUBJECT_TEXT_LIMIT ? v[key] as string : undefined)
  const command = text('command')
  const cwd = text('cwd')
  if ((v.action !== 'run' && v.action !== 'attach') || !command || !cwd) return null
  const rule = text('rule')
  const tabTitle = text('tabTitle')
  const description = text('description')
  const host = text('host')
  return {
    action: v.action, command, cwd,
    ...(rule ? { rule } : {}), ...(tabTitle ? { tabTitle } : {}), ...(description ? { description } : {}), ...(host ? { host } : {}),
  }
}


/**
 * A member asks back about a routed `run` the session's harness already
 * decided: its permission layer saw the call (Claude's auto-mode classifier,
 * Codex's approval policy) and asked the host only through
 * `gateTerminalTabsCall`, which decides a routed `run` under the member's
 * rules. So the ask back is answered without a second prompt. An `attach`
 * names a command only the member sees, and an `executor` harness asks no one
 * first: those are decided when the member asks.
 */
export function routedRunDecidedByHarness(harnessId: HarnessId | undefined, subject: Pick<RoutedTerminalSubject, 'action'>): boolean {
  return terminalCommandApprovalLayer(harnessId) === 'harness' && subject.action === 'run'
}

/** Decides a member's routed command on the session host; `skipPrompt` is the session's permission mode skipping it. */
export type RoutedTerminalGate = (input: {
  sessionId: string
  /** The member's environment id. */
  member: string
  subject: RoutedTerminalSubject
  /** What the member asked, naming itself; the prompt's text. */
  message: string
  signal: AbortSignal
}) => Promise<TerminalCommandAuthorization>

/**
 * The session host decides a routed `run` / `attach` as it decides one of
 * its own (docs/features/terminal-agent-tools.md §5): its session and project
 * rules, scoped to the member, then the terminal prompt with the usual
 * once / session / project choices.
 */
export function authorizeRoutedTerminalCommand(input: {
  rules: TerminalRuleStore
  member: string
  session: { sessionId: string; projectPath: string; confirm: TerminalCommandConfirm }
  subject: RoutedTerminalSubject
  message: string
  signal?: AbortSignal
}): Promise<TerminalCommandAuthorization> {
  const { host, ...subject }: RoutedTerminalSubject = input.subject
  const command: TerminalCommandSubject = subject
  return authorizeTerminalCommand(
    memberTerminalRules(input.rules, input.member),
    { ...input.session, confirm: (request) => input.session.confirm({ ...request, message: input.message, host: host ?? input.member }) },
    command,
    input.signal ? { signal: input.signal } : {},
  )
}
