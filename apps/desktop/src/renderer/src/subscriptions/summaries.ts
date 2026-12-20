import type { ClaudeAccount } from '@superone/shared/agent-types'
import { ANTIGRAVITY_AUTH_METHODS, type AntigravityAccountsSnapshot, type AntigravityAccountSummary } from '@superone/shared/antigravity-auth'
import type { CodexAccount } from '@superone/shared/codex-accounts'
import type { GrokAuthState } from '@superone/shared/grok-auth'

export type CursorStatus = Awaited<ReturnType<typeof window.app.getCursorAuthStatus>>

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const text = (value: unknown) => typeof value === 'string' ? value : null

// Use the same allowlist for storage and hydration. Never serialize a raw IPC reply.
export function claudeSummary(raw: unknown): ClaudeAccount[] | undefined {
  if (!Array.isArray(raw)) return
  return raw.flatMap((a): ClaudeAccount[] => {
    if (!record(a) || typeof a.loggedIn !== 'boolean' ||
        !(a.credentialDir === null || typeof a.credentialDir === 'string')) return []
    return [{
      credentialDir: a.credentialDir, loggedIn: a.loggedIn, isDefault: a.isDefault === true,
      email: text(a.email), orgId: text(a.orgId), orgName: text(a.orgName),
      identityKey: text(a.identityKey), subscriptionType: text(a.subscriptionType), projectsDirectory: null,
    }]
  })
}

export function codexSummary(raw: unknown): CodexAccount[] | undefined {
  if (!Array.isArray(raw)) return
  return raw.flatMap((a): CodexAccount[] => {
    if (!record(a) || typeof a.id !== 'string' || !a.id || typeof a.signedIn !== 'boolean') return []
    return [{
      id: a.id, signedIn: a.signedIn, isDefault: a.isDefault === true,
      email: text(a.email), planType: text(a.planType), unavailable: a.unavailable === true,
      authMode: a.authMode === 'chatgpt' || a.authMode === 'chatgptAuthTokens' ? a.authMode : null,
      requiresOpenaiAuth: a.requiresOpenaiAuth === true,
    }]
  })
}

export function antigravitySummary(raw: unknown): AntigravityAccountsSnapshot | undefined {
  if (!record(raw) || !Array.isArray(raw.accounts)) return
  return {
    runtimeAvailable: raw.runtimeAvailable === true,
    defaultAccountId: text(raw.defaultAccountId) ?? '',
    accounts: raw.accounts.flatMap((a): AntigravityAccountSummary[] => {
      if (!record(a) || typeof a.id !== 'string' || !a.id || typeof a.signedIn !== 'boolean') return []
      const authMethod = ANTIGRAVITY_AUTH_METHODS.find(method => method === a.authMethod)
      if (!authMethod) return []
      return [{
        id: a.id, authMethod, signedIn: a.signedIn, label: text(a.label) ?? undefined,
        email: text(a.email) ?? undefined, isDefault: a.isDefault === true,
        isCliDefault: a.isCliDefault === true, hasApiKey: a.hasApiKey === true,
      }]
    }),
  }
}

export function grokSummary(raw: unknown): GrokAuthState | undefined {
  if (!record(raw) || (raw.status !== 'signed_in' && raw.status !== 'signed_out' && raw.status !== 'unavailable')) return
  return { status: raw.status, email: text(raw.email) ?? undefined, method: text(raw.method) ?? undefined }
}

export function cursorSummary(raw: unknown): CursorStatus | undefined {
  if (!record(raw) || typeof raw.configured !== 'boolean') return
  return { configured: raw.configured, apiKeyName: text(raw.apiKeyName), userEmail: text(raw.userEmail) }
}
