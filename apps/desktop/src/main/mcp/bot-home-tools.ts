import { randomUUID } from 'node:crypto'
import type {
  BotHomeArtifactRef,
  BotHomeAppViewRef,
} from '@superone/shared/bot-home'
import type {
  BotSessionListItem,
  BotSessionReadResult,
  BotSessionSendTarget,
} from '@superone/shared/bot-program'
import { botForNodeSession, getBotRow } from '../db/db-bots'
import { botNodeId } from '../bots/bot-node'
import { getActiveHomeSessionTurn } from '../bots/bot-home-side-effects'
import { publishBotHomePost, type PreparePublication } from '../bots/bot-home-publication'
import type { BotHomeRouter } from '../bots/bot-home-router'
import type { BotHomeService } from '../bots/bot-home-service'
import { BOTS_DISABLED_MESSAGE, getBotService } from '../bots/bot-service'
import { sanitizeAttachmentMetadataForDecision } from '../bots/bot-home-attachments'
import { denyMainThreadOnlyIfSubagent } from './main-thread-session-guard'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

export const BOT_HOME_EXPLICIT_TOOL_NAMES = [
  'bot_home_read',
  'bot_home_post',
  'bot_session_list',
  'bot_session_read',
  'bot_session_handoff',
] as const

export type BotHomeExplicitToolName = (typeof BOT_HOME_EXPLICIT_TOOL_NAMES)[number]

export const BOT_HOME_DISABLED_WIDGET_SHOW_ERROR =
  '[Error] widget_show is disabled in Bot Home sessions. Publish cards directly with bot_home_post({ text?, widget }).'

export const BOT_HOME_DISABLED_SUGGEST_TASK_ERROR =
  '[Error] session_suggest_task is disabled in Bot Home sessions. Publish a task suggestion card with bot_home_post({ widget: { template: "@native/ui/task-suggestion", data: { title, tldr, prompt, cwd? } } }).'

export interface BotHomeToolRuntime {
  home: BotHomeService
  router: BotHomeRouter
  preparePost?: PreparePublication
  listSessions: (input: {
    botId: string
    role?: 'home' | 'work'
    parentSessionId?: string
    limit?: number
  }) => BotSessionListItem[]
  readSession: (input: {
    botId: string
    sessionId: string
    roles?: string[]
    limit?: number
    includeFirst?: boolean
  }) => Promise<BotSessionReadResult | null>
}

let runtime: BotHomeToolRuntime | null = null

export function setBotHomeToolRuntime(next: BotHomeToolRuntime | null): void {
  runtime = next
}

export function isBotHomeExplicitSession(sessionId: string, environmentId?: string | null): boolean {
  const bots = getBotService()
  if (!bots?.isEnabled()) return false
  if (environmentId && environmentId !== 'local') {
    const ref = botForNodeSession(environmentId, sessionId)
    if (!ref || ref.role !== 'home') return false
    const row = getBotRow(ref.botId)
    return Boolean(row?.spec && botNodeId(row) === environmentId)
  }
  const owner = bots.sessionBot(sessionId)
  return Boolean(owner && !owner.review && owner.role === 'home')
}

function toolResult(value: unknown, isError = false): { content: Array<{ type: 'text'; text: string }>; isError?: true } {
  return {
    content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    ...(isError ? { isError: true as const } : {}),
  }
}

interface ResolvedHomeOwner {
  botId: string
  environmentId: string
  sessionId: string
}

function resolveHomeToolOwner(sessionId: string, environmentId?: string | null): ResolvedHomeOwner | { error: string } {
  const bots = getBotService()
  if (!bots?.isEnabled()) return { error: `[Error] ${BOTS_DISABLED_MESSAGE}` }
  if (environmentId && environmentId !== 'local') {
    const ref = botForNodeSession(environmentId, sessionId)
    const row = ref ? getBotRow(ref.botId) : null
    if (!ref || ref.role !== 'home' || !row?.spec || botNodeId(row) !== environmentId) {
      return { error: '[Error] This tool is only available inside an active Bot Home session.' }
    }
    return { botId: row.id, environmentId, sessionId }
  }
  const owner = bots.sessionBot(sessionId)
  if (!owner || owner.review || owner.role !== 'home') {
    return { error: '[Error] This tool is only available inside an active Bot Home session.' }
  }
  return { botId: owner.bot.id, environmentId: 'local', sessionId }
}

export async function executeBotHomeRead(
  args: { limit?: number; beforePosition?: number },
  owner: ResolvedHomeOwner,
  activeRuntime: BotHomeToolRuntime | null = runtime,
) {
  if (!activeRuntime) return toolResult('[Error] Bot Home runtime is not initialized.', true)
  try {
    const limit = Math.max(1, Math.min(50, typeof args.limit === 'number' ? Math.floor(args.limit) : 20))
    const page = activeRuntime.home.readHome(
      {
        botId: owner.botId,
        limit,
        ...(typeof args.beforePosition === 'number' ? { beforePosition: Math.floor(args.beforePosition) } : {}),
      },
      { principalId: `bot:${owner.botId}`, kind: 'host' },
    )
    const entries = page.entries.map((entry) => ({
      entryId: entry.entryId,
      position: entry.position,
      authorKind: entry.authorKind,
      text: entry.text,
      ...(entry.replyToEntryId ? { replyToEntryId: entry.replyToEntryId } : {}),
      ...(entry.quoteText ? { quoteText: entry.quoteText } : {}),
      ...(entry.assignedSessionId ? { assignedSessionId: entry.assignedSessionId } : {}),
      ...(entry.sourceRef?.sessionId ? { sourceSessionId: entry.sourceRef.sessionId } : {}),
      ...(entry.attachments?.length ? { attachments: sanitizeAttachmentMetadataForDecision(entry.attachments) } : {}),
      ...(entry.widgets?.length ? { widgets: entry.widgets.map((w) => ({ id: w.id, template: w.template, title: w.title })) } : {}),
      ...(entry.artifacts?.length ? { artifacts: entry.artifacts.map((a) => ({ artifactId: a.artifactId, kind: a.kind, label: a.label, mimeType: a.mimeType })) } : {}),
      ...(entry.appView ? { appView: { viewId: entry.appView.viewId, appId: entry.appView.appId, title: entry.appView.title } } : {}),
      createdAt: entry.createdAt,
    }))
    return toolResult({
      entries,
      hasMore: page.hasMore,
      ...(page.nextBeforePosition !== null && page.nextBeforePosition !== undefined
        ? { nextBeforePosition: page.nextBeforePosition }
        : {}),
    })
  } catch (err) {
    return toolResult(`[Error] ${err instanceof Error ? err.message : String(err)}`, true)
  }
}

export async function executeBotHomePost(
  args: {
    text?: string
    widget?: unknown
    appView?: BotHomeAppViewRef
    artifacts?: BotHomeArtifactRef[]
    replyTo?: string
    requestId?: string
    postKey?: string
    readyToSettle?: boolean
  },
  owner: ResolvedHomeOwner,
  activeRuntime: BotHomeToolRuntime | null = runtime,
) {
  if (!activeRuntime) return toolResult('[Error] Bot Home runtime is not initialized.', true)
  const denied = await denyMainThreadOnlyIfSubagent(owner.sessionId, 'bot_home_post')
  if (denied) return toolResult(denied, true)
  if (args.widget && args.appView) {
    return toolResult('[Error] A post may include either widget or appView, not both. Use separate posts for multiple cards.', true)
  }
  const postKey = typeof args.postKey === 'string' && args.postKey.trim() ? args.postKey.trim() : undefined
  const replyToEntryId = typeof args.replyTo === 'string' && args.replyTo.trim() ? args.replyTo.trim() : undefined
  const text = typeof args.text === 'string' ? args.text : ''
  const activeTurn = getActiveHomeSessionTurn(owner.sessionId, owner.environmentId)
  if (activeTurn?.privateResult) {
    return toolResult('[Error] This task returns its result to the calling Behavior. Reply with final assistant text.', true)
  }
  const requestId = typeof args.requestId === 'string' && args.requestId.trim()
    ? args.requestId.trim()
    : (activeTurn && activeTurn.botId === owner.botId ? activeTurn.requestId : null)
  if (activeTurn?.privateResult === false && requestId !== activeTurn.requestId) {
    return toolResult('[Error] Only the current dispatch task can receive this post.', true)
  }
  try {
    const committed = await publishBotHomePost(activeRuntime.home, {
      ...owner, requestId, replyToEntryId, text, postKey, readyToSettle: args.readyToSettle === true,
      widget: args.widget, appView: args.appView, artifacts: args.artifacts,
    }, activeRuntime.preparePost, {
      expectedSessionId: owner.sessionId,
      expectedEnvironmentId: owner.environmentId,
      sourceRef: {
        environmentId: owner.environmentId,
        sessionId: owner.sessionId,
        messageId: postKey || `post_${randomUUID()}`,
        role: 'home',
      },
    })
    const committedWidget = committed.entry.widgets?.[0]
    const suggestionId = committedWidget?.template === '@native/ui/task-suggestion'
      ? (committedWidget.suggestionId
        ?? (typeof (committedWidget.data as Record<string, unknown> | undefined)?.suggestionId === 'string'
          ? String((committedWidget.data as Record<string, unknown>).suggestionId)
          : undefined))
      : undefined
    return toolResult({
      entryId: committed.entry.entryId,
      position: committed.entry.position,
      deduplicated: committed.deduplicated,
      ...(suggestionId ? { suggestionId } : {}),
    })
  } catch (err) {
    return toolResult(`[Error] ${err instanceof Error ? err.message : String(err)}`, true)
  }
}

export async function executeBotSessionList(
  args: { role?: 'home' | 'work'; parentSessionId?: string; limit?: number },
  owner: ResolvedHomeOwner,
  activeRuntime: BotHomeToolRuntime | null = runtime,
) {
  if (!activeRuntime) return toolResult('[Error] Bot Home runtime is not initialized.', true)
  try {
    const sessions = activeRuntime.listSessions({
      botId: owner.botId,
      role: args.role ?? 'home',
      ...(args.parentSessionId ? { parentSessionId: args.parentSessionId } : {}),
      ...(args.limit !== undefined ? { limit: args.limit } : {}),
    })
    return toolResult({
      sessions: sessions.map((s) => ({
        ...s,
        isCurrent: s.sessionId === owner.sessionId,
      })),
    })
  } catch (err) {
    return toolResult(`[Error] ${err instanceof Error ? err.message : String(err)}`, true)
  }
}

export async function executeBotSessionRead(
  args: { sessionId: string; roles?: string[]; limit?: number; includeFirst?: boolean },
  owner: ResolvedHomeOwner,
  activeRuntime: BotHomeToolRuntime | null = runtime,
) {
  if (!activeRuntime) return toolResult('[Error] Bot Home runtime is not initialized.', true)
  const targetId = typeof args.sessionId === 'string' ? args.sessionId.trim() : ''
  if (!targetId) return toolResult('[Error] sessionId is required. Call bot_session_list first.', true)
  try {
    const read = await activeRuntime.readSession({
      botId: owner.botId,
      sessionId: targetId,
      ...(Array.isArray(args.roles) ? { roles: args.roles } : {}),
      ...(args.limit !== undefined ? { limit: args.limit } : {}),
      ...(args.includeFirst !== undefined ? { includeFirst: args.includeFirst } : {}),
    })
    if (!read) {
      return toolResult(`[Error] Session "${targetId}" is unavailable or does not belong to this Bot. Call bot_session_list to list eligible sessions.`, true)
    }
    return toolResult(read)
  } catch (err) {
    return toolResult(`[Error] ${err instanceof Error ? err.message : String(err)}`, true)
  }
}

export async function executeBotSessionHandoff(
  args: { requestId?: string; target: BotSessionSendTarget; reason: string; contextIds?: string[] },
  owner: ResolvedHomeOwner,
  activeRuntime: BotHomeToolRuntime | null = runtime,
) {
  if (!activeRuntime) return toolResult('[Error] Bot Home runtime is not initialized.', true)
  const denied = await denyMainThreadOnlyIfSubagent(owner.sessionId, 'bot_session_handoff')
  if (denied) return toolResult(denied, true)
  const activeTurn = getActiveHomeSessionTurn(owner.sessionId, owner.environmentId)
  const requestId = typeof args.requestId === 'string' && args.requestId.trim()
    ? args.requestId.trim()
    : (activeTurn && activeTurn.botId === owner.botId ? activeTurn.requestId : '')
  if (!requestId) {
    return toolResult('[Error] No active Home request to hand off. Pass requestId explicitly or run during an active Home turn.', true)
  }
  const reason = typeof args.reason === 'string' ? args.reason.trim() : ''
  if (!reason) return toolResult('[Error] reason is required for bot_session_handoff.', true)
  try {
    const res = await activeRuntime.router.handoffRequest({
      botId: owner.botId,
      requestId,
      fromSessionId: owner.sessionId,
      target: args.target,
      reason,
      ...(Array.isArray(args.contextIds) && args.contextIds.length > 0 ? { contextIds: args.contextIds } : {}),
    })
    return toolResult({
      transferred: true,
      requestId,
      sessionId: res.sessionRef.sessionId,
      environmentId: res.sessionRef.environmentId,
      ...(res.forkFallbackUsed ? { forkFallbackUsed: true } : {}),
    })
  } catch (err) {
    return toolResult(`[Error] ${err instanceof Error ? err.message : String(err)}`, true)
  }
}

export async function botHomeReadHandler(args: Record<string, unknown>, deps: BuiltInSuperoneToolDeps) {
  const owner = resolveHomeToolOwner(deps.sessionId)
  if ('error' in owner) return toolResult(owner.error, true)
  return executeBotHomeRead(args as { limit?: number; beforePosition?: number }, owner)
}

export async function botHomePostHandler(args: Record<string, unknown>, deps: BuiltInSuperoneToolDeps) {
  const owner = resolveHomeToolOwner(deps.sessionId)
  if ('error' in owner) return toolResult(owner.error, true)
  return executeBotHomePost(args as Parameters<typeof executeBotHomePost>[0], owner)
}

export async function botSessionListHandler(args: Record<string, unknown>, deps: BuiltInSuperoneToolDeps) {
  const owner = resolveHomeToolOwner(deps.sessionId)
  if ('error' in owner) return toolResult(owner.error, true)
  return executeBotSessionList(args as { role?: 'home' | 'work'; parentSessionId?: string; limit?: number }, owner)
}

export async function botSessionReadHandler(args: Record<string, unknown>, deps: BuiltInSuperoneToolDeps) {
  const owner = resolveHomeToolOwner(deps.sessionId)
  if ('error' in owner) return toolResult(owner.error, true)
  return executeBotSessionRead(args as { sessionId: string; roles?: string[]; limit?: number; includeFirst?: boolean }, owner)
}

export async function botSessionHandoffHandler(args: Record<string, unknown>, deps: BuiltInSuperoneToolDeps) {
  const owner = resolveHomeToolOwner(deps.sessionId)
  if ('error' in owner) return toolResult(owner.error, true)
  return executeBotSessionHandoff(args as Parameters<typeof executeBotSessionHandoff>[0], owner)
}

export async function botHomeToolFromNode(
  toolName: 'bot_home_read' | 'bot_home_post' | 'bot_session_list' | 'bot_session_read' | 'bot_session_handoff',
  args: Record<string, unknown>,
  input: { environmentId: string | null; sessionId: string },
) {
  const owner = resolveHomeToolOwner(input.sessionId, input.environmentId)
  if ('error' in owner) return toolResult(owner.error, true)
  switch (toolName) {
    case 'bot_home_read':
      return executeBotHomeRead(args as { limit?: number; beforePosition?: number }, owner)
    case 'bot_home_post':
      return executeBotHomePost(args as Parameters<typeof executeBotHomePost>[0], owner)
    case 'bot_session_list':
      return executeBotSessionList(args as { role?: 'home' | 'work'; parentSessionId?: string; limit?: number }, owner)
    case 'bot_session_read':
      return executeBotSessionRead(args as { sessionId: string; roles?: string[]; limit?: number; includeFirst?: boolean }, owner)
    case 'bot_session_handoff':
      return executeBotSessionHandoff(args as Parameters<typeof executeBotSessionHandoff>[0], owner)
  }
}
