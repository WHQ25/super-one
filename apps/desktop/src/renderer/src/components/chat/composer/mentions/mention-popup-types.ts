import type { MentionKind } from '@/stores/chat'
import type { AgentMentionTarget, ListDirEntry } from '@superone/shared/agent-types'
import type { BuiltinCapabilityId } from '@superone/shared/capability-prompt-tags'
import type { BuiltinMentionMatchRank } from '@superone/shared/mention-capability-match'
import type { ENVIRONMENT_MENTION_KEYWORD, EnvironmentMentionRole, EnvironmentMentionStatus } from '@superone/shared/environment-mention'
import { orderDirectSearchGroups, shouldDirectSearch, type DirectSearchRankedGroup } from '@superone/shared/mention-direct-search'
import { compareMentionMatchKeys, fileMentionMatchKey, gitMentionRefMatchKey, mentionMatchKey, type MentionMatchKey } from '@superone/shared/mention-match-tier'
import { mcpMentionGroupKey } from '@superone/shared/mcp-app-mentions'
import type { McpAppRoute } from '@/lib/mcp-apps/desktop-executor'
import type { BotSummary } from '@superone/shared/bot'
import type { RoomMember } from '@superone/shared/bot-rooms'
import {
  BOT_MENTION_GROUP_ORDER,
  botMentionGroupKey,
  isBotMentionFlatItem,
  type BotMentionFlatItem,
} from '@/components/bots/bot-mentions'
import { groupItems, type PopupGroup } from '../popup-groups'
import { GIT_MENTION_GROUP_ORDER, gitMentionGroupKey, isGitFlatItem, type GitFlatItem } from './GitMentionRows'
import type { McpMentionFlatItem } from './McpMentionRows'
import type { SESSION_MENTION_KEYWORD } from './session-mention-query'

export type SessionPortalId = typeof SESSION_MENTION_KEYWORD

export interface MentionPopupHandle {
  confirmTab: () => void
  confirmEnter: () => void
  getItemCount: () => number
  moveSelection?: (delta: number) => void
  resetSelection?: () => void
}

export interface MentionPopupProps {
  query: string
  selectedIndex?: number
  onSelect: (value: string, action: 'navigate' | 'select', kind?: MentionKind, displayName?: string) => void
  onSetSelectedIndex?: (index: number) => void
  onClose: () => void
  onResultState?: (query: string, isEmpty: boolean) => void
  showAgents?: boolean
  mcpRoute?: McpAppRoute | null
  activeBot?: BotSummary | null
  roomMembers?: readonly RoomMember[]
  roomBots?: readonly BotSummary[]
}

export type FlatItem =
  | {
      kind: 'agent-profile'
      target: AgentMentionTarget
      matchIndices: number[]
      keywordMatchIndices: number[]
      matchRank: BuiltinMentionMatchRank
    }
  | { kind: 'file'; path: string; displayPath: string; isDirectory: boolean; matchIndices: number[] }
  | { kind: 'dir-entry'; entry: ListDirEntry; prefix: string }
  | { kind: 'agent'; name: string; model: string; matchIndices: number[] }
  | { kind: 'miniapp'; appId: string; displayName: string; matchIndices: number[]; iconDataUri?: string }
  | {
      kind: 'capability'
      id: BuiltinCapabilityId
      displayName: string
      matchIndices: number[]
      keywordMatchIndices: number[]
      matchRank: BuiltinMentionMatchRank
      disabled?: boolean
      pending?: boolean
    }
  | {
      kind: 'session-portal'
      id: SessionPortalId
      displayName: string
      matchIndices: number[]
      keywordMatchIndices: number[]
      matchRank: BuiltinMentionMatchRank
    }
  | {
      kind: 'session-project'
      token: string
      label: string
      hint: string
      matchIndices: number[]
    }
  | {
      kind: 'session'
      sessionId: string
      title: string
      lastActiveAt: string
      projectLabel: string
      matchIndices: number[]
    }
  | {
      kind: 'environment-portal'
      id: typeof ENVIRONMENT_MENTION_KEYWORD
      displayName: string
      matchIndices: number[]
      keywordMatchIndices: number[]
      matchRank: BuiltinMentionMatchRank
    }
  | {
      kind: 'environment'
      role: EnvironmentMentionRole
      id: string
      label: string
      status: EnvironmentMentionStatus
      matchIndices: number[]
    }
  | {
      kind: 'desktop-app'
      bundleId: string
      iconDataUri?: string
      displayName: string
      matchIndices: number[]
    }
  | GitFlatItem
  | McpMentionFlatItem
  | BotMentionFlatItem

export const DESKTOP_APP_MENTION_LIMIT = 12

export const MENTION_GROUP_ORDER = [
  'capability',
  'agent-profile',
  ...BOT_MENTION_GROUP_ORDER,
  'session-project',
  'session',
  'environment',
  ...GIT_MENTION_GROUP_ORDER,
  'desktop-app',
  'agent',
  'miniapp',
  'file',
] as const

export function fuzzyMatchIndices(text: string, query: string): number[] | null {
  if (!query) return []
  const tLow = text.toLowerCase()
  const qLow = query.toLowerCase()
  const idx = tLow.indexOf(qLow)
  if (idx < 0) return null
  const indices: number[] = []
  for (let i = 0; i < qLow.length; i++) indices.push(idx + i)
  return indices
}

export function isDirItem(item: FlatItem): boolean {
  if (item.kind === 'dir-entry') return item.entry.isDirectory
  if (item.kind === 'file') return item.isDirectory
  return false
}

export function getNavigatePath(item: FlatItem): string {
  if (item.kind === 'dir-entry') return item.prefix + item.entry.name + '/'
  if (item.kind === 'file') return item.path + '/'
  return ''
}

export function getSelectPath(item: FlatItem): string {
  if (item.kind === 'dir-entry') {
    const name = item.entry.isDirectory ? item.entry.name + '/' : item.entry.name
    return item.prefix + name
  }
  if (item.kind === 'file') return item.isDirectory ? item.path + '/' : item.path
  if (item.kind === 'agent-profile') return item.target.ref
  if (item.kind === 'agent') return item.name
  if (item.kind === 'miniapp') return item.appId
  if (item.kind === 'capability') return item.id
  if (item.kind === 'desktop-app') return item.bundleId
  return ''
}

export function mentionGroupKey(item: FlatItem): string {
  if (isBotMentionFlatItem(item)) return botMentionGroupKey(item)
  if (isGitFlatItem(item)) return gitMentionGroupKey(item)
  if (item.kind === 'agent-profile') return 'agent-profile'
  if (item.kind === 'capability' || item.kind === 'session-portal' || item.kind === 'environment-portal') return 'capability'
  if (item.kind === 'session-project') return 'session-project'
  if (item.kind === 'session') return 'session'
  if (item.kind === 'environment') return 'environment'
  if (item.kind === 'desktop-app') return 'desktop-app'
  if (item.kind === 'agent') return 'agent'
  if (item.kind === 'miniapp') return 'miniapp'
  if (item.kind === 'mcp-resource') return mcpMentionGroupKey(item)
  return 'file'
}

export function flatItemKey(item: FlatItem): string {
  if (isBotMentionFlatItem(item)) {
    if (item.kind === 'bot-portal') return `c-bot-${item.portal}`
    if (item.kind === 'bot-ref') return `bot-${item.id}`
    if (item.kind === 'bot-memory') return `bmem-${item.path}`
    return `bproj-${item.path}`
  }
  if (item.kind === 'git-portal') return `c-${item.id}-portal`
  if (item.kind === 'git-kind') return `gk-${item.refKind}`
  if (item.kind === 'git-ref') return `gr-${item.ref.kind}-${item.ref.id}`
  if (item.kind === 'mcp-resource') return `mcp-${item.server}-${item.tool}-${item.item.uri}`
  if (item.kind === 'session-portal') return 'c-session-portal'
  if (item.kind === 'environment-portal') return 'c-environment-portal'
  if (item.kind === 'session-project') return `sp-${item.token}`
  if (item.kind === 'session') return `sess-${item.sessionId}`
  if (item.kind === 'environment') return `env-${item.role}-${item.id}`
  if (item.kind === 'agent-profile') return `ag-${item.target.ref}`
  if (item.kind === 'capability') return `c-${item.id}`
  if (item.kind === 'desktop-app') return `d-${item.bundleId}`
  if (item.kind === 'miniapp') return `m-${item.appId}`
  if (item.kind === 'agent') return `a-${item.name}`
  if (item.kind === 'file') return `s-${item.path}`
  return `f-${item.prefix}${item.entry.name}`
}

function itemMatchKey(item: FlatItem, trimmed: string): MentionMatchKey | null {
  if (item.kind === 'dir-entry') return fileMentionMatchKey(item.prefix + item.entry.name, trimmed)
  if (item.kind === 'file') return fileMentionMatchKey(item.path, trimmed)
  if (item.kind === 'session') return mentionMatchKey(item.title, trimmed)
  if (item.kind === 'environment') return mentionMatchKey(item.label, trimmed)
  if (item.kind === 'git-ref') return gitMentionRefMatchKey(item.ref, trimmed)
  if (item.kind === 'capability' || item.kind === 'session-portal' || item.kind === 'environment-portal') {
    return mentionMatchKey(item.displayName, trimmed)
  }
  if (item.kind === 'bot-ref' || item.kind === 'bot-project' || item.kind === 'agent') {
    return mentionMatchKey(item.name, trimmed)
  }
  if (item.kind === 'miniapp' || item.kind === 'desktop-app' || item.kind === 'bot-portal') {
    return mentionMatchKey(item.displayName, trimmed)
  }
  if (item.kind === 'mcp-resource') return mentionMatchKey(item.title, trimmed)
  if (item.kind === 'bot-memory') return mentionMatchKey(item.path, trimmed)
  if (item.kind === 'agent-profile') return mentionMatchKey(item.target.displayName, trimmed)
  if (item.kind === 'session-project') return mentionMatchKey(item.label, trimmed)
  return null
}

function isDirectRankedGroup(group: string): group is DirectSearchRankedGroup {
  return (
    group === 'file'
    || group === 'session'
    || group === 'environment'
    || group === 'git-branch'
    || group === 'git-worktree'
    || group === 'git-tag'
  )
}

export function buildMentionGroups(
  flatItems: readonly FlatItem[],
  isRoomMode: boolean,
  mcpGroupKeys: readonly string[],
  query: string,
): PopupGroup<FlatItem>[] {
  const orderSeed = isRoomMode
    ? ['bot-ref', ...MENTION_GROUP_ORDER.filter((key) => key !== 'bot-ref')]
    : MENTION_GROUP_ORDER
  const base = orderSeed.flatMap((key) => (key === 'file' ? [...mcpGroupKeys, key] : [key]))
  const trimmed = query.trim()
  if (!trimmed) return groupItems(flatItems, mentionGroupKey, base)

  const bestByGroup = new Map<string, MentionMatchKey>()
  const directKeys: Partial<Record<DirectSearchRankedGroup, MentionMatchKey>> = {}
  const useDirect = shouldDirectSearch(query)

  for (const item of flatItems) {
    const group = mentionGroupKey(item)
    const match = itemMatchKey(item, trimmed)
    if (!match) continue
    const prev = bestByGroup.get(group)
    if (!prev || compareMentionMatchKeys(match, prev) < 0) {
      bestByGroup.set(group, match)
      if (useDirect && isDirectRankedGroup(group)) {
        directKeys[group] = match
      }
    }
  }

  const order = useDirect ? orderDirectSearchGroups(base, directKeys) : base
  const orderIndex = new Map<string, number>()
  for (let i = 0; i < order.length; i++) orderIndex.set(order[i]!, i)

  const rankedOrder = [...order].sort((a, b) => {
    const cmp = compareMentionMatchKeys(bestByGroup.get(a), bestByGroup.get(b))
    if (cmp !== 0) return cmp
    return (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0)
  })
  return groupItems(flatItems, mentionGroupKey, rankedOrder)
}
