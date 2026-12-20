import type { AntigravityAccountSummary, AntigravityAuthRequest } from '@superone/shared/antigravity-auth'
import { codexAccountProviderId, type CodexAccount } from '@superone/shared/codex-accounts'
import type { GrokAuthRequest } from '@superone/shared/grok-auth'
import { codexProjectForScope } from '@/lib/provider-host'
import { createAccounts } from './accounts'
import { antigravityLimits, claudeLimits, codexLimits, codexTotals, grokLimits, resetProviderUsageCache } from './readings'
import { antigravitySummary, claudeSummary, codexSummary, cursorSummary, grokSummary } from './summaries'

export const claudeKey = (dir: string | null) => dir ?? '__cli__'
export const signedInCodex = (a: CodexAccount) => a.signedIn && !a.unavailable
export function isQuotaBearingAntigravityAccount(a: AntigravityAccountSummary) {
  return (a.authMethod === 'oauth-personal' || a.authMethod === 'oauth-business') && (a.signedIn || a.isCliDefault)
}

export const claude = createAccounts({
  kind: 'claude', platformId: 'claude-official', remote: 'read',
  read: (scope, _, mode) => scope === 'local'
    ? window.app.claudeListAccounts(mode === 'force')
    : window.environment.listRemoteClaudeAccounts(scope, mode === 'force'),
  count: rows => rows.filter(a => a.loggedIn).length,
  identities: rows => new Map(rows.filter(a => a.loggedIn).map(a => [
    claudeKey(a.credentialDir), a.identityKey ?? JSON.stringify([a.email, a.orgId, a.identityStatus]),
  ])),
  usage: { kind: 'quota', limits: claudeLimits },
  actions: {
    signIn: (dir?: string) => window.app.claudeSignInAccount(undefined, dir),
    signOut: (dir: string) => window.app.claudeSignOutAccount(dir),
    remove: (dir: string) => window.app.claudeRemoveAccount(dir),
    setDefault: (dir: string | null) => window.app.claudeSetDefaultAccount(dir),
    cancel: () => window.app.claudeCancelSignIn(),
  },
  summary: claudeSummary,
})

export const codex = createAccounts({
  kind: 'codex', platformId: 'openai-official', remote: 'manage', projectScoped: true, summaryIsIndex: true,
  read: async (scope, path, mode) => {
    if ((path || scope !== 'local') && !codexProjectForScope(path, scope)) throw new Error('Account host mismatch')
    return mode === 'summary' ? window.app.codexListAccounts(path, false) : window.app.codexListAccounts(path)
  },
  count: rows => rows.filter(signedInCodex).length,
  identities: rows => new Map(rows.filter(signedInCodex).map(a => [
    a.id, JSON.stringify([a.authGeneration, a.email, a.planType, a.authMode]),
  ])),
  defaultId: rows => rows.find(a => a.isDefault && signedInCodex(a))?.id,
  usage: { kind: 'quota', limits: codexLimits, totals: codexTotals },
  actions: {
    signIn: (path: string, id?: string) => window.app.codexStartAccountLogin(path, id),
    signOut: (path: string, id: string) => window.app.codexLogoutAccount(path, codexAccountProviderId(id)),
    remove: (path: string, id: string) => window.app.codexRemoveAccount(path, codexAccountProviderId(id)),
    setDefault: (path: string, id: string) => window.app.codexSetDefaultAccount(path, id),
    cancel: (path: string, loginId: string) => window.app.codexCancelAccountLogin(path, loginId),
  },
  summary: codexSummary,
})

export const antigravity = createAccounts({
  kind: 'antigravity', platformId: 'antigravity-official', remote: 'none',
  read: (_, __, mode) => window.app.antigravityAuth({ action: mode === 'force' ? 'refresh' : 'list' }),
  count: snapshot => snapshot.accounts.filter(a => a.signedIn).length,
  identities: snapshot => new Map(snapshot.accounts.filter(isQuotaBearingAntigravityAccount).map(a => [
    a.id, JSON.stringify([a.email, a.authMethod, a.signedIn, a.gcpProject]),
  ])),
  defaultId: snapshot => snapshot.defaultAccountId,
  usage: { kind: 'quota', limits: antigravityLimits },
  actions: { auth: (request: AntigravityAuthRequest) => window.app.antigravityAuth(request) },
  summary: antigravitySummary,
})

export const grok = createAccounts({
  kind: 'grok', platformId: 'grok-official', remote: 'none',
  read: () => window.app.grokAuth({ action: 'refresh' }),
  count: state => Number(state.status === 'signed_in'),
  identities: state => new Map(state.status === 'signed_in' ? [['', JSON.stringify([state.email, state.method])]] : []),
  usage: { kind: 'quota', limits: grokLimits },
  actions: { auth: (request: GrokAuthRequest) => window.app.grokAuth(request) },
  summary: grokSummary,
})

export const cursor = createAccounts({
  kind: 'cursor', platformId: 'cursor-official', remote: 'none',
  read: () => window.app.getCursorAuthStatus(),
  count: status => Number(status.configured),
  usage: { kind: 'agent', read: (id: string) => window.app.cursorGetUsage(id) },
  actions: {
    signIn: () => window.app.cursorSdkLogin(),
    signOut: () => window.app.cursorSdkLogout(),
    setKey: (key: string) => window.app.setCursorApiKey(key),
  },
  summary: cursorSummary,
})

export const subscriptions = [claude, codex, antigravity, grok, cursor] as const

export const subscriptionsByPlatform = new Map(subscriptions.map(adapter => [adapter.platformId, adapter]))

export function resetSubscriptionCache(clearStorage = true) {
  for (const source of subscriptions) source.reset(clearStorage)
  resetProviderUsageCache()
}
