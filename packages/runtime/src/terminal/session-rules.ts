import { isTerminalCommandAllowed } from '@superone/shared/terminal-command-rules'
import type { TerminalRuleStore } from './command-gate'

/**
 * "Allow for this session" rules for `terminal_tabs run` / `attach`: the same regex
 * grammar as the host's per-project rules, but held in memory for one chat session
 * and dropped when it is disposed. Like WebMCP's session trust, this is host-owned
 * so every harness shares one answer.
 */
const sessionRules = new Map<string, Set<string>>()

const MEMBER_SEPARATOR = ' @ '

/**
 * The key a rule store is given for a command on another mesh member: a rule
 * remembered there covers that member only, never this host or another member.
 * Session rules under it are forgotten with the session.
 */
export function memberTerminalRuleKey(key: string, member: string): string {
  return `${key}${MEMBER_SEPARATOR}${member}`
}

/** `rules` as seen for commands on `member`: session and project rules kept apart per member. */
export function memberTerminalRules(rules: TerminalRuleStore, member: string): TerminalRuleStore {
  return {
    isPreapproved: (projectKey, sessionId, command) =>
      rules.isPreapproved(memberTerminalRuleKey(projectKey, member), memberTerminalRuleKey(sessionId, member), command),
    remember: (scope, projectKey, sessionId, pattern) =>
      rules.remember(scope, memberTerminalRuleKey(projectKey, member), memberTerminalRuleKey(sessionId, member), pattern),
  }
}

export function addSessionTerminalCommandRule(sessionId: string, pattern: string): void {
  let rules = sessionRules.get(sessionId)
  if (!rules) {
    rules = new Set()
    sessionRules.set(sessionId, rules)
  }
  rules.add(pattern)
}

export function isTerminalCommandAllowedForSession(sessionId: string, command: string): boolean {
  const rules = sessionRules.get(sessionId)
  return rules ? isTerminalCommandAllowed([...rules], command) : false
}

/** Called when a session is disposed or closed; a session that is gone keeps no grants. */
export function forgetSessionTerminalCommandRules(sessionId: string): void {
  sessionRules.delete(sessionId)
  const memberKeys = `${sessionId}${MEMBER_SEPARATOR}`
  for (const key of [...sessionRules.keys()]) if (key.startsWith(memberKeys)) sessionRules.delete(key)
}

export function clearSessionTerminalCommandRulesForTests(): void {
  sessionRules.clear()
}
