import type { SendMessageRequest } from '@superone/shared/agent-types'
import { parseTagsJson } from '@superone/shared/session-tags'
import { isEnvironment, type EnvironmentListItem } from '@superone/shared/environment/client-view'
import type { SessionRef } from '@superone/shared/environment/refs'
import { sessionMessageBlocksToChatMessages } from '@superone/shared/node-message-catalog'
import {
  MENTION_CONTEXT_GH_TIMEOUT_MS,
  compactMentionedSession,
  enrichMentionContext,
  extractSessionMentionTargets,
  hasMentionContextTargets,
  type MentionContextDeps,
  type MentionedSessionData,
  type SessionMentionTarget,
} from '@superone/runtime/session/mention-context'
import { ghRun } from '../git/git-run'

export async function readDesktopMentionedSession(sessionId: string): Promise<MentionedSessionData | null> {
  try {
    const [{ getDb }, { loadSessionState }] = await Promise.all([
      import('../db/database'),
      import('../db/db-sessions'),
    ])
    const state = loadSessionState(sessionId)
    if (!state) return null
    const row = getDb().prepare(`
      SELECT created_at, last_user_message_at, tags_json
      FROM sessions
      WHERE id = ?
    `).get(sessionId) as {
      created_at?: string | null
      last_user_message_at?: string | null
      tags_json?: string | null
    } | undefined
    return {
      sessionId,
      title: state.title,
      harness: state.provider,
      model: state.selectedModel,
      branch: state.gitBranch,
      createdAt: row?.created_at ?? null,
      lastActiveAt: row?.last_user_message_at ?? row?.created_at ?? null,
      messageCount: state.messages.length,
      tags: parseTagsJson(row?.tags_json),
      messages: state.messages,
    }
  } catch {
    return null
  }
}

/** A page of recent messages; `compactMentionedSession` keeps what the excerpt reads. */
const REMOTE_MENTION_MESSAGE_LIMIT = 50

interface RemoteSessionHeader {
  title?: string | null
  harnessId?: string | null
  model?: string | null
  createdAt?: number | null
  updatedAt?: number | null
}

type MentionHost = Pick<import('../environment/environment-host').EnvironmentHost, 'listEnvironments' | 'getGateway'>

async function readRemoteMentionedSession(host: MentionHost, item: EnvironmentListItem, ref: SessionRef): Promise<MentionedSessionData | null> {
  const sessions = host.getGateway(item.environmentId)?.sessions
  if (!sessions?.listMessages) return null
  const [header, page] = await Promise.all([
    sessions.get(ref, { includeTranscript: false }) as Promise<RemoteSessionHeader | null>,
    sessions.listMessages({ session: ref, sessionId: ref.sessionId, limit: REMOTE_MENTION_MESSAGE_LIMIT }),
  ])
  if (!header) return null
  const last = page.messages.at(-1)
  return {
    sessionId: ref.sessionId,
    title: header.title,
    harness: header.harnessId,
    model: header.model,
    createdAt: header.createdAt,
    lastActiveAt: header.updatedAt ?? header.createdAt,
    messageCount: last ? last.sortOrder + 1 : 0,
    messages: sessionMessageBlocksToChatMessages(page.messages, header.harnessId ?? undefined),
  }
}

/**
 * Reads the mentioned sessions that live on another machine than the
 * receiving session, which cannot reach them itself. Only the desktop knows
 * every machine, so it reads them before the turn is sent; the receiving host
 * formats them with its own mention context (`prefetchedSessions`). A machine
 * that is offline, slow or not allowed is skipped: the tag still names it.
 */
export async function prefetchSessionMentions(
  text: string,
  receiver: { sessionId: string; connectionId: string },
  host?: MentionHost,
): Promise<MentionedSessionData[]> {
  if (!hasMentionContextTargets(text)) return []
  const targets = extractSessionMentionTargets(text).filter((target) => target.environmentId)
  if (targets.length === 0) return []
  return readForeignMentions(targets, receiver, host).catch(() => [])
}

async function readForeignMentions(
  targets: readonly SessionMentionTarget[],
  receiver: { sessionId: string; connectionId: string },
  given: MentionHost | undefined,
): Promise<MentionedSessionData[]> {
  const host = given ?? (await import('../environment/environment-host')).getEnvironmentHost()
  const { otherMachinesRefusal } = await import('../mcp/environment-archive-tools')
  const items = await host.listEnvironments()
  const receiverItem = items.find((item) => item.connectionId === receiver.connectionId)
  if (await otherMachinesRefusal(receiver.sessionId, receiver.connectionId)) return []
  const seen = new Set<string>()
  const reads = targets.flatMap((target) => {
    const environmentId = target.environmentId!
    const key = `${environmentId}:${target.sessionId}:${target.upToMessageId ?? ''}`
    const item = items.find((entry) => isEnvironment(entry, environmentId))
    if (seen.has(key) || !item || item === receiverItem) return []
    seen.add(key)
    const ref = { environmentId: item.environmentId, sessionId: target.sessionId }
    const read = item.kind === 'local' ? readDesktopMentionedSession(target.sessionId) : readRemoteMentionedSession(host, item, ref)
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), MENTION_CONTEXT_GH_TIMEOUT_MS) })
    return [Promise.race([read.catch(() => null), timeout])
      .finally(() => clearTimeout(timer))
      .then((data) => data ? compactMentionedSession({ ...data, environmentId }, target.upToMessageId) : null)]
  })
  return (await Promise.all(reads)).filter((data): data is MentionedSessionData => data !== null)
}

export async function withDesktopMentionContext(
  request: SendMessageRequest,
  opts: {
    cwd: string
    sessionId: string
    gh?: MentionContextDeps['gh']
    readSession?: MentionContextDeps['readSession']
  },
): Promise<SendMessageRequest> {
  const targetText = request.codex?.prompt ?? request.content
  if (!hasMentionContextTargets(targetText)) return request
  const enriched = await enrichMentionContext(targetText, {
    gh: opts.gh ?? ((args) => ghRun(opts.cwd, args, MENTION_CONTEXT_GH_TIMEOUT_MS)),
    readSession: opts.readSession ?? readDesktopMentionedSession,
    prefetchedSessions: await prefetchSessionMentions(targetText, { sessionId: opts.sessionId, connectionId: 'local' }),
    skipSessionId: opts.sessionId,
  })
  if (enriched === targetText) return request
  if (request.codex?.prompt !== undefined) {
    return {
      ...request,
      codex: { ...request.codex, prompt: enriched },
    }
  }
  return {
    ...request,
    content: enriched,
  }
}
