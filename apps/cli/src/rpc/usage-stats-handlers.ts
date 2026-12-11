/**
 * `environment.usageStats`: this node's Settings → Usage rows (daily tokens per
 * harness and model, session and message counts), the same shape the desktop
 * serves its own window from `usage_daily` / `activity_daily`.
 */

import { OPERATION_SCOPES } from '@superone/shared/environment'
import type { UsageCountsQueryRange, UsageHarnessKind } from '@superone/shared/usage-stats'
import { asRecord, requireScopes } from '@superone/runtime/server/rpc-helpers'
import type { RpcResult } from '@superone/runtime/server'
import { meshHarnessFilterActive } from '@superone/runtime/server/mesh-visibility'
import type { AuthenticatedClient } from '../auth/auth-service'
import type { SessionRuntime } from '../session/session-runtime'

export const USAGE_STATS_RPC_METHODS: ReadonlySet<string> = new Set(['environment.usageStats'])

const DAY = /^\d{4}-\d{2}-\d{2}$/
const HARNESSES: ReadonlySet<string> = new Set<UsageHarnessKind>(['claude', 'codex', 'grok', 'antigravity', 'cursor', 'opencode'])

export function dispatchUsageStatsRpc(
  method: string,
  payload: unknown,
  ctx: { client: AuthenticatedClient; sessions: Pick<SessionRuntime, 'usageStats'> },
): RpcResult | null {
  if (!USAGE_STATS_RPC_METHODS.has(method)) return null
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  // Totals span every harness; a mesh peer granted only some of them must not read the rest.
  if (meshHarnessFilterActive(ctx.client)) return { error: { code: 'forbidden', message: 'usage statistics span every harness' } }
  const p = asRecord(payload)
  const range: UsageCountsQueryRange = {}
  for (const key of ['from', 'to'] as const) {
    const value = p[key]
    if (value === undefined) continue
    if (typeof value !== 'string' || !DAY.test(value)) {
      return { error: { code: 'invalid_argument', message: `${key} must be YYYY-MM-DD` } }
    }
    range[key] = value
  }
  if (p.harness !== undefined) {
    if (typeof p.harness !== 'string' || !HARNESSES.has(p.harness)) {
      return { error: { code: 'invalid_argument', message: 'unknown harness' } }
    }
    range.harness = p.harness as UsageHarnessKind
  }
  return { result: ctx.sessions.usageStats(range) }
}
