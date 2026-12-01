import type { TFunction } from 'i18next'

/** What pausing or resuming did, in one line: a pause says how many running work sessions it stopped. */
export function botPauseMessage(t: TFunction, name: string, paused: boolean, result: { stoppedWorkSessions: number }): string {
  if (!paused) return t('bots.slash.resumed', { name })
  return result.stoppedWorkSessions > 0 ? t('bots.slash.pausedStopped', { name, count: result.stoppedWorkSessions }) : t('bots.slash.paused', { name })
}
