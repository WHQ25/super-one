import type { AcpRuntimeHost, AcpRuntimeLaunchConfig } from '@superone/acp/acp-runtime'
import type { SuperoneMcpHttpConfig } from '@superone/acp/acp-mcp'
import { evaluateExternalCliCompatibility } from '@superone/runtime/harness'
import { botCarriedMcpServersCore, resolveReadyBotMcpConfigs } from '@superone/runtime/fs/bot-tools'
import {
  checkExternalCliVersion,
  formatExternalCliUpgradeMessage,
} from '@superone/shared/environment/external-cli-install'
import type { HarnessId } from '@superone/shared/session-types'

const noop = () => {}

export interface NodeAcpRuntimeHostOptions {
  harnessId: HarnessId
  clientVersion: () => string
  /** SuperOne host-action MCP over loopback HTTP for one session. */
  superoneHttpConfig?: (sessionId: string) => SuperoneMcpHttpConfig | null
  resolveBotTools?: (sessionId: string) => { botHome: string; secrets: (name: string) => string | null } | null
}

/** The launch the node already resolved; the driver only reads it back. */
function resolvedLaunch(launch: AcpRuntimeLaunchConfig): { command: string; args: string[] } | null {
  const command = launch.command?.trim()
  return command ? { command, args: launch.args ?? [] } : null
}

/**
 * Node services for the shared ACP driver. Desktop's counterpart is
 * `apps/desktop/src/main/acp/desktop-acp-runtime.ts`; the node has no user MCP
 * config, unsaved buffers, bash-output view or main-thread guard.
 */
export function createNodeAcpRuntimeHost(opts: NodeAcpRuntimeHostOptions): AcpRuntimeHost {
  return {
    log: {
      debug: noop,
      info: noop,
      warn: (message, ...args) => console.warn(message, ...args),
      error: (message, ...args) => console.error(message, ...args),
    },
    trace: noop,
    clientVersion: opts.clientVersion,
    ensurePath: async () => {},
    resolveGrokLaunch: async (launch) => resolvedLaunch(launch),
    resolveAntigravityLaunch: (launch) => resolvedLaunch(launch),
    assertCliCompatible: (harnessId, command) => {
      const compat = evaluateExternalCliCompatibility(harnessId, command)
      if (!compat.compatible) throw new Error(compat.upgradeMessage ?? `${command} is not a supported ${harnessId} CLI`)
    },
    assertCliVersionCompatible: (harnessId, version) => {
      const check = checkExternalCliVersion(harnessId, version)
      if (!check.ok) {
        throw new Error(formatExternalCliUpgradeMessage(harnessId, check.actualVersion ?? 'unknown', check.minVersion, process.platform))
      }
    },
    isHarnessNotReadyError: () => false,
    mcp: {
      listConfigs: () => [],
      withSessionServers: (configs, superoneSessionId) => {
        const bot = superoneSessionId ? opts.resolveBotTools?.(superoneSessionId) : null
        if (!bot) return [...configs]
        const carried = botCarriedMcpServersCore(bot.botHome, opts.harnessId)
        return [...configs, ...resolveReadyBotMcpConfigs(carried, bot.secrets).configs]
      },
      superoneHttpConfig: (superoneSessionId) => opts.superoneHttpConfig?.(superoneSessionId) ?? null,
      superoneStdioConfig: () => null,
    },
    prepareAntigravitySuperoneMcp: () => null,
    preDecidesPermission: () => false,
    pushBashOutput: noop,
    getUnsavedBuffer: () => null,
    mainThreadGuard: { noteTaskLifecycle: noop, noteParentCall: noop, clear: noop },
  }
}
