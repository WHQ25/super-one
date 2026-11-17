import type { ClaimHostActionResult } from '@superone/shared/environment'
import { normalizeSessionTagList, planSessionTagUpdate, sessionTagUpdateBody, type SessionTagOp } from '@superone/shared/session-tags'
import { denyMainThreadOnlyIfSubagent } from '../mcp/main-thread-session-guard'
import type { HostActionExecutor } from './remote-host-action-consumer'

type ExecutorResult = Awaited<ReturnType<HostActionExecutor>>

const USER_LOCKED_TEXT = 'Error: user_locked. The user has manually set this session title. Do not call session_rename again for this session.'
const CLEANUP_CLAIM_RENEW_MS = 30_000

function textReply(text: string, isError = false) {
  return {
    content: [{ type: 'text' as const, text }],
    ...(isError ? { isError: true as const } : {}),
  }
}

export async function executeRemoteSessionScopedTool(
  claimed: ClaimHostActionResult,
  args: Record<string, unknown>,
  connectionId: string,
  signal: AbortSignal,
): Promise<ExecutorResult> {
  switch (claimed.toolName) {
    case 'session_rename':
      return renameRemoteSession(claimed, args, connectionId, signal)
    case 'session_tag':
      return tagRemoteSession(claimed, args, connectionId, signal)
    case 'session_cleanup':
      return cleanupRemoteSession(claimed, args, connectionId, signal)
    default:
      return {
        outcome: 'failed',
        error: {
          code: 'executor_error',
          message: `unsupported session-scoped host action: ${claimed.toolName}`,
        },
      }
  }
}

async function renameRemoteSession(
  claimed: ClaimHostActionResult,
  args: Record<string, unknown>,
  connectionId: string,
  signal: AbortSignal,
): Promise<ExecutorResult> {
  const rawTitle = typeof args.title === 'string' ? args.title : ''
  const trimmed = rawTitle.trim().replace(/^["']+|["']+$/g, '').trim()
  if (!trimmed) {
    const result = textReply('Error: empty title.', true)
    return { outcome: 'failed', error: result, result }
  }

  const { getEnvironmentHost } = await import('./environment-host')
  const host = getEnvironmentHost()
  let tagNote = ''
  if (args.tags !== undefined) {
    const parsed = normalizeSessionTagList(args.tags)
    if ('error' in parsed) {
      const result = textReply(`Error: ${parsed.error}`, true)
      return { outcome: 'failed', error: result, result }
    }
    try {
      await host.setSessionTags(connectionId, claimed.sessionId, { set: parsed.tags })
    } catch (err) {
      if (isSessionNotFoundError(err)) {
        const result = textReply(`Error: Session not found: ${claimed.sessionId}`, true)
        return { outcome: 'failed', error: result, result }
      }
      throw err
    }
    tagNote = ` Tags: ${JSON.stringify(parsed.tags)}.`
  }

  try {
    await host.renameSession(connectionId, claimed.sessionId, trimmed, 'agent')
  } catch (err) {
    if (isUserLockedError(err)) {
      const locked = textReply(
        tagNote ? `${USER_LOCKED_TEXT} Tags applied.${tagNote}` : USER_LOCKED_TEXT,
        true,
      )
      return { outcome: 'failed', error: locked, result: locked }
    }
    if (isSessionNotFoundError(err)) {
      const result = textReply(`Error: Session not found: ${claimed.sessionId}`, true)
      return { outcome: 'failed', error: result, result }
    }
    throw err
  }

  if (signal.aborted) {
    return {
      outcome: 'failed',
      error: { code: 'aborted', message: 'host action aborted during execution' },
    }
  }

  const result = textReply(`Session renamed to "${trimmed}".${tagNote}`)
  return { outcome: 'succeeded', result }
}

function sessionTagRpcOp(op: SessionTagOp): { add?: string[]; remove?: string[]; set?: string[] } {
  if (op.kind === 'add') return { add: op.tags }
  if (op.kind === 'remove') return { remove: op.tags }
  return { set: op.tags }
}

function tagsFromNodeRecord(record: unknown): string[] | null {
  if (!record || typeof record !== 'object' || !Array.isArray((record as { tags?: unknown }).tags)) return null
  return (record as { tags: unknown[] }).tags.filter((tag): tag is string => typeof tag === 'string')
}

async function tagRemoteSession(
  claimed: ClaimHostActionResult,
  args: Record<string, unknown>,
  connectionId: string,
  signal: AbortSignal,
): Promise<ExecutorResult> {
  const denied = await denyMainThreadOnlyIfSubagent(claimed.sessionId, 'session_tag')
  if (denied) {
    const result = textReply(denied, true)
    return { outcome: 'failed', error: result, result }
  }

  const plan = planSessionTagUpdate(args, claimed.sessionId)
  if ('error' in plan) {
    const result = textReply(JSON.stringify({ status: 'error', message: plan.error }), true)
    return { outcome: 'failed', error: result, result }
  }

  const { getEnvironmentHost } = await import('./environment-host')
  const host = getEnvironmentHost()
  const sessions: Array<{ sessionId: string; tags: string[] }> = []
  const missing: string[] = []
  const failed: Array<{ sessionId: string; message: string }> = []
  const opArgs = sessionTagRpcOp(plan.op)

  for (const sessionId of plan.targets) {
    try {
      const record = await host.setSessionTags(connectionId, sessionId, opArgs)
      const tags = tagsFromNodeRecord(record)
      if (!tags) {
        failed.push({ sessionId, message: 'session not found' })
        continue
      }
      sessions.push({ sessionId, tags })
    } catch (err) {
      if (isSessionNotFoundError(err)) {
        missing.push(sessionId)
        continue
      }
      if ((err as { code?: string } | null)?.code === 'failed_precondition') {
        failed.push({ sessionId, message: err instanceof Error ? err.message : String(err) })
        continue
      }
      throw err
    }
  }

  if (signal.aborted) {
    return {
      outcome: 'failed',
      error: { code: 'aborted', message: 'host action aborted during execution' },
    }
  }

  const body = sessionTagUpdateBody(plan.targets, sessions, missing, failed)
  const result = textReply(JSON.stringify(body), body.status === 'error')
  return body.status === 'error'
    ? { outcome: 'failed', error: result, result }
    : { outcome: 'succeeded', result }
}

async function cleanupRemoteSession(
  claimed: ClaimHostActionResult,
  args: Record<string, unknown>,
  connectionId: string,
  signal: AbortSignal,
): Promise<ExecutorResult> {
  const { getEnvironmentHost } = await import('./environment-host')
  const host = getEnvironmentHost()
  const renew = setInterval(() => {
    void host.renewHostActionClaim(connectionId, {
      actionId: claimed.actionId,
      claimToken: claimed.claimToken,
      ttlMs: 60_000,
    }).catch(() => undefined)
  }, CLEANUP_CLAIM_RENEW_MS)
  try {
    const body = await host.cleanupSession(connectionId, {
      action: args.action,
      sessionIds: args.sessionIds,
      sourceSessionId: claimed.sessionId,
      includePinned: args.includePinned === true,
      ...(args.maxDelete !== undefined ? { maxDelete: args.maxDelete } : {}),
    })
    if (signal.aborted) {
      return { outcome: 'failed', error: { code: 'aborted', message: 'host action aborted during execution' } }
    }
    const record = body && typeof body === 'object' ? body as { status?: unknown } : null
    const status = typeof record?.status === 'string' ? record.status : 'error'
    const result = textReply(
      JSON.stringify(record ?? { status: 'error', message: 'Empty cleanup result' }),
      status === 'error',
    )
    return status === 'error'
      ? { outcome: 'failed', error: result, result }
      : { outcome: 'succeeded', result }
  } catch (err) {
    const result = textReply(err instanceof Error ? err.message : String(err), true)
    return { outcome: 'failed', error: result, result }
  } finally {
    clearInterval(renew)
  }
}

function isSessionNotFoundError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code
  if (code === 'not_found') return true
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return /session not found/i.test(msg)
}

function isUserLockedError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code
  if (code === 'user_locked') return true
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return msg.includes('user_locked')
}
