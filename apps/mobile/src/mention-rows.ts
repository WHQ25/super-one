import { BUILTIN_CAPABILITIES, isBuiltinCapabilityId } from '@superone/shared/capability-prompt-tags'
import { rankMentionGroups } from '@superone/shared/mention-group-rank'
import { bestMentionMatchKey, fileMentionMatchKey, gitMentionRefMatchKey, mentionMatchKey, type MentionMatchKey } from '@superone/shared/mention-match-tier'
import { compareBuiltinMentionMatches, matchBuiltinMention } from '@superone/shared/mention-capability-match'
import type { PopupGroup } from '@superone/shared/popup-groups'
import { SESSION_MENTION_KEYWORD, SESSION_MENTION_NAV_PREFIX } from '@superone/shared/session-mention-query'
import { ENVIRONMENT_MENTION_KEYWORD, ENVIRONMENT_MENTION_NAV_PREFIX } from '@superone/shared/environment-mention'
import { AGENT_ENVIRONMENT_MENTION_KEYWORD, AGENT_ENVIRONMENT_MENTION_NAV_PREFIX } from '@superone/shared/agent-environment-mention'
import { GH_MENTION_KEYWORD, GH_MENTION_NAV_PREFIX, GIT_MENTION_KEYWORD, GIT_MENTION_NAV_PREFIX, isGitHubRefKind, parseGitMentionValue, type GitMentionCapabilities } from '@superone/shared/git-mention-query'
import { encodeMcpMentionValue, mcpMentionGroupKey, mcpMentionMatchIndices, type McpMentionSource } from '@superone/shared/mcp-app-mentions'
import { GH_UNAVAILABLE_HINT } from './git-mention'
import type { MentionItem } from './mentions'

/**
 * Desktop's group order, adopted verbatim so `@` puts the same thing in the
 * same place on both surfaces.
 *
 * Mobile used to merge agent profiles with project agents, and mini-apps with
 * desktop apps. They are different things — a launchable collaborator is not a
 * project agent — and merging them also meant the two orders could never agree.
 *
 * `groupItems` drops any key missing from this list **silently**, so a new
 * mention kind must be mapped in `mentionGroupKey` and listed here, or its rows
 * simply stop appearing.
 */
export const MENTION_GROUP_ORDER = [
  'capability',
  'agent-profile',
  'session-project',
  'session',
  'environment',
  'agent-environment',
  'git-kind',
  'git-branch',
  'git-commit',
  'git-worktree',
  'git-tag',
  'git-issue',
  'git-pr',
  'desktop-app',
  'agent',
  'miniapp',
  'file',
] as const

export type MentionGroupKey = typeof MENTION_GROUP_ORDER[number]
/** One section per MCP server tool, titled by the server and placed before Files, as on the desktop. */
export type McpMentionGroupKey = `mcp:${string}`

export const MENTION_GROUP_LABELS: Record<MentionGroupKey, string> = {
  capability: 'Built-in',
  'agent-profile': 'Collaborators',
  'session-project': 'Project scope',
  session: 'Sessions',
  environment: 'Environments',
  'agent-environment': 'Machines',
  'git-kind': 'Ref type',
  'git-branch': 'Branches',
  'git-commit': 'Commits',
  'git-worktree': 'Worktrees',
  'git-tag': 'Tags',
  'git-issue': 'Issues',
  'git-pr': 'Pull requests',
  'desktop-app': 'Desktop Apps',
  agent: 'Agents',
  miniapp: 'Mini apps',
  file: 'Files',
}

/**
 * One mention row, in the desktop popup's shape.
 *
 * Every row there is a **single line** (`mentionRowClass` —
 * `flex items-center`): an icon, the name, a quiet inline note beside it, and
 * at most a small badge at the end. The exceptions get a second line: a
 * switched-off capability says where to switch it on, and rows whose name
 * shares its line with a description — a session's project and age, a git
 * ref's subject, sha or author — put that description underneath, as the
 * desktop does once its popup is narrow (`mention-row-layout.ts`). A phone is
 * always that narrow.
 *
 * Mobile used to give every row a second line — the path under a filename, the
 * project under a session title, prose under a capability. That is a different
 * component wearing the same name, and it made the list twice as tall for
 * information the first line already carried.
 */
export interface MentionRow {
  item: MentionItem
  /** What the row shows, with the highlight over it. */
  label: string
  labelIndices: number[]
  /**
   * Quiet text right after the name: an `@handle`, or a project's path. Decided
   * here rather than in the renderer, which cannot know that a capability's
   * handle is its id while its description is prose — highlighting the prose
   * with indices scored against the id colours the wrong characters.
   */
  inline?: string
  inlineIndices: number[]
  /** Quiet text pushed to the end of the row — the project a session is in. */
  trailing?: string
  /** A small pill at the end of the first line: a model, `current`, or `Off`. */
  badge?: { text: string; tone: 'muted' | 'accent' }
  /** The quiet second line: where to switch a capability back on, or what describes the name. */
  hint?: string
  hintIndices?: number[]
  /**
   * The other half of the second line, in the same type as `hint`, kept in a
   * fixed column so it lines up across rows. A session's age (`3h`, `2w`).
   */
  hintTrailing?: string
  /** Visible but not selectable. */
  disabled?: boolean
}

export function mentionGroupKey(item: MentionItem): MentionGroupKey | McpMentionGroupKey {
  if (item.kind === 'mcp-resource' && item.mcpGroup) return item.mcpGroup
  // The session portal is a built-in the user reaches the same way, so it
  // belongs in the same group and the same ranking.
  if (item.kind === 'builtin' || item.kind === 'session-portal' || item.kind === 'environment-portal' || item.kind === 'agent-environment-portal' || item.kind === 'git-portal' || isBuiltinCapabilityId(item.kind)) return 'capability'
  if (item.kind === 'agent-profile') return 'agent-profile'
  if (item.kind === 'session-project') return 'session-project'
  if (item.kind === 'session') return 'session'
  if (item.kind === 'environment') return 'environment'
  if (item.kind === 'agent-environment') return 'agent-environment'
  if (item.kind === 'git-kind') return 'git-kind'
  if (item.kind === 'git-ref') return `git-${parseGitMentionValue(item.path)?.kind ?? 'branch'}`
  if (item.kind === 'desktop-app') return 'desktop-app'
  if (item.kind === 'agent') return 'agent'
  if (item.kind === 'miniapp') return 'miniapp'
  return 'file'
}

/**
 * What a file row shows: the path, minus the directory already typed.
 *
 * The desktop shows the whole relative path and drops only the scope prefix
 * (`MentionPopup.tsx:784`) — not the basename. Two files called `index.ts` are
 * otherwise indistinguishable, which is the case the path is there for.
 */
export function mentionDisplayName(item: MentionItem, scopeDir = ''): string {
  if (item.label) return item.label
  const path = item.path
  return scopeDir && path.startsWith(scopeDir) ? path.slice(scopeDir.length) : path
}

/**
 * Shift host match indices onto the string the row shows.
 *
 * The host scores the whole path and re-bases its indices onto it, so a scoped
 * row displaying `app.ts` out of `src/app.ts` has to subtract the same prefix
 * the display did. Indices that fall outside are dropped rather than drawn in
 * the wrong place.
 */
export function shiftIndices(indices: readonly number[], offset: number, length: number): number[] {
  if (!indices.length) return []
  if (!offset) return [...indices]
  return indices.map((index) => index - offset).filter((index) => index >= 0 && index < length)
}

export interface MentionRowInput {
  /** Rows the host produced: files, project agents, mini-apps, desktop apps. */
  remote: MentionItem[]
  /** Launchable provider identities, from the host's collaboration registry. */
  agentProfiles: MentionItem[]
  /** Capability ids the desktop currently has switched on; unset until it answers, which hides the whole catalog. */
  capabilityIds?: unknown
  /**
   * The query is anchored — to a directory (`@src/app`) or to the session
   * portal (`@session …`) — so only the producer's own rows apply. A
   * capability that happens to match the last segment would be answering a
   * question the user did not ask.
   */
  scoped?: boolean
  /** Directory prefix to drop from file paths, as the desktop does. */
  scopeDir?: string
  /** What the `@git` / `@gh` portals can do here; an older host leaves it unset. */
  gitAvailability?: GitMentionCapabilities
  /** Items the session's MCP servers answered with, one source per server tool. */
  mcp?: McpMentionSource[]
}


/**
 * Rank within a group, never across groups.
 *
 * `@co` preferring Codex is a fact about the collaborators group, not about the
 * whole list — capabilities still come first. And an empty query keeps catalog
 * order, so bare `@` is not silently re-sorted by a tie-breaker.
 */
function rankBuiltins<T extends { row: MentionRow; keyword: string; rank: 0 | 1 | 2 }>(
  matches: T[],
  query: string,
): MentionRow[] {
  if (query.trim()) {
    matches.sort((a, b) =>
      compareBuiltinMentionMatches({ rank: a.rank, keyword: a.keyword }, { rank: b.rank, keyword: b.keyword }))
  }
  return matches.map((match) => match.row)
}

/**
 * The `@session` portal, ranked among the capabilities rather than beside them.
 *
 * It is not a capability — selecting it navigates instead of inserting a tag —
 * but it is discovered the same way, so hiding it in its own group would make
 * it findable only by people who already know it exists.
 */
const SESSION_PORTAL = {
  id: SESSION_MENTION_KEYWORD,
  displayName: 'Session',
}
const ENVIRONMENT_PORTAL = {
  id: ENVIRONMENT_MENTION_KEYWORD,
  displayName: 'Environment',
}
/** `@agent <env> <name>`: a collaborator on another machine. */
const AGENT_ENVIRONMENT_PORTAL = {
  id: AGENT_ENVIRONMENT_MENTION_KEYWORD,
  displayName: 'Agent on Another Machine',
}
const GIT_PORTALS = [
  { id: GIT_MENTION_KEYWORD, displayName: 'Git', aliases: [] as string[], nav: GIT_MENTION_NAV_PREFIX },
  { id: GH_MENTION_KEYWORD, displayName: 'GitHub', aliases: ['issue', 'pr'], nav: GH_MENTION_NAV_PREFIX },
] as const

/** Why a git portal cannot be entered here, or null when it can. */
function gitPortalDisabledHint(portal: (typeof GIT_PORTALS)[number]['id'], caps?: GitMentionCapabilities): string | null {
  if (caps?.repo === 'not-repo') return 'Not a git repository'
  if (caps?.repo === 'unsupported') return 'Update the remote node to mention git refs'
  if (portal === GH_MENTION_KEYWORD && caps?.repo === 'ready' && !caps.github) return GH_UNAVAILABLE_HINT
  return null
}

/** Where a switched-off capability is switched back on. */
function capabilityHint(id: string): string {
  if (id === 'computer') return 'Enable Computer Use in the desktop settings'
  if (id === 'browser') return 'Enable Browser CDP in the desktop settings'
  return 'Enable it in the desktop settings'
}

function capabilityRows(query: string, capabilityIds: unknown[], gitAvailability?: GitMentionCapabilities): MentionRow[] {
  const available = new Set(capabilityIds.filter((id): id is string => typeof id === 'string' && isBuiltinCapabilityId(id)))
  // Typed up front: the portal joins this list and its keyword is not one of
  // the capability ids.
  const matches: { keyword: string; rank: 0 | 1 | 2; row: MentionRow }[] = BUILTIN_CAPABILITIES.flatMap((capability) => {
    const scored = matchBuiltinMention(capability.id, [capability.displayName], query)
    if (!scored) return []
    return [{
      keyword: capability.id,
      rank: scored.rank,
      row: {
        item: {
          kind: 'builtin',
          path: capability.id,
          label: capability.displayName,
          description: capability.intent,
        } as MentionItem,
        label: capability.displayName,
        labelIndices: scored.labelIndices,
        // A working capability shows its handle; a switched-off one shows why
        // instead, which is the one row that earns a second line. Filtering it
        // out entirely would make the feature look absent.
        ...(available.has(capability.id)
          ? { inline: `@${capability.id}`, inlineIndices: scored.keywordIndices }
          : { inlineIndices: [], disabled: true, hint: capabilityHint(capability.id),
              badge: { text: 'Off', tone: 'muted' as const } }),
      },
    }]
  })
  const portal = matchBuiltinMention(SESSION_PORTAL.id, [SESSION_PORTAL.displayName], query)
  if (portal) {
    matches.push({
      keyword: SESSION_PORTAL.id,
      rank: portal.rank,
      row: {
        item: {
          kind: 'session-portal',
          path: SESSION_PORTAL.id,
          label: SESSION_PORTAL.displayName,
          navigateTo: SESSION_MENTION_NAV_PREFIX,
        } as MentionItem,
        label: SESSION_PORTAL.displayName,
        labelIndices: portal.labelIndices,
        inline: `@${SESSION_PORTAL.id}`,
        inlineIndices: portal.keywordIndices,
      },
    })
  }
  for (const portal of [
    { ...ENVIRONMENT_PORTAL, kind: 'environment-portal', nav: ENVIRONMENT_MENTION_NAV_PREFIX },
    { ...AGENT_ENVIRONMENT_PORTAL, kind: 'agent-environment-portal', nav: AGENT_ENVIRONMENT_MENTION_NAV_PREFIX },
  ]) {
    const scored = matchBuiltinMention(portal.id, [portal.displayName], query)
    if (!scored) continue
    matches.push({
      keyword: portal.id,
      rank: scored.rank,
      row: {
        item: {
          kind: portal.kind,
          path: portal.id,
          label: portal.displayName,
          navigateTo: portal.nav,
        } as MentionItem,
        label: portal.displayName,
        labelIndices: scored.labelIndices,
        inline: `@${portal.id}`,
        inlineIndices: scored.keywordIndices,
      },
    })
  }
  for (const portal of GIT_PORTALS) {
    const scored = matchBuiltinMention(portal.id, [portal.displayName, ...portal.aliases], query)
    if (!scored) continue
    // Listed but not enterable outside a repository or without gh, as on the
    // desktop — hiding it would make the feature look absent rather than
    // inapplicable here.
    const hint = gitPortalDisabledHint(portal.id, gitAvailability)
    matches.push({
      keyword: portal.id,
      rank: scored.rank,
      row: {
        item: {
          kind: 'git-portal',
          path: portal.id,
          label: portal.displayName,
          ...(hint ? {} : { navigateTo: portal.nav }),
        } as MentionItem,
        label: portal.displayName,
        labelIndices: scored.labelIndices,
        ...(hint
          ? { inlineIndices: [], disabled: true, hint, badge: { text: 'Off', tone: 'muted' as const } }
          : { inline: `@${portal.id}`, inlineIndices: scored.keywordIndices }),
      },
    })
  }
  return rankBuiltins(matches, query)
}

function agentProfileRows(query: string, profiles: MentionItem[]): MentionRow[] {
  const matches = profiles.flatMap((item) => {
    const keyword = (item.description ?? '').replace(/^@/, '') || item.path
    const label = mentionDisplayName(item)
    // Slug first, so `@co` prefers Codex. An alias matches but never
    // highlights — highlighting a string the row does not show is a lie.
    let scored = matchBuiltinMention(keyword, [label], query)
    if (!scored) {
      for (const alias of item.aliases ?? []) {
        const aliasMatch = matchBuiltinMention(alias, [label], query)
        if (aliasMatch) { scored = { ...aliasMatch, keywordIndices: [] }; break }
      }
    }
    if (!scored) return []
    return [{
      keyword,
      rank: scored.rank,
      row: {
        item,
        label,
        labelIndices: scored.labelIndices,
        // The provider ref used to sit under the name. The desktop shows the
        // slug beside it and nothing else — the ref is what gets inserted, not
        // something the user picks by.
        inline: `@${keyword}`,
        inlineIndices: scored.keywordIndices,
      },
    }]
  })
  return rankBuiltins(matches, query)
}

/**
 * Build every row the `@` overlay can show, ranked and de-duplicated.
 *
 * Desktop apps need a query. Bare `@` on the desktop shows capabilities and
 * files, not the twelve applications the host happens to return first; matching
 * that keeps the empty state readable.
 */
export function buildMentionRows(query: string, input: MentionRowInput): MentionRow[] {
  const hasQuery = !!query.trim()
  // Until the host answers, its catalog is not guessed at: a default list would
  // be corrected in front of the user a moment later.
  const rows = input.scoped || !Array.isArray(input.capabilityIds)
    ? []
    : [...capabilityRows(query, input.capabilityIds, input.gitAvailability), ...agentProfileRows(query, input.agentProfiles)]
  const seen = new Set(rows.map((row) => mentionRowKey(row.item)))
  for (const item of input.remote) {
    const key = mentionRowKey(item)
    if (seen.has(key)) continue
    if (item.kind === 'desktop-app' && !hasQuery) continue
    seen.add(key)
    rows.push(remoteRow(item, input.scopeDir ?? ''))
  }
  for (const source of input.mcp ?? []) rows.push(...source.items.map((item) => mcpRow(source, item, query)))
  return rows
}

/** A server item: its title, with the description or name under it as the desktop stacks it when narrow. */
function mcpRow(source: McpMentionSource, entry: McpMentionSource['items'][number], query: string): MentionRow {
  const item: MentionItem = {
    kind: 'mcp-resource', path: encodeMcpMentionValue(source.server, entry.uri), label: entry.label,
    ...(entry.detail ? { description: entry.detail } : {}), mcpGroup: mcpMentionGroupKey(source),
  }
  return {
    item, label: entry.label, labelIndices: mcpMentionMatchIndices(entry.label, query), inlineIndices: [],
    ...(entry.detail ? { hint: entry.detail, hintIndices: mcpMentionMatchIndices(entry.detail, query) } : {}),
  }
}

/**
 * A row for something the host produced, in the shape its kind takes on the
 * desktop: one line, with what distinguishes it pushed to the end.
 */
function remoteRow(item: MentionItem, scopeDir: string): MentionRow {
  const label = mentionDisplayName(item, scopeDir)
  const offset = item.label ? 0 : item.path.length - label.length
  const labelIndices = item.labelIndices ?? shiftIndices(item.matchIndices ?? [], offset, label.length)
  const row: MentionRow = { item, label, labelIndices, inlineIndices: [] }
  if (item.kind === 'session' || item.kind === 'environment') {
    // Project and age share the second line. A phone is always as narrow as
    // the desktop popup when it drops that pair under the title. An environment
    // uses the same line for its role and connection.
    return { ...row, ...(item.description ? { hint: item.description } : {}),
      ...(item.badge ? { hintTrailing: item.badge } : {}) }
  }
  if (item.kind === 'session-project' || item.kind === 'git-kind' || item.kind === 'agent-environment' || item.kind === 'agent-profile') {
    // `current project` / the path: the desktop shows it inline, not underneath.
    return { ...row, ...(item.description ? { inline: item.description } : {}) }
  }
  if (item.kind === 'git-ref') {
    const kind = parseGitMentionValue(item.path)?.kind
    const badge = item.badge ? { badge: { text: item.badge, tone: 'muted' as const } } : {}
    // A commit (subject as its label) and an issue / PR (`#n title`) carry
    // author · age under the name — after the sha, where a sha query highlights.
    if ((kind === 'commit' && item.description) || (kind && isGitHubRefKind(kind))) {
      const hint = [item.description, item.rootPath].filter(Boolean).join(' · ')
      return { ...row, ...(hint ? { hint, hintIndices: item.descriptionIndices ?? [] } : {}), ...badge }
    }
    // Branch / worktree / tag: the subject, path or message under the name; a
    // branch's age (or `current` pill) stays at the end of the first line.
    return { ...row, ...(item.description ? { hint: item.description, hintIndices: item.descriptionIndices ?? [] } : {}),
      ...(item.rootPath ? { trailing: item.rootPath } : {}), ...badge }
  }
  if (item.kind === 'agent') {
    // `inherit` is what the desktop prints for an agent that names no model.
    return { ...row, badge: { text: item.badge || 'inherit', tone: 'muted' } }
  }
  if (item.kind === 'desktop-app') {
    return { ...row, badge: { text: 'Computer Use', tone: 'accent' } }
  }
  // Which checkout a multi-root hit came from goes where a session's project
  // goes — at the end of the same line, not under it.
  const root = item.rootPath?.replace(/[/\\]+$/, '').split(/[/\\]/).pop()
  return root ? { ...row, trailing: root } : row
}

/**
 * Identity of a row, for de-duplication and for React.
 *
 * The path alone is not it: with additional directories in scope, two roots can
 * each hold `src/index.ts`, and keying on the path would silently drop one of
 * two genuinely different files.
 */
export function mentionRowKey(item: MentionItem): string {
  return `${item.kind}:${item.rootPath ? `${item.rootPath}\0` : ''}${item.path}`
}

function rowMatchKey(row: MentionRow, query: string): MentionMatchKey | null {
  const { item } = row
  const key = mentionGroupKey(item)
  if (key === 'file') return fileMentionMatchKey(item.path, query)
  if (item.kind === 'git-ref') {
    const parsed = parseGitMentionValue(item.path)
    return gitMentionRefMatchKey({
      kind: parsed?.kind ?? key.slice('git-'.length),
      id: parsed?.id ?? row.label,
      label: row.label,
      detail: item.description,
    }, query)
  }
  // A session's or environment's path is an id, and an MCP item's is a chip value: not what the user typed.
  if (key === 'session' || key === 'environment' || key === 'agent-environment' || item.kind === 'mcp-resource') return mentionMatchKey(row.label, query)
  // A collaborator's handle rides in `description`; elsewhere that is prose.
  const handle = item.kind === 'agent-profile' ? item.description?.replace(/^@/, '') : undefined
  return bestMentionMatchKey([row.label, item.path, handle, ...(item.aliases ?? [])], query)
}

/** Search hits and catalog apps arrive unranked; every other producer ranks its own rows. */
function isMatchSortable(row: MentionRow): boolean {
  return row.item.kind === 'file' || row.item.kind === 'desktop-app' || row.item.kind === 'miniapp'
}

export function groupMentionRows(rows: MentionRow[], query = ''): PopupGroup<MentionRow>[] {
  const mcp = [...new Set(rows.flatMap((row) => row.item.mcpGroup ? [row.item.mcpGroup] : []))]
  const base = MENTION_GROUP_ORDER.flatMap((key) => key === 'file' ? [...mcp, key] : [key])
  return rankMentionGroups({
    items: rows,
    base,
    query,
    groupOf: (row) => mentionGroupKey(row.item),
    matchKey: rowMatchKey,
    sortable: isMatchSortable,
  })
}
