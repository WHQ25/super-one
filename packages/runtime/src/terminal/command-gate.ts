import type { PermissionRequest } from '@superone/shared/agent-types'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness-capabilities'
import type { HarnessId } from '@superone/shared/session-types'
import { MCP_SUPERONE_TOOL_PREFIX, superoneBareToolName } from '@superone/shared/superone-host-owned-tools'
import { resolveTerminalCommandRule, type TerminalCommandRuleScope } from '@superone/shared/terminal-command-rules'

/**
 * The one place a `terminal_tabs run` / `attach` command is authorized
 * (docs/features/terminal-agent-tools.md §5), shared by every host that runs
 * the terminal tools.
 *
 * Which layer calls it depends on the harness
 * (`HARNESS_CAPABILITIES[harness].terminalCommandApproval`):
 *
 * - `harness`: `terminal_tabs` is withheld from the harness's auto-allow projection, so
 *   the harness's own permission layer sees the command first — Claude's auto-mode
 *   classifier, Codex's approval policy / Guardian reviewer, the yolo modes of the
 *   others. Only when the harness asks the host does the host call this gate, which
 *   answers from the remembered rules or the terminal prompt. The executor then runs
 *   the command without asking again.
 * - `executor`: the harness auto-approves MCP tools with no host hook (Cursor), so the
 *   executor calls the gate itself before typing anything.
 *
 * A remembered grant is a regex rule over the command, kept for this chat session or for
 * the project — never the harness's own name-level "always allow", which would cover
 * every future command.
 */

export const TERMINAL_TABS_QUALIFIED = `${MCP_SUPERONE_TOOL_PREFIX}terminal_tabs`

/** `terminal_tabs` under any harness spelling (`mcp__superone__…`, `superone__…`, `superone_…`). */
export function isTerminalTabsToolName(name: string | undefined): boolean {
  return !!name && name !== 'terminal_tabs' && superoneBareToolName(name) === 'terminal_tabs'
}

export interface TerminalRuleStore {
  isPreapproved(projectKey: string, sessionId: string, command: string): boolean
  remember(scope: TerminalCommandRuleScope, projectKey: string, sessionId: string, pattern: string): void
}

export type TerminalCommandDecision =
  /** `remember` = "and stop asking for commands matching the rule" for that lifetime. */
  | { action: 'accept'; remember: TerminalCommandRuleScope | null }
  | { action: 'decline' | 'cancel'; reason?: string }

/** A `terminal_command_confirm` prompt, in host-neutral terms. */
export interface TerminalCommandConfirmRequest {
  action: 'run' | 'attach' | 'close'
  command: string
  cwd: string
  /** The rule a remembered grant would store; shown so the user knows what they are granting. */
  rule?: string
  tabTitle?: string
  /** The mesh member the command runs on, by name; absent for this host's own terminal. */
  host?: string
  description?: string
  message: string
  /** `close` of a user tab never offers a remembered grant. */
  allowAlwaysAllow: boolean
  /** The harness flagged the call (Claude's classifier): open on Deny, no one-key approve. */
  defaultToNo?: boolean
  /** Why the harness did not clear the call itself, when it said. */
  decisionReason?: string
  signal?: AbortSignal
}

/**
 * Raise the prompt through the host's permission path and wait for the answer.
 * Rejects when the prompt is withdrawn (interrupt, timeout) before the user answers.
 */
export type TerminalCommandConfirm = (request: TerminalCommandConfirmRequest) => Promise<TerminalCommandDecision>

/** The `permission_request` fields of a terminal prompt; the host adds its own request id. */
export function terminalCommandConfirmPayload(request: TerminalCommandConfirmRequest): Pick<
  PermissionRequest,
  'toolName' | 'input' | 'allowAlwaysAllow' | 'supportsAlwaysPersist' | 'defaultToNo' | 'decisionReason' | 'requestKind' | 'serverName' | 'message'
> {
  return {
    toolName: TERMINAL_TABS_QUALIFIED,
    input: {
      action: request.action,
      command: request.command,
      cwd: request.cwd,
      ...(request.tabTitle ? { tab: request.tabTitle } : {}),
      ...(request.host ? { host: request.host } : {}),
      ...(request.rule ? { rule: request.rule } : {}),
      ...(request.description ? { description: request.description } : {}),
    },
    allowAlwaysAllow: request.allowAlwaysAllow,
    supportsAlwaysPersist: request.allowAlwaysAllow,
    ...(request.defaultToNo ? { defaultToNo: true } : {}),
    ...(request.decisionReason ? { decisionReason: request.decisionReason } : {}),
    requestKind: 'terminal_command_confirm',
    serverName: 'superone',
    message: request.message,
  }
}

/**
 * The client answers with the generic `alwaysAllow` flag plus `formAnswers.scope`
 * naming the lifetime; a bare `alwaysAllow` (mobile, older clients) means the project.
 */
export function terminalCommandRememberScope(alwaysAllow: boolean, formAnswers?: Record<string, unknown>): TerminalCommandRuleScope | null {
  if (formAnswers?.scope === 'session') return 'session'
  if (formAnswers?.scope === 'project' || alwaysAllow) return 'project'
  return null
}

export interface TerminalCommandSession {
  sessionId: string
  projectPath: string
  confirm: TerminalCommandConfirm
}

export interface TerminalCommandSubject {
  action: 'run' | 'attach'
  command: string
  cwd: string
  tabTitle?: string
  /** The agent's proposed rule (`terminal_tabs.rule`), validated before it is shown. */
  rule?: unknown
  description?: string
  /** The mesh member the command runs on, by name; absent for this host's own terminal. */
  host?: string
}

export type TerminalCommandAuthorization =
  | { status: 'allowed' }
  /** The user said no; `reason` is what they typed, if anything. */
  | { status: 'rejected'; reason: string }
  /** The prompt was withdrawn (interrupt, timeout) before the user answered. */
  | { status: 'cancelled'; reason: string }

export interface TerminalCommandGateOptions {
  signal?: AbortSignal
  /** The harness flagged the call (Claude's classifier): open on Deny, no one-key approve. */
  defaultToNo?: boolean
  /** Why the harness did not clear the call itself, when it said. */
  decisionReason?: string
}

export function terminalCommandApprovalLayer(harnessId: HarnessId | undefined): 'harness' | 'executor' {
  return harnessId ? HARNESS_CAPABILITIES[harnessId].terminalCommandApproval : 'executor'
}

export async function authorizeTerminalCommand(
  rules: TerminalRuleStore,
  session: TerminalCommandSession,
  subject: TerminalCommandSubject,
  opts: TerminalCommandGateOptions = {},
): Promise<TerminalCommandAuthorization> {
  if (rules.isPreapproved(session.projectPath, session.sessionId, subject.command)) return { status: 'allowed' }
  const rule = resolveTerminalCommandRule(subject.rule, subject.command)
  let decision
  try {
    decision = await session.confirm({
      action: subject.action,
      command: subject.command,
      cwd: subject.cwd,
      rule,
      tabTitle: subject.tabTitle,
      description: subject.description,
      ...(subject.host ? { host: subject.host } : {}),
      message: subject.action === 'run'
        ? `Run \`${subject.command}\` in a terminal tab${subject.host ? ` on ${subject.host}` : ''} (${subject.cwd})?`
        : `Let the agent interact with \`${subject.command}\` running in tab “${subject.tabTitle ?? ''}”?`,
      allowAlwaysAllow: true,
      defaultToNo: opts.defaultToNo,
      decisionReason: opts.decisionReason,
      signal: opts.signal,
    })
  } catch (error) {
    return { status: 'cancelled', reason: error instanceof Error ? error.message : String(error) }
  }
  if (decision.action !== 'accept') return { status: 'rejected', reason: decision.reason ?? 'User declined' }
  if (decision.remember) rules.remember(decision.remember, session.projectPath, session.sessionId, rule)
  return { status: 'allowed' }
}
