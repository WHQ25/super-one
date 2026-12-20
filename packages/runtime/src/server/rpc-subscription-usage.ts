import {
  LEGACY_SUBSCRIPTION_HARNESSES, OPERATION_SCOPES, type EnvironmentUsageReport, type SubscriptionUsage,
} from '@superone/shared/environment'
import { readSubscriptionUsage } from '../usage/index'
import type { RpcContext, RpcResult } from './rpc-context'
import { requireScopes } from './rpc-helpers'

export async function handleUsage(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readEnvironment)
  if (denied) return denied
  const request = (payload ?? {}) as { force?: unknown; harnesses?: unknown }
  const shown = new Set<string>(Array.isArray(request.harnesses) ? request.harnesses : LEGACY_SUBSCRIPTION_HARNESSES)
  const failures: SubscriptionUsage[] = []
  async function discover<T>(harness: 'claude' | 'codex', list?: () => Promise<T>) {
    if (!shown.has(harness) || !list) return
    try {
      return await list()
    } catch {
      // A failed managed-account lookup must never fall back to the CLI default.
      shown.delete(harness)
      failures.push({ harness, account: null, planType: null, windows: [], error: 'Account list unavailable.' })
    }
  }
  const [claudeAccounts, codexAccounts] = await Promise.all([
    discover('claude', ctx.subscriptionUsage?.claudeAccounts),
    discover('codex', ctx.subscriptionUsage?.codexAccounts),
  ])
  const accounts = await readSubscriptionUsage({
    harnesses: shown, claudeAccounts, codexAccounts,
    antigravity: shown.has('antigravity') ? ctx.subscriptionUsage?.antigravity : undefined,
    force: request.force === true,
    log: ctx.subscriptionUsage?.log,
  })
  return { result: { accounts: [...accounts.filter(row => shown.has(row.harness)), ...failures] } satisfies EnvironmentUsageReport }
}
