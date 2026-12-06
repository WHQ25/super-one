/**
 * Active sidebar rows. Hidden system rows and settled sessions stay out of a
 * project list; a node's `session.list` returns them, so every client filters.
 */
export function isListedSession(session: { isHidden?: boolean; isSettled?: boolean }): boolean {
  return session.isHidden !== true && session.isSettled !== true
}
