/**
 * One subscription meter per session, whichever harness bills it.
 *
 * The desktop gauge picks its data source in the renderer (`UsageStatusIcon`);
 * a phone cannot, so the same choice — Claude OAuth, third-party Claude
 * gateway, Codex ChatGPT, Grok / Antigravity over ACP, OpenCode Go, Cursor —
 * lives here and lands on the shared `RemoteUsage` shape. Desktop and node both serve it as `harness.usage`,
 * each with its own sources. Every source keeps its own throttle / cache, so
 * calling this on each turn end costs no extra upstream requests.
 */

import type {
  ClaudeAccount,
  ClaudeRateLimits,
  CodexAccountStatus,
  CodexAccountUsage,
  CodexRateLimits,
  HarnessId,
  ProviderRateLimits,
  RemoteUsage,
} from '@superone/shared/agent-types'
import { claudeAccountCredentialDir, isClaudeAccountProvider } from '@superone/shared/agent-types'
import { acpAgentIdForHarness, isAcpProtocolHarness, isAntigravityAcpAgent, isGrokAcpAgent } from '@superone/shared/acp-brand'
import { isCodexAccountProvider } from '@superone/shared/codex-accounts'
import { codexWindowLabel } from './codex'

export interface HarnessUsageRequest {
  provider: HarnessId
  projectPath: string
  sessionId?: string | null
  apiProviderId?: string | null
  acpAgentId?: string | null
  force?: boolean
}

export interface HarnessUsageDeps {
  /**
   * `claude auth status` `apiProvider` of the default login — `'firstParty'` means an OAuth subscription.
   * A host that does not track it omits this and reads the stored login; no OAuth login reads as no meter.
   */
  claudeApiProvider?: () => string | null | undefined
  claudeRateLimits: (force: boolean, credentialDir: string | null) => Promise<ClaudeRateLimits | null>
  claudeAccounts: () => Promise<ClaudeAccount[]>
  providerRateLimits: (apiProviderId: string, force: boolean) => Promise<ProviderRateLimits | null>
  codexRateLimits: (projectPath: string, apiProviderId: string | null, force: boolean) => Promise<CodexRateLimits | null>
  codexAccount: (projectPath: string, apiProviderId: string | null) => Promise<CodexAccountStatus | null>
  /** Lifetime stats plus the thread estimate for the session named in the request, when it has one. */
  codexAccountUsage: (projectPath: string, apiProviderId: string | null, sessionId: string | null, force: boolean) => Promise<CodexAccountUsage | null>
  acpRateLimits: (agentId: string, request: HarnessUsageRequest, force: boolean) => Promise<ProviderRateLimits | null>
  /** This host's OpenCode Go login; a session on a SuperOne credential bills that instead. */
  openCodeRateLimits?: (projectPath: string, force: boolean) => Promise<ClaudeRateLimits | null>
  /** This host's Cursor plan. */
  cursorRateLimits?: (projectPath: string, force: boolean) => Promise<ClaudeRateLimits | null>
}

/** Harnesses whose meter is the host's single CLI login. */
const LOGIN_METERS = {
  opencode: { title: 'OpenCode Go', read: (deps: HarnessUsageDeps) => deps.openCodeRateLimits },
  cursor: { title: 'Cursor', read: (deps: HarnessUsageDeps) => deps.cursorRateLimits },
} as const

function fromCodex(limits: CodexRateLimits, account: CodexAccountStatus | null, codexAccount: CodexAccountUsage | null): RemoteUsage | null {
  const windows = [limits.primary, limits.secondary].flatMap((window) => window
    ? [{ label: codexWindowLabel(window.windowDurationMins), usedPercent: window.usedPercent, resetsAt: window.resetsAt,
      ...(window.id ? { id: window.id } : {}), ...(window.forecast ? { forecast: window.forecast } : {}) }]
    : [])
  if (windows.length === 0) return null
  return {
    kind: 'codex',
    title: 'Codex',
    account: account?.signedIn ? account.email ?? null : null,
    planType: limits.planType,
    windows,
    extraUsage: null,
    resetCredits: limits.resetCredits,
    ...(limits.resetCreditList ? { resetCreditList: limits.resetCreditList } : {}),
    codexAccount,
    quotaKey: limits.quotaKey,
    fetchedAt: limits.fetchedAt ?? null,
  }
}

export async function readHarnessUsage(request: HarnessUsageRequest, deps: HarnessUsageDeps): Promise<RemoteUsage | null> {
  const { provider, projectPath } = request
  const apiProviderId = request.apiProviderId ?? null
  const force = request.force ?? false

  if (provider === 'codex') {
    const limits = await deps.codexRateLimits(projectPath, apiProviderId, force)
    if (!limits) return null
    // Only the ChatGPT sign-in owns the meter; a third-party key bills elsewhere.
    const [account, codexAccount] = await Promise.all([
      !apiProviderId || isCodexAccountProvider(apiProviderId)
        ? deps.codexAccount(projectPath, apiProviderId).catch(() => null)
        : null,
      deps.codexAccountUsage(projectPath, apiProviderId, request.sessionId ?? null, force).catch(() => null),
    ])
    return fromCodex(limits, account, codexAccount)
  }

  if (provider === 'claude') {
    // A non-default Claude account carries an apiProviderId too, so "has an id" does not
    // mean "third-party gateway": the account prefix keeps those on the OAuth meter.
    const credentialDir = claudeAccountCredentialDir(apiProviderId)
    if (apiProviderId && !isClaudeAccountProvider(apiProviderId)) {
      const limits = await deps.providerRateLimits(apiProviderId, force)
      if (!limits || limits.windows.length === 0) return null
      return { ...limits, kind: 'provider', account: null }
    }
    if (!isClaudeAccountProvider(apiProviderId) && deps.claudeApiProvider && deps.claudeApiProvider() !== 'firstParty') return null
    const limits = await deps.claudeRateLimits(force, credentialDir)
    if (!limits || limits.windows.length === 0) return null
    const accounts = await deps.claudeAccounts().catch(() => [] as ClaudeAccount[])
    const account = accounts.find((entry) => entry.credentialDir === credentialDir)?.email ?? null
    return { ...limits, kind: 'claude', title: 'Claude', account }
  }

  if (provider === 'opencode' || provider === 'cursor') {
    // An OpenCode session on a SuperOne credential bills that key, not the Go login.
    if (provider === 'opencode' && apiProviderId) return null
    const meter = LOGIN_METERS[provider]
    const limits = await meter.read(deps)?.(projectPath, force)
    if (!limits || limits.windows.length === 0) return null
    return { ...limits, kind: 'provider', title: meter.title, account: null }
  }

  // Grok and Antigravity are the ACP agents with a billing/quota surface.
  const acpAgentId = request.acpAgentId?.trim()
    || (isAcpProtocolHarness(provider) ? acpAgentIdForHarness(provider) : '')
  if (
    isAcpProtocolHarness(provider)
    && (isGrokAcpAgent(acpAgentId) || isAntigravityAcpAgent(acpAgentId))
  ) {
    const limits = await deps.acpRateLimits(acpAgentId, request, force)
    if (!limits || limits.windows.length === 0) return null
    return { ...limits, kind: 'acp', account: limits.account ?? null }
  }

  return null
}
