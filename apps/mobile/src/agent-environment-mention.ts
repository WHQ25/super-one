import type { RelayClient } from '@superone/relay-client'
import {
  agentEnvironmentMentionDisplayName,
  agentEnvironmentNavigateValue,
  filterAgentMentionEnvironments,
  filterAgentMentionTargets,
  type AgentMentionEnvironment,
  type ParsedAgentEnvironmentMentionQuery,
} from '@superone/shared/agent-environment-mention'
import { encodeAgentMentionValue } from '@superone/shared/agent-mention-tags'
import type { AgentMentionTarget } from '@superone/shared/agent-types'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import type { MentionItem } from './mentions'

/**
 * `@agent <env> <name>` on the phone: other machines and the collaborators
 * each can run for this session, as the paired desktop lists them
 * (`environment.agentMentionTargets`). Listing asks every connected machine,
 * so one answer is reused while the user types inside the portal.
 */

const FRESH_MS = 15_000
const cache = new WeakMap<object, Map<string, { at: number; environments: AgentMentionEnvironment[] }>>()

function isTarget(value: unknown): value is AgentMentionTarget {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return typeof row.ref === 'string' && !!row.ref.trim() && typeof row.slug === 'string' && !!row.slug
    && typeof row.displayName === 'string' && !!row.displayName && Array.isArray(row.aliases)
}

/** The desktop's answer, keeping only well-formed machines that can run someone. */
export function parseAgentMentionEnvironments(raw: unknown): AgentMentionEnvironment[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry): AgentMentionEnvironment[] => {
    if (!entry || typeof entry !== 'object') return []
    const row = entry as Record<string, unknown>
    if (typeof row.environmentId !== 'string' || !row.environmentId || typeof row.label !== 'string' || !row.label) return []
    const agents = Array.isArray(row.agents) ? row.agents.filter(isTarget) : []
    return agents.length > 0 ? [{ environmentId: row.environmentId, label: row.label, agents }] : []
  })
}

/** The node a session on `projectPath` runs on; none for a project on the desktop itself. */
async function hostEnvironmentIdOf(client: RelayClient, projectPath?: string): Promise<string | undefined> {
  if (!projectPath || !parseRemoteProjectKey(projectPath)) return undefined
  return (await client.resolveProject(projectPath)).environmentId
}

/** Ask the paired desktop which other machines this session can launch collaborators on. */
export async function requestAgentMentionEnvironments(client: RelayClient, projectPath?: string): Promise<AgentMentionEnvironment[]> {
  const hostEnvironmentId = await hostEnvironmentIdOf(client, projectPath)
  const key = hostEnvironmentId ?? ''
  let byHost = cache.get(client)
  if (!byHost) cache.set(client, byHost = new Map())
  const cached = byHost.get(key)
  if (cached && Date.now() - cached.at < FRESH_MS) return cached.environments
  const result = await client.rpc<{ environments?: unknown; error?: string }>(
    'environment.agentMentionTargets',
    hostEnvironmentId ? { hostEnvironmentId } : {},
  )
  if (result && typeof result === 'object' && 'error' in result && result.error) throw new Error(result.error)
  const environments = parseAgentMentionEnvironments(result?.environments)
  byHost.set(key, { at: Date.now(), environments })
  return environments
}

/** Rows for one step of the portal: the machines, or a chosen machine's collaborators. */
export function agentEnvironmentMentionItems(
  parsed: ParsedAgentEnvironmentMentionQuery,
  environments: readonly AgentMentionEnvironment[],
): MentionItem[] {
  if (parsed.phase === 'environment') {
    return filterAgentMentionEnvironments(environments, parsed.environmentQuery).map((environment) => ({
      kind: 'agent-environment',
      path: environment.environmentId,
      label: environment.label,
      labelIndices: environment.matchIndices,
      description: `${environment.agents.length} collaborator${environment.agents.length === 1 ? '' : 's'}`,
      navigateTo: agentEnvironmentNavigateValue(environment),
    }))
  }
  const { environment } = parsed
  return filterAgentMentionTargets(environment.agents, parsed.nameQuery).map(({ target, matchIndices }) => ({
    kind: 'agent-profile',
    path: encodeAgentMentionValue(target.ref, environment.environmentId),
    // The label starts with the collaborator's name, so its match positions still apply.
    label: agentEnvironmentMentionDisplayName(target, environment),
    labelIndices: matchIndices,
    description: `@${target.slug}`,
    aliases: [...target.aliases],
  }))
}

/** No machine at all, no matching machine, and no matching collaborator are different sentences. */
export function agentEnvironmentMentionEmptyLabel(parsed: ParsedAgentEnvironmentMentionQuery, environmentCount: number): string {
  if (parsed.phase === 'agent') return 'No matching collaborators on this machine'
  return environmentCount === 0 ? 'No other machine can run a collaborator for this session' : 'No matching machines'
}

export function clearAgentMentionEnvironmentsCache(client: object): void {
  cache.delete(client)
}
