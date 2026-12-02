import { useEffect, useState } from 'react'
import { create } from 'zustand'
import type { ClaudeAccount } from '@superone/shared/agent-types'

const EMPTY_ACCOUNTS: ClaudeAccount[] = []
const useAccounts = create<{ accounts: ClaudeAccount[] }>(() => ({ accounts: EMPTY_ACCOUNTS }))
let pending: Promise<void> | null = null
let refreshAgain = false
export function refreshClaudeAccounts(force = false): Promise<void> {
  if (pending) { refreshAgain ||= force; return pending }
  pending = (async () => {
    let nextForce = force
    do {
      refreshAgain = false
      const accounts = await window.app.claudeListAccounts(nextForce)
      useAccounts.setState({ accounts: accounts ?? [] })
      nextForce = refreshAgain
    } while (refreshAgain)
  })().finally(() => { pending = null })
  return pending
}
export function claudeAccountsChanged(connectionId = 'local'): void {
  window.dispatchEvent(new CustomEvent('claude-accounts-changed', { detail: { connectionId } }))
}
let observers = 0
const onAccountsChanged = (event: Event) => {
  const connectionId = event instanceof CustomEvent ? event.detail?.connectionId : undefined
  // A remote host's catalog change is not a local account list.
  if (typeof connectionId === 'string' && connectionId !== 'local') return
  void refreshClaudeAccounts(true).catch(() => {})
}
export function useClaudeAccounts(enabled = true): ClaudeAccount[] {
  const accounts = useAccounts((state) => state.accounts)
  useEffect(() => {
    if (!enabled) return
    void refreshClaudeAccounts().catch(() => {})
    if (observers++ === 0) window.addEventListener('claude-accounts-changed', onAccountsChanged)
    return () => { if (--observers === 0) window.removeEventListener('claude-accounts-changed', onAccountsChanged) }
  }, [enabled])
  return accounts
}

/** Claude accounts for the machine this chat runs on. A remote host never falls back to this desktop. */
export function useHostClaudeAccounts(connectionId: string | null, enabled = true): ClaudeAccount[] {
  const local = useClaudeAccounts(enabled && !connectionId)
  const [remote, setRemote] = useState<{ connectionId: string; accounts: ClaudeAccount[] }>()
  useEffect(() => {
    if (!enabled || !connectionId) return
    let request = 0
    const load = (force = false) => {
      const current = ++request
      void window.environment.listRemoteClaudeAccounts(connectionId, force)
        .then((rows) => {
          if (current === request) setRemote({ connectionId, accounts: Array.isArray(rows) ? rows : [] })
        })
        .catch(() => {})
    }
    load()
    const refresh = (event: Event) => {
      const detailId = event instanceof CustomEvent ? event.detail?.connectionId : undefined
      if (typeof detailId === 'string' && detailId !== connectionId) return
      load(true)
    }
    window.addEventListener('claude-accounts-changed', refresh)
    return () => { request++; window.removeEventListener('claude-accounts-changed', refresh) }
  }, [connectionId, enabled])
  if (!enabled) return EMPTY_ACCOUNTS
  return connectionId ? (remote?.connectionId === connectionId ? remote.accounts : EMPTY_ACCOUNTS) : local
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
