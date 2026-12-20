import type { ClaudeRateLimitWindow } from '../agent-types'

/** Subscriptions whose usage a node reads from the login its harness already uses. */
export const SUBSCRIPTION_HARNESSES = ['claude', 'codex', 'grok', 'opencode', 'cursor', 'antigravity'] as const
export type SubscriptionHarness = typeof SUBSCRIPTION_HARNESSES[number]

/**
 * What a caller without `harnesses` in its `environment.usage` request can show.
 * A row of another kind breaks those desktops, so a node lists newer kinds only
 * to a caller that names them.
 */
export const LEGACY_SUBSCRIPTION_HARNESSES: readonly SubscriptionHarness[] = ['claude', 'codex', 'grok', 'opencode', 'cursor']

/** `environment.usage` payload. */
export interface EnvironmentUsageRequest {
  force?: boolean
  /** The subscription kinds this caller can show; absent means {@link LEGACY_SUBSCRIPTION_HARNESSES}. */
  harnesses?: readonly SubscriptionHarness[]
}

/** One signed-in subscription on a node (`environment.usage`). */
export interface SubscriptionUsage {
  harness: SubscriptionHarness
  /**
   * Account email or id when the node knows one.
   * Null when that login has no stored identity. Grok's default login still
   * carries the email from its CLI auth file.
   */
  account: string | null
  /**
   * The launch `apiProviderId` that runs on this subscription
   * (`claude-account:…` / `codex-account:…`); null when the node only has the
   * harness's default login, which a launch reaches by omitting the field.
   */
  apiProviderId?: string | null
  /** Timestamp of the upstream reading, absent on older nodes. */
  fetchedAt?: number
  planType: string | null
  windows: ClaudeRateLimitWindow[]
  /**
   * This login is the one a launch uses when it omits `apiProviderId`.
   * A Codex session does that for the node's default account, whose row still
   * carries `codex-account:…`.
   */
  isDefault?: boolean
  /** Why the windows are missing or stale: an expired login, a failed request. */
  error?: string
}

/** `environment.usage` result. */
export interface EnvironmentUsageReport {
  accounts: SubscriptionUsage[]
}
