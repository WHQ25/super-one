/** Infrastructure restarts are distinct from an explicit user interruption. */
export function isNodeRestartInterruption(reason: unknown): boolean {
  return reason === 'node_restart' || reason === 'node_restart_non_reattachable'
}

/**
 * A work session of a bot was stopped on its node because the user paused the
 * bot (docs/features/bots.md §Pausing a bot). The bot may message it again
 * once it is resumed, unlike a session a person stopped.
 */
export const BOT_PAUSE_INTERRUPTION = 'bot_paused'

/**
 * A node stopped a session's turn to deliver urgent collaboration mail its
 * agent could not take mid-turn. The mail is delivered as the next turn.
 */
export const URGENT_MAIL_INTERRUPTION = 'urgent_mail'
