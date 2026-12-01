/**
 * What a session on a node may reach on this desktop through a Host Action,
 * beyond what each tool decides for itself. Asked once per call, before the
 * tool runs, with the arguments as the tool will see them (node paths already
 * mapped to this desktop's mirror of the session's sync zone).
 *
 * Injected so the tool surface and its tests load without whoever sets the
 * rules. With nothing set every call goes through as before.
 */

export type HostToolReply = { content: Array<{ type: 'text'; text: string }>; isError?: true }

export type HostToolVerdict =
  /** The tool does not run; the caller is told why. */
  | { refuse: string }
  /** Answered here instead of by the tool: the caller's own machine holds what was asked for. */
  | { reply: HostToolReply }
  /** The tool runs, and opens only the desktop files this allows. */
  | { fileAllowed: (path: string) => boolean }

export interface HostToolReach {
  /**
   * Whether a tool has a rule at all. Whose session is calling is only worked
   * out for these: every other tool stays as fast, and as available when the
   * node is slow to answer, as it was.
   */
  covers(toolName: string): boolean
  /** Null lets the call through unchanged. A throw refuses it. */
  check(call: { sessionId: string; connectionId: string; toolName: string; args: Record<string, unknown> }): Promise<HostToolVerdict | null>
}

let reach: HostToolReach | null = null

export function setHostToolReach(next: HostToolReach | null): void {
  reach = next
}

export function refusal(message: string): HostToolReply {
  return { content: [{ type: 'text', text: `[Error] ${message}` }], isError: true }
}

/**
 * The verdict for one call: `reply` set means the tool must not run. A call
 * from a session on this desktop (no connection) is never asked about.
 */
export async function hostToolReach(
  sessionId: string,
  toolName: string,
  args: Record<string, unknown>,
  connectionId: string | undefined,
): Promise<{ reply?: HostToolReply; fileAllowed?: (path: string) => boolean }> {
  if (!reach || !connectionId || connectionId === 'local' || !reach.covers(toolName)) return {}
  let verdict: HostToolVerdict | null
  try {
    verdict = await reach.check({ sessionId, connectionId, toolName, args })
  } catch (err) {
    // Whose session this is could not be told: refused rather than run as the user's.
    return { reply: refusal(err instanceof Error ? err.message : String(err)) }
  }
  if (!verdict) return {}
  if ('refuse' in verdict) return { reply: refusal(verdict.refuse) }
  if ('reply' in verdict) return { reply: verdict.reply }
  return { fileAllowed: verdict.fileAllowed }
}
