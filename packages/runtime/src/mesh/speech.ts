/**
 * `speech.transcribe` for a member. Audio comes in on the request and text
 * goes back. `speech.generate`, `media.image`, `media.video`, and `model.chat`
 * are not served.
 */

export const UNSERVED_AI_METHODS = ['speech.generate', 'media.image', 'media.video', 'model.chat'] as const

export function audioBytesFromPayload(payload: unknown): Uint8Array | null {
  const body = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
  const encoded = body.audioBase64
  if (typeof encoded !== 'string' || encoded.length === 0) return null
  const bytes = Buffer.from(encoded, 'base64')
  return bytes.byteLength > 0 ? new Uint8Array(bytes) : null
}

export async function transcribeForMember(input: {
  audio: Uint8Array
  granted: boolean
  transcribe?: (audio: Uint8Array) => Promise<string> | string
}): Promise<{ ok: true; text: string } | { ok: false; code: 'forbidden' | 'unavailable' | 'invalid_argument'; message: string }> {
  if (!input.granted) return { ok: false, code: 'forbidden', message: 'not granted: speech.transcribe' }
  if (input.audio.byteLength === 0) return { ok: false, code: 'invalid_argument', message: 'audio required' }
  if (!input.transcribe) return { ok: false, code: 'unavailable', message: 'no speech model' }
  const text = await input.transcribe(input.audio)
  return { ok: true, text }
}

export interface DictationProviderChoice {
  id: string
  name: string
  kind: 'local' | 'member'
  available: boolean
  reason?: string
}

/** This device, or a member that offers the capability and still grants it. */
export function dictationProviderChoices(input: {
  local: { name: string; available: boolean; reason?: string }
  members: Array<{ id: string; name: string; offers: boolean; granted: boolean }>
}): DictationProviderChoice[] {
  const local: DictationProviderChoice = {
    id: 'local',
    name: input.local.name,
    kind: 'local',
    available: input.local.available,
    ...(input.local.available ? {} : { reason: input.local.reason ?? 'unavailable' }),
  }
  const members = input.members.filter((member) => member.offers).map((member): DictationProviderChoice => ({
    id: member.id,
    name: member.name,
    kind: 'member',
    available: member.granted,
    ...(member.granted ? {} : { reason: 'grant removed' }),
  }))
  return [local, ...members]
}
