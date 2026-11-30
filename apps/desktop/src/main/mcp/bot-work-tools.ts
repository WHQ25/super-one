/**
 * `work_session_answer` (docs/features/bots.md §Repositories and work
 * sessions): a bot decides what a work session it started is waiting for.
 * Without a request it lists what its work sessions wait for.
 */

import { BOTS_DISABLED_MESSAGE, getBotService } from '../bots/bot-service'
import { getBotWorkRequests, type WorkAnswerInput } from '../bots/bot-work-requests'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

export type WorkSessionAnswerArgs = Partial<WorkAnswerInput>

function result(value: { status: string } & Record<string, unknown>) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], ...(value.status === 'error' ? { isError: true as const } : {}) }
}

export async function workSessionAnswerHandler(args: WorkSessionAnswerArgs, deps: Pick<BuiltInSuperoneToolDeps, 'sessionId'>) {
  const bots = getBotService()
  if (!bots?.isEnabled()) return result({ status: 'error', message: BOTS_DISABLED_MESSAGE })
  const owner = bots.sessionBot(deps.sessionId)
  if (!owner || owner.review || owner.role === 'work') return result({ status: 'error', message: 'work_session_answer is for a bot\'s own sessions.' })
  const requests = getBotWorkRequests()
  if (!requests) return result({ status: 'error', message: 'Work sessions are not ready yet.' })
  const sessionId = args.sessionId?.trim()
  const requestId = args.requestId?.trim()
  if (!sessionId && !requestId) return result({ status: 'ok', pending: requests.pending(deps.sessionId) })
  if (!sessionId || !requestId) return result({ status: 'error', message: 'Pass sessionId and requestId together, or neither to list what your work sessions wait for.' })
  return result(requests.answer(deps.sessionId, { ...args, sessionId, requestId }))
}
