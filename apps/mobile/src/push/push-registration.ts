/**
 * Phone push for a bot that needs the user (docs/features/bots.md §Reaching
 * the user). The phone hands its Expo push token to each paired desktop over
 * their encrypted channel (`client.registerPush`); the desktop asks the relay
 * to push, the relay forwards to Expo. No push credential lives in the app.
 *
 * Platform access sits behind `PushPort` (`expo-push-port.ts`) so this logic
 * runs under Vitest without native modules.
 */

export type PushPermission = 'granted' | 'denied' | 'undetermined'

export interface PushPort {
  permission(): Promise<PushPermission>
  /** Shows the system prompt where the platform still allows it. */
  requestPermission(): Promise<PushPermission>
  /** The Expo push token; null when the platform gives none (a simulator, no project id). */
  token(): Promise<string | null>
}

export type PushRegistration = 'registered' | 'denied' | 'unavailable' | 'unserved'

/** What a tapped push carries, as the desktop sent it. */
export interface PushOpen {
  sessionId: string
  /** The saved pairing the phone registered under, echoed back. */
  route?: string
}

/**
 * Register this phone with the connected desktop. A denied permission
 * unregisters it, so a desktop never pushes to a phone that turned pushes off.
 * A host that does not serve the method (a CLI node, an older desktop) is
 * `unserved`; nothing else is retried.
 */
export async function registerForPushes(
  client: { rpc(method: string, params?: unknown): Promise<unknown> },
  port: PushPort,
  route: string | null,
): Promise<PushRegistration> {
  let permission = await port.permission()
  if (permission === 'undetermined') permission = await port.requestPermission()
  const token = permission === 'granted' ? await port.token().catch(() => null) : null
  try {
    await client.rpc('client.registerPush', token ? { token, ...(route ? { route } : {}) } : { token: null })
  } catch {
    return 'unserved'
  }
  if (permission !== 'granted') return 'denied'
  return token ? 'registered' : 'unavailable'
}

/** The open request in a tapped push's data, or null when it names no session. */
export function pushOpenOf(data: unknown): PushOpen | null {
  if (!data || typeof data !== 'object') return null
  const { sessionId, route } = data as Record<string, unknown>
  if (typeof sessionId !== 'string' || !sessionId) return null
  return { sessionId, ...(typeof route === 'string' && route ? { route } : {}) }
}
