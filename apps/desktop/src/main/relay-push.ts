import type { PhonePushMessage } from '@superone/shared/notification-channels'
import { computeHmacToken } from './remote/remote-control-crypto'

export type RelayPushTicket = { status: 'ok' } | { status: 'error'; error?: string; message?: string }

/**
 * Ask the relay to push to this desktop's phones (`/push/send`), signed with
 * the host room's channel key like file requests. One ticket per message.
 */
export async function sendRelayPushes(
  context: { roomKeyHex: string; relayHttpUrl: string },
  messages: readonly PhonePushMessage[],
  fetchFn: typeof fetch = fetch,
): Promise<RelayPushTicket[]> {
  const ts = Date.now().toString()
  const sig = await computeHmacToken(context.roomKeyHex, 'desktop', ts)
  const res = await fetchFn(`${context.relayHttpUrl}/push/send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channelKey: context.roomKeyHex, role: 'desktop', ts, sig, messages }),
  })
  if (!res.ok) throw new Error(`relay push failed: ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`)
  const json = (await res.json()) as { tickets?: RelayPushTicket[] }
  return Array.isArray(json.tickets) ? json.tickets : []
}
