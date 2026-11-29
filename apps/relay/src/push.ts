import { isExpoPushToken, PHONE_PUSH_BATCH_MAX } from '@superone/shared/notification-channels'

/**
 * `/push/send`: a desktop asks for pushes to its own phones. The phone gave its
 * Expo push token to the desktop over their encrypted channel; the desktop
 * sends the token here, the relay adds the project's Expo access token (a
 * worker secret, so no push credential ships in SuperOne) and forwards to
 * Expo, which delivers through APNs or FCM. Nothing is stored: the relay still
 * keeps nothing (docs/architecture/relay-crypto.md).
 */

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send'
const TITLE_MAX = 120
const BODY_MAX = 240

export interface PushEnv {
  /** Expo "enhanced push security" access token; optional while the project does not require it. */
  EXPO_ACCESS_TOKEN?: string
}

interface PushMessageInput {
  to?: unknown
  title?: unknown
  body?: unknown
  data?: unknown
}

export type PushTicket = { status: 'ok' } | { status: 'error'; error?: string; message?: string }

function text(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim() && value.length <= max ? value : null
}

function data(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string' || item.length > 200 || Object.keys(out).length >= 4) return null
    out[key] = item
  }
  return typeof out.sessionId === 'string' ? out : null
}

/** Validates the batch and forwards it to Expo; the response lists one ticket per message, in order. */
export async function sendPushes(messages: unknown, env: PushEnv, fetchFn: typeof fetch = fetch): Promise<Response> {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > PHONE_PUSH_BATCH_MAX) {
    return new Response(`messages must hold 1 to ${PHONE_PUSH_BATCH_MAX} pushes`, { status: 400 })
  }
  const outgoing = []
  for (const raw of messages as PushMessageInput[]) {
    const title = text(raw?.title, TITLE_MAX)
    const body = text(raw?.body, BODY_MAX)
    const payload = data(raw?.data)
    if (!isExpoPushToken(raw?.to) || !title || !body || !payload) return new Response('invalid push message', { status: 400 })
    outgoing.push({ to: raw.to, title, body, data: payload, sound: 'default', priority: 'high' })
  }
  const res = await fetchFn(EXPO_PUSH_URL, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      ...(env.EXPO_ACCESS_TOKEN ? { authorization: `Bearer ${env.EXPO_ACCESS_TOKEN}` } : {}),
    },
    body: JSON.stringify(outgoing),
  })
  if (!res.ok) return new Response(`push service answered ${res.status}`, { status: 502 })
  const json = (await res.json().catch(() => null)) as { data?: Array<{ status?: string; message?: string; details?: { error?: string } }> } | null
  const tickets: PushTicket[] = outgoing.map((_, index) => {
    const ticket = json?.data?.[index]
    if (ticket?.status === 'ok') return { status: 'ok' }
    return { status: 'error', ...(ticket?.details?.error ? { error: ticket.details.error } : {}), ...(ticket?.message ? { message: ticket.message.slice(0, 200) } : {}) }
  })
  return Response.json({ tickets })
}
