import log from '../logger'
import { trace } from '../agent/event-trace'
import { ensureShellPath } from '../shell-path'
import { resolveDesktopAntigravityLaunch } from '../harness/antigravity-launch'
import {
  assertExternalCliCompatible,
  assertExternalCliVersionCompatible,
  isHarnessNotReadyError,
} from '../harness/resolve-runtime'
import { listMcpConfigs } from '../mcp/mcp-config-service'
import { withBotMcpServers } from '../bots/bot-tools-scope'
import { getSuperoneMcpHttpConfig, getSuperoneMcpStdioConfig } from '../mcp/superone-mcp-stdio-state'
import {
  clearMainThreadSessionGuard,
  noteAcpTaskLifecycle,
  noteParentMainThreadCall,
} from '../mcp/main-thread-session-guard'
import { pushBashOutput } from '../bash-output-watcher'
import { decideAcpPermission } from './acp-permission-preapprove'
import { getUnsavedBuffer } from './acp-unsaved-buffer'
import { resolveAcpClientVersion } from './acp-client-info'
import { ensureAntigravityGlobalSuperoneMcpConfig, extractSuperoneSessionEnv } from './antigravity-mcp-config'
import type { AcpMcpSources } from '@superone/acp/acp-mcp'
import {
  createAcpRuntime,
  type AcpRuntime,
  type AcpRuntimeHost,
  type AcpRuntimeOptions,
} from '@superone/acp/acp-runtime'

// Arrow wrappers read each binding at call time, so module mocks and spies in
// tests reach the shared driver.
export const desktopAcpMcpSources: AcpMcpSources = {
  listConfigs: (cwd) => listMcpConfigs(cwd),
  withSessionServers: (configs, superoneSessionId, cwd) => withBotMcpServers(configs, superoneSessionId, cwd),
  superoneHttpConfig: (superoneSessionId) => getSuperoneMcpHttpConfig(superoneSessionId),
  superoneStdioConfig: (superoneSessionId) => getSuperoneMcpStdioConfig(superoneSessionId),
}

export const desktopAcpRuntimeHost: AcpRuntimeHost = {
  log,
  trace: (source, type, data, tag) => trace(source, type, data, tag),
  clientVersion: () => resolveAcpClientVersion(),
  ensurePath: () => ensureShellPath(),
  resolveGrokLaunch: async (launch) => {
    const { resolveDesktopGrokLaunch } = await import('../harness/grok-launch')
    return resolveDesktopGrokLaunch(launch)
  },
  resolveAntigravityLaunch: (launch) => resolveDesktopAntigravityLaunch(launch),
  assertCliCompatible: (harnessId, command) => assertExternalCliCompatible(harnessId, command),
  assertCliVersionCompatible: (harnessId, version) => assertExternalCliVersionCompatible(harnessId, version),
  isHarnessNotReadyError: (err) => isHarnessNotReadyError(err),
  mcp: desktopAcpMcpSources,
  prepareAntigravitySuperoneMcp: (superoneSessionId, geminiDir) => {
    const stdioConfig = getSuperoneMcpStdioConfig(superoneSessionId)
    if (!stdioConfig) return null
    if (!ensureAntigravityGlobalSuperoneMcpConfig(stdioConfig, undefined, undefined, geminiDir)) return null
    return extractSuperoneSessionEnv(stdioConfig)
  },
  preDecidesPermission: (params) => decideAcpPermission(params).kind !== 'prompt',
  pushBashOutput: (toolUseId, content, finished) => pushBashOutput(toolUseId, content, finished),
  getUnsavedBuffer: (absolutePath) => getUnsavedBuffer(absolutePath),
  mainThreadGuard: {
    noteTaskLifecycle: (superoneSessionId, event) => noteAcpTaskLifecycle(superoneSessionId, event),
    noteParentCall: (superoneSessionId, toolCallId, toolName) =>
      noteParentMainThreadCall(superoneSessionId, toolCallId, toolName),
    clear: (superoneSessionId) => clearMainThreadSessionGuard(superoneSessionId),
  },
}

export type DesktopAcpRuntimeOptions = Omit<AcpRuntimeOptions, 'host'>

/** The shared ACP driver bound to desktop's main-process services. */
export function createDesktopAcpRuntime(opts: DesktopAcpRuntimeOptions): Promise<AcpRuntime> {
  return createAcpRuntime({ ...opts, host: desktopAcpRuntimeHost })
}
