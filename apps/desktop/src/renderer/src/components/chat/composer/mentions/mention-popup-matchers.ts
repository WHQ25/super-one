import type { TFunction } from 'i18next'
import type { AgentMentionTarget, ListDirEntry, MentionSearchItem, PinnedSessionEntry } from '@superone/shared/agent-types'
import { BUILTIN_CAPABILITIES, type BuiltinCapabilityId } from '@superone/shared/capability-prompt-tags'
import { includeDesktopMention, type DesktopMentionScope } from '@superone/shared/chrome-browser-apps'
import {
  ENVIRONMENT_MENTION_KEYWORD,
  encodeEnvironmentMentionValue,
  filterEnvironmentMentions,
  type EnvironmentMentionCandidate,
} from '@superone/shared/environment-mention'
import type { MentionCatalog } from '@superone/shared/mention-catalog'
import { encodeMcpMentionValue, mcpMentionGroupKey, type McpMentionSource } from '@superone/shared/mcp-app-mentions'
import { ENVIRONMENT_MENTION_NAV_PREFIX } from '@superone/shared/environment-mention'
import type { MentionKind } from '@/stores/chat'
import { encodeGitMentionValue, gitMentionDisplayName } from './git-mention-query'
import { gitMentionGroupLabelKey } from './GitMentionRows'
import { SESSION_MENTION_NAV_PREFIX } from './session-mention-query'
import { agentProfileSelection, getNavigatePath, getSelectPath, isDirItem } from './mention-popup-types'
import {
  AGENT_ENVIRONMENT_MENTION_KEYWORD,
  AGENT_ENVIRONMENT_MENTION_NAV_PREFIX,
  agentEnvironmentNavigateValue,
  filterAgentMentionEnvironments,
  filterAgentMentionTargets,
  type AgentMentionEnvironment,
  type ParsedAgentEnvironmentMentionQuery,
} from '@superone/shared/agent-environment-mention'

type MentionCatalogApp = MentionCatalog['apps'][number]
import { compareBuiltinMentionMatches, matchBuiltinMention } from '@superone/shared/mention-capability-match'
import { sortByBestMentionMatch } from '@superone/shared/mention-match-tier'
import { botIsOffline, type BotSummary } from '@superone/shared/bot'
import { ROOM_MENTION_ALL, type RoomMember } from '@superone/shared/bot-rooms'
import { fuzzyIndices, matchBotMentionPortals } from '@/components/bots/bot-mentions'
import { gitPortalLabelKey, type GitPortalEntryId } from './GitMentionRows'
import { GH_MENTION_KEYWORD, GIT_MENTION_KEYWORD, gitRefMatchIndices, type GitMentionRef } from './git-mention-query'
import type { GitMentionAvailability } from './use-git-mention'
import { SESSION_MENTION_KEYWORD, titleMatchIndices } from './session-mention-query'
import { DESKTOP_APP_MENTION_LIMIT, fuzzyMatchIndices, type FlatItem } from './mention-popup-types'

export function matchMiniApps(miniApps: readonly MentionCatalogApp[], query: string): FlatItem[] {
  const matches: FlatItem[] = []
  for (const app of miniApps) {
    const idMatch = fuzzyMatchIndices(app.path, query)
    const nameMatch = fuzzyMatchIndices(app.label, query)
    if (idMatch === null && nameMatch === null) continue
    matches.push({
      kind: 'miniapp',
      appId: app.path,
      iconDataUri: app.iconDataUri,
      displayName: app.label,
      matchIndices: nameMatch ?? [],
    })
  }
  return matches
}

export function matchAgentTargets(agentTargets: readonly AgentMentionTarget[], query: string): FlatItem[] {
  return filterAgentMentionTargets(agentTargets, query).map((match) => ({ kind: 'agent-profile' as const, ...match }))
}

function capabilityLabel(id: BuiltinCapabilityId, t: TFunction): string {
  if (id === 'computer') return t('chat.mentionPopup.capabilityComputer')
  if (id === 'widget') return t('chat.mentionPopup.capabilityWidget')
  return t('chat.mentionPopup.capabilityBrowser')
}

export function matchCapabilities(params: {
  query: string
  t: TFunction
  catalogReady: boolean
  capabilityEnabled: Record<BuiltinCapabilityId, boolean>
  activeBot: BotSummary | null
  isRoomMode: boolean
  gitAvailability: GitMentionAvailability
  gitGithubAvailable: boolean
}): FlatItem[] {
  const { query, t, catalogReady, capabilityEnabled, activeBot, isRoomMode, gitAvailability, gitGithubAvailable } = params
  const matches: Array<
    Extract<FlatItem, { kind: 'capability' | 'session-portal' | 'environment-portal' | 'agent-environment-portal' | 'git-portal' | 'bot-portal' }>
  > = []

  for (const cap of BUILTIN_CAPABILITIES) {
    const label = capabilityLabel(cap.id, t)
    const scored = matchBuiltinMention(cap.id, [label, cap.displayName], query)
    if (!scored) continue
    matches.push({
      kind: 'capability',
      id: cap.id,
      displayName: label,
      matchIndices: scored.labelIndices,
      keywordMatchIndices: scored.keywordIndices,
      matchRank: scored.rank,
      disabled: catalogReady && !capabilityEnabled[cap.id],
      pending: !catalogReady,
    })
  }

  const sessionLabel = t('chat.mentionPopup.capabilitySession')
  const sessionScored = matchBuiltinMention(SESSION_MENTION_KEYWORD, [sessionLabel, 'Session'], query)
  if (sessionScored) {
    matches.push({
      kind: 'session-portal',
      id: SESSION_MENTION_KEYWORD,
      displayName: sessionLabel,
      matchIndices: sessionScored.labelIndices,
      keywordMatchIndices: sessionScored.keywordIndices,
      matchRank: sessionScored.rank,
    })
  }

  const envLabel = t('chat.mentionPopup.capabilityEnvironment')
  const envScored = matchBuiltinMention(ENVIRONMENT_MENTION_KEYWORD, [envLabel, 'Environment'], query)
  if (envScored) {
    matches.push({
      kind: 'environment-portal',
      id: ENVIRONMENT_MENTION_KEYWORD,
      displayName: envLabel,
      matchIndices: envScored.labelIndices,
      keywordMatchIndices: envScored.keywordIndices,
      matchRank: envScored.rank,
    })
  }

  if (!activeBot && !isRoomMode) {
    const agentLabel = t('chat.mentionPopup.capabilityAgentEnvironment')
    const agentScored = matchBuiltinMention(AGENT_ENVIRONMENT_MENTION_KEYWORD, [agentLabel, 'Agent'], query)
    if (agentScored) {
      matches.push({
        kind: 'agent-environment-portal',
        id: AGENT_ENVIRONMENT_MENTION_KEYWORD,
        displayName: agentLabel,
        matchIndices: agentScored.labelIndices,
        keywordMatchIndices: agentScored.keywordIndices,
        matchRank: agentScored.rank,
      })
    }
  }

  if (activeBot) {
    matches.push(...matchBotMentionPortals(query, t))
  } else if (!isRoomMode) {
    const ghDisabledReason =
      gitAvailability === 'not-repo' || gitAvailability === 'unsupported'
        ? gitAvailability
        : gitAvailability === 'ready' && !gitGithubAvailable ? ('gh-unavailable' as const) : undefined
    const portals: Array<{ id: GitPortalEntryId; aliases: string[]; disabledReason?: 'not-repo' | 'unsupported' | 'gh-unavailable' }> = [
      {
        id: GIT_MENTION_KEYWORD,
        aliases: ['Git'],
        ...(gitAvailability === 'not-repo' || gitAvailability === 'unsupported'
          ? { disabledReason: gitAvailability }
          : {}),
      },
      { id: GH_MENTION_KEYWORD, aliases: ['GitHub'], ...(ghDisabledReason ? { disabledReason: ghDisabledReason } : {}) },
      { id: 'issue', aliases: ['Issue', 'Issues'], ...(ghDisabledReason ? { disabledReason: ghDisabledReason } : {}) },
      { id: 'pr', aliases: ['PR', 'Pull Request', 'Pull Requests'], ...(ghDisabledReason ? { disabledReason: ghDisabledReason } : {}) },
    ]
    for (const portal of portals) {
      const label = t(gitPortalLabelKey(portal.id))
      const scored = matchBuiltinMention(portal.id, [label, ...portal.aliases], query)
      if (!scored) continue
      matches.push({
        kind: 'git-portal',
        id: portal.id,
        displayName: label,
        matchIndices: scored.labelIndices,
        keywordMatchIndices: scored.keywordIndices,
        matchRank: scored.rank,
        ...(portal.disabledReason ? { disabledReason: portal.disabledReason } : {}),
      })
    }
  }

  if (query.trim()) {
    matches.sort((a, b) =>
      compareBuiltinMentionMatches(
        { rank: a.matchRank, keyword: a.kind === 'bot-portal' ? a.portal : a.id },
        { rank: b.matchRank, keyword: b.kind === 'bot-portal' ? b.portal : b.id },
      ),
    )
  }
  return matches
}

export function matchRoomDirectBots(
  roomMembers: readonly RoomMember[],
  roomBots: readonly BotSummary[] | undefined,
  query: string,
  t: TFunction,
): FlatItem[] {
  const descriptions = new Map<string, string>()
  const offline = new Set<string>()
  for (const bot of roomBots ?? []) {
    if (bot.description) descriptions.set(bot.id, bot.description)
    if (botIsOffline(bot)) offline.add(bot.id)
  }
  const trimmed = query.trim()
  const out: FlatItem[] = []
  const allLabel = 'All Bots'
  const allNameIdx = fuzzyIndices(allLabel, trimmed)
  const allSlugIdx = fuzzyIndices(ROOM_MENTION_ALL, trimmed)
  if (allNameIdx !== null || allSlugIdx !== null) {
    out.push({
      kind: 'bot-ref',
      id: ROOM_MENTION_ALL,
      slug: ROOM_MENTION_ALL,
      name: allLabel,
      description: t('rooms.mentionAllHint'),
      everyone: true,
      matchIndices: allNameIdx ?? [],
      keywordMatchIndices: allSlugIdx ?? [],
    })
  }
  for (const member of roomMembers) {
    const nameIdx = fuzzyIndices(member.name, trimmed)
    const slugIdx = fuzzyIndices(member.slug, trimmed)
    const description = descriptions.get(member.botId) ?? ''
    const descIdx = trimmed && description ? fuzzyIndices(description, trimmed) : null
    if (nameIdx === null && slugIdx === null && descIdx === null) continue
    out.push({
      kind: 'bot-ref',
      id: member.botId,
      slug: member.slug,
      name: member.name,
      description,
      ...(offline.has(member.botId) ? { offline: true } : {}),
      avatar: member.avatar,
      ...(member.isMain ? { isMain: true } : {}),
      matchIndices: nameIdx ?? [],
      keywordMatchIndices: slugIdx ?? [],
    })
  }
  return out
}

export function matchDesktopApps(
  installedDesktopApps: readonly MentionCatalogApp[],
  query: string,
  desktopScope: DesktopMentionScope,
  connectedBrowsers?: readonly string[],
): FlatItem[] {
  const matched = installedDesktopApps.filter((app) =>
    desktopAppMatchTexts(app).some((text) => fuzzyMatchIndices(text, query) !== null)
    && includeDesktopMention(app.path, desktopScope, connectedBrowsers))
  // Rank before the cap, or a better match past the first twelve is cut.
  return sortByBestMentionMatch(matched, query, desktopAppMatchTexts)
    .slice(0, DESKTOP_APP_MENTION_LIMIT)
    .map((app) => ({
      kind: 'desktop-app' as const,
      bundleId: app.path,
      ...(app.aliases?.length ? { aliases: app.aliases } : {}),
      iconDataUri: app.iconDataUri,
      displayName: app.label,
      matchIndices: fuzzyMatchIndices(app.label, query)
        ?? (app.aliases ?? []).map((alias) => fuzzyMatchIndices(alias, query)).find((indices) => indices !== null)
        ?? fuzzyMatchIndices(app.path, query)
        ?? [],
    }))
}

function desktopAppMatchTexts(app: MentionCatalogApp): string[] {
  return [app.label, app.path, ...(app.aliases ?? [])]
}

export function toSessionFlatItems(
  rows: readonly PinnedSessionEntry[],
  titleQ: string,
  showProject: boolean,
): FlatItem[] {
  return rows.map((row) => {
    const title = (row.title || 'Untitled').trim() || 'Untitled'
    return {
      kind: 'session' as const,
      sessionId: row.sessionId,
      title,
      lastActiveAt: row.lastActiveAt,
      projectLabel: showProject ? row.folderName : '',
      matchIndices: titleQ ? titleMatchIndices(title, titleQ) : [],
    }
  })
}

export function toEnvironmentFlatItems(
  environmentRows: readonly EnvironmentMentionCandidate[],
  nameQuery: string,
): FlatItem[] {
  return filterEnvironmentMentions(environmentRows, nameQuery).flatMap((row) => {
    if (!encodeEnvironmentMentionValue(row.role, row.id)) return []
    return [{
      kind: 'environment' as const,
      role: row.role,
      id: row.id,
      label: row.label,
      ...(row.status ? { status: row.status } : {}),
      matchIndices: row.matchIndices,
    }]
  })
}

/** `@agent …` rows: the machines, or one machine's collaborators once it is chosen. */
export function toAgentEnvironmentFlatItems(
  parsed: ParsedAgentEnvironmentMentionQuery,
  environments: readonly AgentMentionEnvironment[],
): FlatItem[] {
  if (parsed.phase === 'environment') {
    return filterAgentMentionEnvironments(environments, parsed.environmentQuery).map((environment) => ({
      kind: 'agent-environment' as const,
      environmentId: environment.environmentId,
      label: environment.label,
      agentCount: environment.agents.length,
      matchIndices: environment.matchIndices,
    }))
  }
  const environment = { environmentId: parsed.environment.environmentId, label: parsed.environment.label }
  return filterAgentMentionTargets(parsed.environment.agents, parsed.nameQuery)
    .map((match) => ({ kind: 'agent-profile' as const, ...match, environment }))
}

export function toGitRefItems(refs: readonly GitMentionRef[], refQuery: string): FlatItem[] {
  return refs.map((ref) => {
    const indices = gitRefMatchIndices(ref, refQuery)
    return { kind: 'git-ref' as const, ref, matchIndices: indices.label, detailMatchIndices: indices.detail }
  })
}

/** Rows that open a portal step instead of inserting a chip, on Tab and Enter alike. */
export function isNavigateOnlyItem(item: FlatItem): boolean {
  return item.kind === 'bot-portal' || item.kind === 'session-portal' || item.kind === 'session-project'
    || item.kind === 'environment-portal' || item.kind === 'agent-environment-portal' || item.kind === 'agent-environment'
    || item.kind === 'git-portal' || item.kind === 'git-kind'
}

export function dispatchMentionItemSelect(
  item: FlatItem,
  action: 'navigate' | 'select',
  onSelect: (value: string, action: 'navigate' | 'select', kind?: MentionKind, displayName?: string) => void,
): void {
  if (item.kind === 'capability' && (item.disabled || item.pending)) return
  if (item.kind === 'bot-portal') { onSelect(`${item.portal} `, 'navigate'); return }
  if (item.kind === 'bot-ref') { onSelect(item.slug, 'select', 'agent', item.everyone ? ROOM_MENTION_ALL : item.name); return }
  if (item.kind === 'bot-memory') { onSelect(`memory/${item.path}`, 'select', 'file', item.path); return }
  if (item.kind === 'bot-project') { onSelect(`${item.path}/`, 'select', 'directory', item.name); return }
  if (item.kind === 'session-portal') { onSelect(SESSION_MENTION_NAV_PREFIX, 'navigate'); return }
  if (item.kind === 'environment-portal') { onSelect(ENVIRONMENT_MENTION_NAV_PREFIX, 'navigate'); return }
  if (item.kind === 'agent-environment-portal') { onSelect(AGENT_ENVIRONMENT_MENTION_NAV_PREFIX, 'navigate'); return }
  if (item.kind === 'agent-environment') { onSelect(agentEnvironmentNavigateValue(item), 'navigate'); return }
  if (item.kind === 'environment') {
    const value = encodeEnvironmentMentionValue(item.role, item.id)
    if (value) onSelect(value, 'select', 'environment', item.label)
    return
  }
  if (item.kind === 'session-project') { onSelect(`${SESSION_MENTION_KEYWORD} ${item.token} `, 'navigate'); return }
  if (item.kind === 'session') { onSelect(item.sessionId, 'select', 'session', item.title); return }
  if (item.kind === 'git-portal') { if (item.disabledReason === undefined) onSelect(`${item.id} `, 'navigate'); return }
  if (item.kind === 'git-kind') { onSelect(`${item.portal} ${item.refKind} `, 'navigate'); return }
  if (item.kind === 'git-ref') { onSelect(encodeGitMentionValue(item.ref.kind, item.ref.id, item.ref.host), 'select', 'git', gitMentionDisplayName(item.ref)); return }
  if (item.kind === 'agent-profile') {
    const { value, displayName } = agentProfileSelection(item)
    onSelect(value, 'select', 'agent-profile', displayName)
    return
  }
  if (item.kind === 'mcp-resource') { onSelect(encodeMcpMentionValue(item.server, item.item.uri), 'select', 'mcp-resource', item.item.label); return }
  if (action === 'navigate' && isDirItem(item)) onSelect(getNavigatePath(item), 'navigate')
  else if (item.kind === 'miniapp') onSelect(item.appId, 'select', 'miniapp', item.displayName)
  else if (item.kind === 'desktop-app') onSelect(item.bundleId, 'select', 'desktop-app', item.displayName)
  else if (item.kind === 'capability') onSelect(item.id, 'select', item.id, item.displayName)
  else onSelect(getSelectPath(item), 'select')
}

export function assembleFlatMentionItems(params: {
  isBotPortalMode: boolean
  matchedBotPortalItems: FlatItem[]
  isEnvironmentMode: boolean
  matchedEnvironments: FlatItem[]
  isAgentEnvironmentMode: boolean
  matchedAgentEnvironmentItems: FlatItem[]
  isGitMode: boolean
  matchedGitItems: FlatItem[]
  isSessionMode: boolean
  matchedSessionProjects: FlatItem[]
  matchedSessions: FlatItem[]
  isBrowseMode: boolean
  browseDir: string
  query: string
  dirEntries: readonly ListDirEntry[]
  searchResults: readonly MentionSearchItem[]
  agentEntries: readonly { name: string; model: string }[]
  scopeDir: string | undefined
  fileFallback: boolean
  directSearch: boolean
  matchedAgentTargets: FlatItem[]
  matchedCapabilities: FlatItem[]
  directBotItems: FlatItem[]
  plainEnvironments: FlatItem[]
  plainSessions: FlatItem[]
  plainGitItems: FlatItem[]
  matchedDesktopApps: FlatItem[]
  matchedMiniApps: FlatItem[]
  mcpItems: FlatItem[]
}): FlatItem[] {
  if (params.isBotPortalMode) return params.matchedBotPortalItems
  if (params.isEnvironmentMode) return params.matchedEnvironments
  if (params.isAgentEnvironmentMode) return params.matchedAgentEnvironmentItems
  if (params.isGitMode) return params.matchedGitItems
  if (params.isSessionMode) return [...params.matchedSessionProjects, ...params.matchedSessions]
  if (params.isBrowseMode && (params.dirEntries.length > 0 || !params.query)) {
    const items: FlatItem[] = [
      ...params.matchedAgentTargets,
      ...params.matchedCapabilities,
      ...params.directBotItems,
      ...params.plainEnvironments,
      ...(params.directSearch ? params.plainSessions : []),
      ...(params.directSearch ? params.plainGitItems : []),
      ...params.matchedDesktopApps,
      ...params.matchedMiniApps,
      ...params.mcpItems,
    ]
    for (const entry of params.dirEntries) items.push({ kind: 'dir-entry', entry, prefix: params.browseDir })
    if (!params.query) {
      for (const a of params.agentEntries) items.push({ kind: 'agent', name: a.name, model: a.model, matchIndices: [] })
    }
    return items
  }

  const displayScope = params.fileFallback ? undefined : params.scopeDir
  const prefixLen = displayScope?.length ?? 0
  const items: FlatItem[] = [
    ...params.matchedAgentTargets,
    ...params.matchedCapabilities,
    ...params.directBotItems,
    ...params.plainEnvironments,
    ...params.plainSessions,
    ...params.plainGitItems,
    ...params.matchedDesktopApps,
    ...params.matchedMiniApps,
    ...params.mcpItems,
  ]
  for (const item of params.searchResults) {
    if (item.kind === 'agent') {
      items.push({ kind: 'agent', name: item.name, model: item.model, matchIndices: item.matchIndices })
    } else {
      const displayPath = displayScope ? item.path.slice(prefixLen) : item.path
      const displayIndices = displayScope ? item.matchIndices.map((i) => i - prefixLen).filter((i) => i >= 0) : item.matchIndices
      items.push({ kind: 'file', path: item.path, displayPath, isDirectory: item.isDirectory, matchIndices: displayIndices })
    }
  }
  return items
}

export function resolveMentionGroupLabel(
  key: string,
  t: TFunction,
  sessionPhase: string | undefined,
  mcpSources: readonly McpMentionSource[],
): string {
  const gitKey = gitMentionGroupLabelKey(key)
  if (gitKey) return t(gitKey)
  if (key === 'bot-ref') return t('chat.mentionPopup.sectionBots')
  if (key === 'bot-memory') return t('chat.mentionPopup.sectionMemory')
  if (key === 'bot-project') return t('chat.mentionPopup.sectionProjects')
  if (key === 'agent-profile') return t('chat.mentionPopup.groupCollaborators')
  if (key === 'agent-environment') return t('chat.mentionPopup.groupAgentEnvironments')
  if (key === 'capability') return t('chat.mentionPopup.groupCapabilities')
  if (key === 'session-project') return t('chat.mentionPopup.groupSessionProjects')
  if (key === 'session') {
    return sessionPhase === 'recent'
      ? t('chat.mentionPopup.groupRecentSessions')
      : t('chat.mentionPopup.groupSessions')
  }
  if (key === 'environment') return t('chat.mentionPopup.groupEnvironments')
  if (key === 'desktop-app') return t('chat.mentionPopup.groupDesktopApps')
  if (key === 'agent') return t('chat.mentionPopup.groupAgents')
  if (key === 'miniapp') return t('chat.mentionPopup.groupMiniApps')
  const source = mcpSources.find((value) => mcpMentionGroupKey(value) === key)
  return source ? source.title : t('chat.mentionPopup.groupFiles')
}
