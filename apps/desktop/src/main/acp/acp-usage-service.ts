import type { ProviderRateLimits } from '@superone/shared/agent-types'
import { isAntigravityAcpAgent, isGrokAcpAgent } from '@superone/shared/acp-brand'
import { readGrokRateLimits } from '@superone/runtime/usage'
import { usageLog } from '../agent/usage-log'
import { readAntigravityRateLimits } from '@superone/acp/antigravity-cli-usage'
import { resolveDesktopAntigravityLaunch } from '../harness/antigravity-launch'
import { ensureShellPath } from '../shell-path'

export async function getAcpRateLimits(
  agentId: string,
  force = false,
  apiProviderId?: string | null,
): Promise<ProviderRateLimits | null> {
  if (isGrokAcpAgent(agentId)) {
    const { value, error } = await readGrokRateLimits({ force, log: usageLog })
    return value && error ? { ...value, error } : value
  }
  if (isAntigravityAcpAgent(agentId)) {
    return readAntigravityRateLimits(force, apiProviderId, {
      ensurePath: ensureShellPath,
      resolveLaunch: resolveDesktopAntigravityLaunch,
    })
  }
  return null
}
