/**
 * `@agent <env> <name>`: a collaborator on another machine, shared by desktop and phone.
 *
 *   @agent                 the machines this session can launch collaborators on
 *   @agent <env>           filter those machines
 *   @agent <env> <name>    that machine's collaborators, filtered by name
 *
 * The session host's own collaborators stay plain `@claude` rows; this portal
 * lists only other machines. A machine label may contain spaces, so `<env>` is
 * the longest known label the text starts with, followed by a space.
 * A chosen row is an agent chip whose value carries the environment
 * (`encodeAgentMentionValue`).
 *
 * Everything here is pure. Listing machines and their agents is host work.
 */

import type { AgentMentionTarget } from './agent-types'
import { fuzzyMatch } from './fuzzy-match'
import { compareMentionMatchKeys, mentionMatchKey } from './mention-match-tier'
import { compareBuiltinMentionMatches, matchBuiltinMention, type BuiltinMentionMatchRank } from './mention-capability-match'

export const AGENT_ENVIRONMENT_MENTION_KEYWORD = 'agent'

/** Navigate prefix when the user opens the portal. */
export const AGENT_ENVIRONMENT_MENTION_NAV_PREFIX = 'agent '

/** Another machine and the collaborators a session can launch there. */
export interface AgentMentionEnvironment {
  environmentId: string
  label: string
  agents: AgentMentionTarget[]
}

export type ParsedAgentEnvironmentMentionQuery =
  | { phase: 'environment'; environmentQuery: string }
  | { phase: 'agent'; environment: AgentMentionEnvironment; nameQuery: string }

/** True inside `@agent` (`agent` or `agent …`). `@agents` is not this. */
export function isAgentEnvironmentMentionQuery(query: string): boolean {
  return new RegExp(`^${AGENT_ENVIRONMENT_MENTION_KEYWORD}(?:\\s|$)`, 'i').test(query)
}

/** The portal's phase, or null when this is not `@agent`. */
export function parseAgentEnvironmentMentionQuery(
  query: string,
  environments: readonly AgentMentionEnvironment[],
): ParsedAgentEnvironmentMentionQuery | null {
  if (!isAgentEnvironmentMentionQuery(query)) return null
  const rest = query.slice(AGENT_ENVIRONMENT_MENTION_KEYWORD.length).replace(/^\s+/, '')
  const lower = rest.toLowerCase()
  let chosen: AgentMentionEnvironment | null = null
  for (const environment of environments) {
    const label = environment.label.toLowerCase()
    if (lower.startsWith(`${label} `) && (!chosen || label.length > chosen.label.length)) chosen = environment
  }
  if (chosen) return { phase: 'agent', environment: chosen, nameQuery: rest.slice(chosen.label.length + 1).trim() }
  return { phase: 'environment', environmentQuery: rest.trim() }
}

/** Navigate value that opens one machine's collaborators. */
export function agentEnvironmentNavigateValue(environment: Pick<AgentMentionEnvironment, 'label'>): string {
  return `${AGENT_ENVIRONMENT_MENTION_NAV_PREFIX}${environment.label} `
}

/** Ghost hint for what is still missing. */
export function remainingAgentEnvironmentArgumentHint(
  queryAfterAt: string,
  environments: readonly AgentMentionEnvironment[],
): string | null {
  const parsed = parseAgentEnvironmentMentionQuery(queryAfterAt, environments)
  if (!parsed) return null
  if (parsed.phase === 'environment') return parsed.environmentQuery ? null : '<env> <name>'
  return parsed.nameQuery ? null : '<name>'
}

/** Machines whose label matches, best first. */
export function filterAgentMentionEnvironments(
  environments: readonly AgentMentionEnvironment[],
  query: string,
): Array<AgentMentionEnvironment & { matchIndices: number[] }> {
  const trimmed = query.trim()
  const rows = environments.flatMap((environment) => {
    const matched = trimmed ? fuzzyMatch(trimmed, environment.label) : null
    if (matched && !matched.match) return []
    return [{ ...environment, matchIndices: matched?.indices ?? [] }]
  })
  if (trimmed) {
    rows.sort((a, b) =>
      compareMentionMatchKeys(mentionMatchKey(a.label, trimmed), mentionMatchKey(b.label, trimmed)) || a.label.localeCompare(b.label))
  }
  return rows
}

export interface AgentMentionTargetMatch {
  target: AgentMentionTarget
  matchIndices: number[]
  keywordMatchIndices: number[]
  matchRank: BuiltinMentionMatchRank
}

/**
 * Collaborators matching a typed keyword (slug, then aliases) or name, best
 * first: the plain `@claude` rows and one machine's rows rank alike.
 */
export function filterAgentMentionTargets(agents: readonly AgentMentionTarget[], query: string): AgentMentionTargetMatch[] {
  const matches: AgentMentionTargetMatch[] = []
  for (const target of agents) {
    let scored = matchBuiltinMention(target.slug, [target.displayName], query)
    if (!scored) {
      for (const alias of target.aliases) {
        const aliasMatch = matchBuiltinMention(alias, [target.displayName], query)
        if (aliasMatch) {
          scored = { ...aliasMatch, keywordIndices: [] }
          break
        }
      }
    }
    if (!scored) continue
    matches.push({ target, matchIndices: scored.labelIndices, keywordMatchIndices: scored.keywordIndices, matchRank: scored.rank })
  }
  if (query.trim()) {
    matches.sort((a, b) => compareBuiltinMentionMatches({ rank: a.matchRank, keyword: a.target.slug }, { rank: b.matchRank, keyword: b.target.slug }))
  }
  return matches
}

/** Chip label: the collaborator and the machine it runs on. */
export function agentEnvironmentMentionDisplayName(target: Pick<AgentMentionTarget, 'displayName'>, environment: Pick<AgentMentionEnvironment, 'label'>): string {
  return `${target.displayName} · ${environment.label}`
}
