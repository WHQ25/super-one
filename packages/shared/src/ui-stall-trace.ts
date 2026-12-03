/**
 * Renderer UI stalls (long frames, slow input) reach production `main.log` on
 * the existing TRACE IPC with this source. Main forwards only well-formed lines.
 */
export const UI_STALL_TRACE_SOURCE = 'ui.stall'

const PREFIX = '[stall] '
const MAX_LINE = 2000

/** The `main.log` line for a stall TRACE payload, or null for every other source. */
export function forwardUiStallTrace(source: string, data: unknown): string | null {
  if (source !== UI_STALL_TRACE_SOURCE || typeof data !== 'string' || !data.startsWith(PREFIX)) return null
  return data.length > MAX_LINE ? data.slice(0, MAX_LINE) : data
}
