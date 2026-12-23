/**
 * Sidebar row for a session listed by a remote node.
 *
 * Every current harness id is listed on purpose: a new HarnessId fails this
 * file's typecheck until it is mapped. Incoming `acp` resolves to a concrete id.
 */
import type { HarnessId, SessionBotSource, SessionHistoryEntry } from '@superone/shared/agent-types'
import { acpAgentIdForHarness, isAcpProtocolHarness, resolveLegacyHarnessId } from '@superone/shared/acp-brand'
import { providerSessionIdFromResume } from '@superone/shared/environment'
import { parseTagsJson } from '@superone/shared/session-tags'

const REMOTE_LISTED_HARNESS = {
  claude: true,
  codex: true,
  'acp-grok': true,
  'acp-antigravity': true,
  opencode: true,
  cursor: true,
  dsh: true,
} satisfies Record<HarnessId, true>

function listedProvider(rawHarness: string, acpAgentId: string | null, providerId: string | null): HarnessId {
  return resolveLegacyHarnessId(rawHarness, { acpAgentId, providerId })
    ?? (Object.hasOwn(REMOTE_LISTED_HARNESS, rawHarness) ? rawHarness as HarnessId : 'claude')
}

/** Map a node session record (or gateway list item) to the sidebar history row. */
export function mapRemoteSessionRow(raw: unknown): SessionHistoryEntry {
  const s = (raw ?? {}) as {
    sessionId?: string
    title?: string | null
    updatedAt?: number
    createdAt?: number
    harnessId?: string
    providerId?: string
    transcript?: unknown[]
    /** Slim session.list rows prefer this over shipping the full transcript. */
    messageCount?: number
    isPinned?: boolean
    isHidden?: boolean
    isSettled?: boolean
    /** Absolute host cwd when the session is bound to a worktree (or an explicit root). */
    cwd?: string | null
    /** Bare harness session/thread id (desktop Copy Session ID). */
    providerSessionId?: string | null
    /** Prefixed resume token from node SessionRuntime. */
    providerResume?: string | null
    acpAgentId?: string | null
    tags?: unknown
    /** Spawn parent on this host. List rows omit it for roots. */
    parentSessionId?: string | null
    continuedFrom?: string | null
    childCount?: number
    /** Present only when the owning host stored an explicit unread receipt. */
    unread?: boolean
    worktreePath?: string | null
    isWorktree?: boolean
    gitBranch?: string | null
    isAutomation?: boolean
    automationId?: string | null
    botSource?: SessionBotSource
    botControl?: 'bot' | 'user'
  }
  const sessionId = String(s.sessionId ?? '')
  const ts = s.updatedAt ?? s.createdAt ?? Date.now()
  const cwd = typeof s.cwd === 'string' && s.cwd.trim() ? s.cwd.trim() : null
  const messageCount =
    typeof s.messageCount === 'number' && Number.isFinite(s.messageCount)
      ? Math.max(0, Math.floor(s.messageCount))
      : Array.isArray(s.transcript)
        ? s.transcript.length
        : 0
  const providerSessionId =
    (typeof s.providerSessionId === 'string' && s.providerSessionId.trim()
      ? s.providerSessionId.trim()
      : null) ?? providerSessionIdFromResume(s.providerResume)
  const rawHarness = String(s.harnessId || s.providerId || 'claude')
  const listedAgentId = typeof s.acpAgentId === 'string' && s.acpAgentId.trim()
    ? s.acpAgentId.trim()
    : null
  const providerId = typeof s.providerId === 'string' ? s.providerId : null
  const provider = listedProvider(rawHarness, listedAgentId, providerId)
  const acpAgentId = listedAgentId ?? (isAcpProtocolHarness(provider) ? acpAgentIdForHarness(provider) : null)
  const tags = parseTagsJson(s.tags)
  const parentSessionId = typeof s.parentSessionId === 'string' && s.parentSessionId.trim()
    ? s.parentSessionId.trim()
    : null
  const worktreePath = typeof s.worktreePath === 'string' && s.worktreePath.trim() ? s.worktreePath.trim() : cwd
  return {
    sessionId,
    title: (s.title && String(s.title).trim()) || 'New session',
    lastActiveAt: new Date(ts).toISOString(),
    provider,
    messageCount,
    isPinned: Boolean(s.isPinned),
    isHidden: Boolean(s.isHidden),
    ...(s.isSettled ? { isSettled: true } : {}),
    worktreePath: worktreePath ?? undefined,
    isWorktree: typeof s.isWorktree === 'boolean' ? s.isWorktree : Boolean(worktreePath),
    ...(typeof s.gitBranch === 'string' && s.gitBranch ? { gitBranch: s.gitBranch } : {}),
    ...(s.isAutomation ? { isAutomation: true } : {}),
    ...(typeof s.automationId === 'string' && s.automationId ? { automationId: s.automationId } : {}),
    ...(providerSessionId ? { providerSessionId } : {}),
    ...(acpAgentId ? { acpAgentId } : {}),
    ...(parentSessionId ? { parentSessionId } : {}),
    ...(typeof s.continuedFrom === 'string' && s.continuedFrom.trim() ? { continuedFrom: s.continuedFrom.trim() } : {}),
    ...(typeof s.childCount === 'number' && s.childCount > 0 ? { childCount: s.childCount } : {}),
    ...(tags.length ? { tags } : {}),
    ...(s.unread === true ? { unread: true } : {}),
    ...(s.botSource ? { botSource: s.botSource } : {}),
    ...(s.botControl ? { botControl: s.botControl } : {}),
  }
}
