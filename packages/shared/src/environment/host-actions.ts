/**
 * Host Action channel wire contracts.
 *
 * Transport substrate for actions that must execute on the controlling desktop
 * (browser automation, computer use). Args never appear in the general
 * `session.events` log — only on successful claim, and only to the controller.
 */

/** Capability version stamped on session.create for this channel. */
export const HOST_ACTION_CAPABILITY_VERSION = 1 as const

/**
 * Session-scoped tool groups a controller may execute.
 * Default grant: full SuperOne host-bound surface (browser + builtins + computer).
 */
export const HOST_ACTION_TOOL_GROUPS = {
  /** Read-only browser tools (snapshot, query, tabs, …) — claim TTL may requeue. */
  browserRead: 'browser.read',
  /** Mutating browser tools (click, navigate, type, …) — claim TTL cancels. */
  browserAct: 'browser.act',
  /**
   * Non-browser SuperOne tools executed on the controller desktop:
   * manuals, config, media, widgets, miniapp, session_*, mobile_share.
   */
  superone: 'superone',
  /** Desktop Computer Use tools (computer_*). */
  computer: 'computer',
} as const

export type HostActionToolGroup =
  (typeof HOST_ACTION_TOOL_GROUPS)[keyof typeof HOST_ACTION_TOOL_GROUPS]

/** Default groups stamped on session.create when a controller is bound. */
export const DEFAULT_HOST_ACTION_TOOL_GROUPS: HostActionToolGroup[] = [
  HOST_ACTION_TOOL_GROUPS.browserRead,
  HOST_ACTION_TOOL_GROUPS.browserAct,
  HOST_ACTION_TOOL_GROUPS.superone,
  HOST_ACTION_TOOL_GROUPS.computer,
]

/**
 * Replay policy for claim-expiry requeue.
 *
 * - `safe`: claimed actions may return to `pending` after claim TTL / disconnect
 * - `unsafe`: never requeue; claim expiry cancels (no indeterminate state yet —
 *   mutating tools use this so a retry cannot double-apply side effects)
 */
export type HostActionReplayPolicy = 'safe' | 'unsafe'

export type HostActionState =
  | 'pending'
  | 'claimed'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

/** Public poll/snapshot surface — never includes args. */
export interface HostActionPublicView {
  actionId: string
  sessionId: string
  state: HostActionState
  version: number
  replayPolicy: HostActionReplayPolicy
  /** Wall-clock deadline for the action (ms since epoch). */
  deadline: number
  createdAt: number
}

/** Durable change notification (poll after cursor). */
export interface HostActionChange {
  sequence: string
  actionId: string
  sessionId: string
  state: HostActionState
  version: number
  replayPolicy: HostActionReplayPolicy
  changedAt: number
}

export interface HostActionsPollInput {
  /** Exclusive sequence cursor. Omit / null for outstanding snapshot. */
  afterSequence?: string | null
  /** Long-poll wait when afterSequence is set and no changes yet (ms). */
  waitMs?: number
  limit?: number
}

export interface HostActionsPollResult {
  /** Present when afterSequence was omitted — full outstanding view for this controller. */
  outstanding?: HostActionPublicView[]
  changes: HostActionChange[]
  /** Current head sequence (use as next afterSequence). */
  cursor: string
}

export interface ClaimHostActionInput {
  actionId: string
  /** Optimistic concurrency — must match current row version. */
  expectedVersion: number
}

export interface ClaimHostActionResult {
  actionId: string
  version: number
  claimToken: string
  claimExpiresAt: number
  toolName: string
  toolGroup: string
  args: unknown
  replayPolicy: HostActionReplayPolicy
  sessionId: string
  turnId: string | null
  /** Grants the calling member holds. The executor refuses a tool they do not cover. */
  meshGrants?: { capability: string }[]
  /**
   * `terminal_tabs` routed to a member: the session's project identity
   * (`git:<origin url>`), so a new tab opens in the member's checkout of it.
   */
  sessionRepoIdentity?: string
}

export type HostActionOutcome = 'succeeded' | 'failed'

export interface RespondHostActionInput {
  actionId: string
  claimToken: string
  outcome: HostActionOutcome
  result?: unknown
  error?: unknown
}

export interface RespondHostActionResult {
  actionId: string
  state: 'succeeded' | 'failed'
  version: number
  /** True when this call replayed a stored identical terminal receipt. */
  duplicate: boolean
}

/** Runtime-side await result for requestHostAction. */
export interface HostActionTerminalResult {
  actionId: string
  state: 'succeeded' | 'failed' | 'cancelled'
  result?: unknown
  error?: unknown
}

/** MCP tool reply a node returns for a Host Action the controller ran. */
export type HostActionToolReply = {
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}

/**
 * The tool reply for a settled Host Action: the controller's own tool reply
 * when it sent one, otherwise the result or error as JSON text.
 */
export function hostActionToolReply(terminal: HostActionTerminalResult): HostActionToolReply {
  if (terminal.state === 'succeeded') {
    const r = terminal.result
    if (r && typeof r === 'object' && Array.isArray((r as { content?: unknown }).content)) {
      return r as HostActionToolReply
    }
    return { content: [{ type: 'text', text: JSON.stringify(terminal.result ?? null) }] }
  }
  const err =
    terminal.error ??
    (terminal.state === 'cancelled'
      ? { code: 'cancelled', message: 'host action cancelled' }
      : { code: 'failed', message: 'host action failed' })
  return {
    content: [{ type: 'text', text: typeof err === 'string' ? err : JSON.stringify(err) }],
    isError: true,
  }
}
