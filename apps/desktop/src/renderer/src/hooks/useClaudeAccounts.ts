import type { ClaudeAccount } from '@superone/shared/agent-types'
import { claude } from '@/subscriptions/registry'

const EMPTY_ACCOUNTS: ClaudeAccount[] = []
export function claudeAccountsChanged(connectionId = 'local'): void {
  window.dispatchEvent(new CustomEvent('claude-accounts-changed', { detail: { connectionId } }))
}

export function useClaudeAccounts(enabled = true): ClaudeAccount[] {
  return useHostClaudeAccounts(null, enabled)
}

export function useHostClaudeAccounts(connectionId: string | null, enabled = true): ClaudeAccount[] {
  const { data, live } = claude.useAccounts(connectionId ?? 'local', '', enabled)
  return live && data ? data : EMPTY_ACCOUNTS
}

/**
 * What goes in the row's key column for a Claude account. Email alone is not enough: plans are
 * org-scoped, so the same email can appear twice under different orgs — those are two accounts
 * with two separate usage pools, and two identical rows would be unpickable. The org is appended
 * only when it is actually needed to tell rows apart, to keep the common case short.
 */
export function claudeAccountKeyName(account: ClaudeAccount, all: readonly ClaudeAccount[]): string | undefined {
  const email = account.email?.trim()
  if (!email) return account.orgName?.trim() || undefined
  const sameEmail = all.filter((other) => other.email?.trim() === email)
  if (sameEmail.length < 2) return email
  const org = account.orgName?.trim()
  return org ? `${email} · ${org}` : email
}
