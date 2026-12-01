/**
 * What the host does around a pause (docs/features/bots.md §Pausing a bot):
 * the work sessions a pause interrupted are reported to whoever started them,
 * and a resume lets those sessions and the bot's own take turns again.
 */

import type { CollaborationWakeQueue } from '@superone/runtime/collaboration'
import { collaborationStore } from '../session/collaboration-mailbox'
import { wakeParentOfStoppedChild } from '../session/collaboration-host'
import type { SessionManager } from '../session/types'
import type { BotServiceDeps } from './bot-service'
import type { BotWorkRequests } from './bot-work-requests'

/** How a stop made by a pause reads in the wake the parent gets (`childStoppedWakeText`). */
export const PAUSE_STOP_STATUS = 'interrupted because the user paused you; you are resumed now'

export function botPauseHooks(deps: {
  host: SessionManager
  wakes: () => CollaborationWakeQueue
  requests: () => BotWorkRequests | null
  now?: () => number
}): Pick<BotServiceDeps, 'onWorkSessionsStopped' | 'onResumed'> {
  return {
    onWorkSessionsStopped: (_bot, sessionIds) => {
      const at = (deps.now ?? Date.now)()
      for (const sessionId of sessionIds) {
        const parentSessionId = collaborationStore().spawnGrantForChild(sessionId)?.parent_session_id
        // Held with the rest of the paused bot's mail, so it reads this once it runs again.
        if (parentSessionId) wakeParentOfStoppedChild(deps.host, parentSessionId, sessionId, PAUSE_STOP_STATUS, `pause:${at}`)
      }
    },
    onResumed: (_botId, workSessionIds) => {
      const wakes = deps.wakes()
      for (const sessionId of workSessionIds) {
        // The pause stopped them, which also stopped their mail: the bot may message them again.
        wakes.resume(sessionId)
        // What they wait for goes back to the bot.
        deps.requests()?.rescan(sessionId)
      }
      // And what was held for the bot's own sessions is delivered.
      wakes.start()
    },
  }
}
