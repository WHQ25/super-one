/**
 * Whose "always allow" list a session's Computer Use reads and writes.
 *
 * The user's own sessions use the app settings (the always-allowed apps and
 * the allow-all switch). A session that belongs to someone else, such as a
 * bot, has an owner with a list of its own: the user's list and the allow-all
 * switch do not reach it, and what it is always allowed does not reach the
 * user or another owner.
 *
 * Injected so this module and its tests load without whoever the owners are.
 * With nothing set every session is the user's.
 */

import type { ComputerUseAlwaysAllowApp } from '@superone/shared/agent-types'

export interface ComputerUseGrantOwner {
  id: string
  /** Named in the request, so an "always" answer is read as this owner's. */
  name: string
  apps(): ComputerUseAlwaysAllowApp[]
  /** The user answered "always allow" to this owner's request. */
  allow(app: ComputerUseAlwaysAllowApp): void
  /** Why this owner never operates `bundleId` whatever the user answers, or null. */
  never?(bundleId: string): string | null
}

export interface ComputerUseGrantScopes {
  /** The owner of a session on this machine, or null for the user's. Local facts only. */
  owner(sessionId: string): ComputerUseGrantOwner | null
  /** Why the calling session may not operate this computer at all, or null. A throw refuses the call. */
  refusal(sessionId: string): Promise<string | null>
}

let scopes: ComputerUseGrantScopes | null = null

export function setComputerUseGrantScopes(next: ComputerUseGrantScopes | null): void {
  scopes = next
}

/** Throws when the owner cannot be told: the caller refuses rather than read the user's list. */
export function computerUseGrantOwner(sessionId: string): ComputerUseGrantOwner | null {
  return scopes?.owner(sessionId) ?? null
}

export async function computerUseRefusal(sessionId: string): Promise<string | null> {
  if (!scopes) return null
  try {
    return await scopes.refusal(sessionId)
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}
