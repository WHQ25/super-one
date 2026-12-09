import type { ProviderRateLimits } from '@superone/shared/agent-types'
import { readGatewayRateLimits } from '@superone/runtime/usage'
import { resolveChatService } from '../providers/resolver'
import { readAppSettings } from '../app-settings-service'
import { installClaudeUsageFetch } from '../claude/claude-usage-fetch'
import { usageLog } from './usage-log'

// Gateway reads go through the shared usage fetch; it must follow the system proxy.
installClaudeUsageFetch()

/** A third-party Claude gateway's meter (GLM, MiniMax) for a desktop credential. */
export async function getProviderRateLimits(apiProviderId: string, force = false): Promise<ProviderRateLimits | null> {
  try {
    const resolved = resolveChatService('claude', apiProviderId, {
      experimentalClaudeOpenAiChatEnabled: readAppSettings().experimentalClaudeOpenAiChatEnabled,
    })
    return await readGatewayRateLimits(apiProviderId, resolved, { force, log: usageLog })
  } catch (e) {
    usageLog.info('[provider-usage] getProviderRateLimits failed: %s', String(e))
    return null
  }
}
