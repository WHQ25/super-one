import type { SupervisorWakeReason } from '@superone/shared/environment'

/** Health deadline for app-resume / network wakes (the periodic check keeps the RPC default). */
export const WAKE_HEALTH_PROBE_TIMEOUT_MS = 5_000

type ReadProgress = { socketId: number; bytes: number } | null

/** True when the same socket read more bytes between the two marks. */
export function isStillReading(start: ReadProgress, end: ReadProgress): boolean {
  return start !== null && end !== null && start.socketId === end.socketId && end.bytes > start.bytes
}

export function withDeadline<T>(work: Promise<T>, timeoutMs: number | undefined): Promise<T> {
  if (timeoutMs === undefined) return work
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`health probe timed out after ${timeoutMs}ms`)), timeoutMs)
  })
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer))
}

/**
 * Ask a connected node for its health. After sleep or a network change a live
 * node answers within a round trip; a socket left on the old network does
 * not, and waiting out the regular RPC deadline only delays the re-dial. On a
 * slow link the reply can sit behind a large frame past the deadline:
 * `reading` is a socket that still delivers, and the heartbeat keeps watching
 * for one that goes silent.
 */
export async function probeNodeHealth(
  client: { health(): Promise<{ ok?: boolean }>; readProgress(): ReadProgress },
  reason: SupervisorWakeReason,
): Promise<'ok' | 'reading' | 'failed'> {
  const readAtStart = client.readProgress()
  try {
    const health = await withDeadline(client.health(), reason === 'health-probe' ? undefined : WAKE_HEALTH_PROBE_TIMEOUT_MS)
    return health.ok === true ? 'ok' : 'failed'
  } catch {
    return isStillReading(readAtStart, client.readProgress()) ? 'reading' : 'failed'
  }
}
