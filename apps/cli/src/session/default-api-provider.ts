import type { ConsumerBinding } from '@superone/shared/platform-registry'
import { nodeDefaultClaudeProviderId } from './claude-accounts'
import { nodeCodexAccountStore } from './codex-accounts'

/** The credential a launch on this node uses when it omits `apiProviderId`. */
export function nodeDefaultApiProviderId(harness: string, bindings: readonly ConsumerBinding[], nodeHome: string): string | null {
  if (harness === 'claude') return nodeDefaultClaudeProviderId(bindings)
  if (harness !== 'codex') return null
  return bindings.find((binding) => binding.consumer === 'chat:codex')?.credentialId
    ?? nodeCodexAccountStore(nodeHome).defaultProviderId()
}
