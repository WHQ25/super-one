import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveSuperoneHome } from '@superone/runtime/fs/superone-home'
import { collectClaudeAccounts, invalidateClaudeAccountListCache } from '@superone/runtime/session/claude-account-list'
import { readClaudeAccount } from '@superone/runtime/session/claude-account-profile'
import { ClaudeAccountStore } from '@superone/runtime/session/claude-account-store'
import { claudeAccountCredentialDir, isClaudeAccountProvider, type ClaudeAccount } from '@superone/shared/agent-types'
import type { ConsumerBinding } from '@superone/shared/platform-registry'

export function nodeClaudeAccountStore(): ClaudeAccountStore {
  return new ClaudeAccountStore(join(resolveSuperoneHome({ userHome: homedir() }), 'claude-accounts'))
}

export function nodeDefaultClaudeProviderId(bindings: readonly ConsumerBinding[] = []): string | null {
  return bindings.find((binding) => binding.consumer === 'chat:claude')?.credentialId
    ?? nodeClaudeAccountStore().defaultProviderId()
}

/** Validate account IDs used by metadata probes before passing a directory to the SDK. */
export function nodeClaudeProbeProviderId(apiProviderId: string | null, bindings?: readonly ConsumerBinding[]): string | null {
  const id = apiProviderId ?? nodeDefaultClaudeProviderId(bindings)
  if (!isClaudeAccountProvider(id)) return null
  const dir = claudeAccountCredentialDir(id)
  if (dir) nodeClaudeAccountStore().assertManaged(dir)
  return id
}

/** Claude accounts signed in on this node. The controller reads them with `claude.listAccounts`. */
export function listNodeClaudeAccounts(force = false): Promise<ClaudeAccount[]> {
  const current = nodeClaudeAccountStore()
  return collectClaudeAccounts(current, (dir, next) => readClaudeAccount(dir, next, current), force)
}

export async function setNodeDefaultClaudeAccount(dir: string | null): Promise<void> {
  const store = nodeClaudeAccountStore()
  if (dir) store.assertManaged(dir)
  await readClaudeAccount(dir, false, store)
  store.setDefault(dir)
  invalidateClaudeAccountListCache(store.root)
}
