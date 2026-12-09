import { resolveAntigravityRuntime, resolveGrokRuntime, type HarnessCatalogReader } from '@superone/runtime/harness'

/**
 * Harness-stored ACP agent launch. `acp-antigravity` resolves the Antigravity CLI
 * and never falls back to another agent's binary; other ACP harnesses use the
 * grok binary when the catalog has one, otherwise the explicit path.
 */
export function resolveProductionAcpLaunch(opts: {
  harnessId?: string
  harnesses?: HarnessCatalogReader | null
  acpBinaryPath?: string | null
}): { binaryPath?: string | null; args?: string[]; agentId?: string } {
  if (opts.harnessId === 'acp-antigravity') {
    const antigravity = opts.harnesses ? resolveAntigravityRuntime(opts.harnesses) : null
    return antigravity
      ? { binaryPath: antigravity.command, args: antigravity.args, agentId: 'antigravity' }
      : { binaryPath: null }
  }
  if (opts.harnesses) {
    const grok = resolveGrokRuntime(opts.harnesses, {
      command: opts.acpBinaryPath?.trim() || undefined,
    })
    if (grok) {
      return { binaryPath: grok.command, args: grok.args, agentId: 'grok-build' }
    }
  }
  return { binaryPath: opts.acpBinaryPath ?? null }
}
