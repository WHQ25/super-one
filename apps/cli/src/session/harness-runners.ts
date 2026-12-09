import type { HarnessCatalogReader } from '@superone/runtime/harness'
import { resolveProductionAcpLaunch } from './acp-launch'
import { acpAgentIdForHarness, isAcpProtocolHarness } from '@superone/shared/acp-brand'
import type { HarnessId } from '@superone/shared/session-types'
import { NODE_HARNESS_DEFINITIONS } from '@superone/shared/environment/harness-installation'
import { createSimulatedTurnRunner, type TurnRunner } from '@superone/runtime/session'
import { createAcpTurnRunner, createSimulatedAcpTurnRunner } from '@superone/acp'
import { resolveCliReleaseVersion } from '../cli-release-version'
import {
  createOpenCodeTurnRunner,
  createManagedOpenCodeTurnRunner,
  createSimulatedOpenCodeTurnRunner,
} from '@superone/opencode'
import { resolveOpenCodeLaunch } from '@superone/opencode/launch'
import type { ProviderStore } from '../provider/provider-store'
import { resolveNodeOpenCodeProvider } from '../provider/opencode-provider'
import { join } from 'node:path'
import {
  createCursorTurnRunner,
  createSimulatedCursorTurnRunner,
} from '@superone/cursor'
import {
  botCarriedMcpServersCore,
  prependBotCliPath,
  resolveReadyBotMcpConfigs,
} from '@superone/runtime/fs/bot-tools'

/**
 * Phase 4 harness runners. Real provider CLIs may be absent in CI; each harness
 * has a contract-compatible simulated runner so local/remote gateway parity
 * tests exercise the same Session/event surface.
 *
 * Production multi-dispatch (createProductionTurnRunner) uses real Claude/Codex
 * cores; ACP/OpenCode/Cursor use @superone/* packages (simulated until real clients).
 */
export function createHarnessRunner(harnessId: HarnessId, opts?: { delayMs?: number }): TurnRunner {
  const delayMs = opts?.delayMs ?? 15
  switch (harnessId) {
    case 'codex':
      return createSimulatedTurnRunner({
        delayMs,
        chunks: ['[codex] ', 'done'],
      })
    case 'claude':
      return createSimulatedTurnRunner({
        delayMs,
        chunks: ['[claude] ', 'done'],
      })
    case 'acp-grok':
    case 'acp-antigravity':
      return createSimulatedAcpTurnRunner({ delayMs, chunks: [`[${harnessId}] `, 'done'] })
    case 'opencode':
      return createSimulatedOpenCodeTurnRunner({ delayMs })
    case 'cursor':
      return createSimulatedCursorTurnRunner({ delayMs })
    case 'dsh':
      return createSimulatedTurnRunner({
        delayMs,
        chunks: ['[dsh] ', 'done'],
      })
    default: {
      const _exhaustive: never = harnessId
      throw new Error(`unsupported harness: ${_exhaustive}`)
    }
  }
}

export function createMultiHarnessRouter(
  defaultHarness: HarnessId = 'codex',
): TurnRunner {
  return async (input) => {
    const harness = (input.session.harnessId as HarnessId) || defaultHarness
    const runner = createHarnessRunner(harness)
    return runner(input)
  }
}

/**
 * Production multi-dispatch for ACP / OpenCode node adapters.
 * Real process when SUPERONE_ACP_BINARY / SUPERONE_OPENCODE_BINARY (or opts) set;
 * simulated **only** when `allowSimulatedFallback: true` (tests / CI overlay).
 * Production must pass false or omit — never silently simulate.
 */
export { resolveProductionAcpLaunch } from './acp-launch'

export function createAcpOpenCodeProductionRouter(opts?: {
  allowSimulatedFallback?: boolean
  resolveProjectPath?: (projectId: string) => string | null
  acpBinaryPath?: string | null
  acpArgs?: string[]
  acpAgentId?: string
  harnesses?: HarnessCatalogReader | null
  /** ACP clientInfo.version. Defaults to the CLI release version. */
  clientVersion?: string
  openCodeBinaryPath?: string | null
  providers?: ProviderStore
  nodeHome?: string
  env?: Record<string, string>
  /** SuperOne Host Action MCP for ACP session/new. */
  getAcpMcpServers?: (sessionId: string) => unknown[] | null
  getOpenCodeSuperoneMcp?: (
    sessionId: string,
  ) => { url: string; headers: Record<string, string> } | null
  resolveBotTools?: (sessionId: string) => { botId: string; botHome: string; secrets: (name: string) => string | null } | null
}): TurnRunner {
  // Opt-in only. `undefined` and `false` both fail closed without a real binary.
  const allowSim = opts?.allowSimulatedFallback === true
  const managed = createManagedOpenCodeTurnRunner(opts?.resolveProjectPath ?? (() => null), {
    resolveLaunch: input => {
      const launch = resolveOpenCodeLaunch({ binaryPath: opts?.openCodeBinaryPath, harnesses: opts?.harnesses })
      const provider = resolveNodeOpenCodeProvider(opts?.providers, input.apiProviderId ?? input.session.apiProviderId, opts?.env)
      if (provider && launch.serverUrl) throw new Error('Node provider credentials require a node-owned OpenCode service')
      const botScope = opts?.resolveBotTools?.(input.session.sessionId) ?? null
      const mergedEnv = prependBotCliPath(botScope?.botHome, { ...opts?.env, ...provider?.env })
      const env = Object.fromEntries(Object.entries(mergedEnv).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      return { ...launch, env, ...(provider ? { mapModel: provider.mapModel, providerModels: provider.models } : {}) }
    },
    getSuperoneMcp: opts?.getOpenCodeSuperoneMcp,
    ...(opts?.nodeHome ? { serviceHome: join(opts.nodeHome, 'opencode-services') } : {}),
  })
  const runner: TurnRunner = async (input) => {
    const harnessId = input.session.harnessId || 'codex'
    if (isAcpProtocolHarness(harnessId) || harnessId === 'acp') {
      const acpLaunch = resolveProductionAcpLaunch({
        harnessId,
        harnesses: opts?.harnesses,
        acpBinaryPath: opts?.acpBinaryPath,
      })
      const pinnedAgent = isAcpProtocolHarness(harnessId) ? acpAgentIdForHarness(harnessId) : undefined
      const acp = createAcpTurnRunner({
        allowSimulatedFallback: allowSim,
        resolveProjectPath: opts?.resolveProjectPath,
        binaryPath: acpLaunch.binaryPath,
        args: opts?.acpArgs ?? acpLaunch.args,
        agentId: opts?.acpAgentId ?? pinnedAgent ?? acpLaunch.agentId,
        clientVersion: opts?.clientVersion ?? resolveCliReleaseVersion(),
        getMcpServers: (sessionId) => {
          const base = opts?.getAcpMcpServers ? (opts.getAcpMcpServers(sessionId) ?? []) : []
          const botScope = opts?.resolveBotTools?.(sessionId)
          if (!botScope || (harnessId !== 'acp-grok' && harnessId !== 'acp-antigravity')) return base
          const carried = botCarriedMcpServersCore(botScope.botHome, harnessId)
          if (!carried.length) return base
          const resolved = resolveReadyBotMcpConfigs(carried, botScope.secrets).configs
          const botEntries = resolved.map((s) =>
            s.type === 'http' || s.type === 'sse'
              ? {
                  type: s.type,
                  name: s.name,
                  url: s.url ?? '',
                  headers: s.headers ? Object.entries(s.headers).map(([name, value]) => ({ name, value })) : [],
                }
              : {
                  name: s.name,
                  command: s.command ?? '',
                  args: s.args ?? [],
                  env: s.env ? Object.entries(s.env).map(([name, value]) => ({ name, value })) : [],
                },
          )
          return [...base, ...botEntries]
        },
      })
      return acp(input)
    }
    if (harnessId === 'opencode' && !allowSim) return managed(input)
    if (harnessId === 'opencode') return createOpenCodeTurnRunner({
      allowSimulatedFallback: allowSim, resolveProjectPath: opts?.resolveProjectPath,
      ...resolveOpenCodeLaunch({ binaryPath: opts?.openCodeBinaryPath, harnesses: opts?.harnesses }),
      getSuperoneMcp: opts?.getOpenCodeSuperoneMcp,
    })(input)
    throw new Error(`createAcpOpenCodeProductionRouter: unexpected harness ${harnessId}`)
  }
  runner.callOperation = (session, method, input, host) => managed.callOperation!(session, method, input, host)
  runner.servedOperations = managed.servedOperations
  runner.steer = managed.steer
  runner.interruptSession = managed.interruptSession
  runner.disposeSession = managed.disposeSession
  runner.disposeAll = managed.disposeAll
  runner.listActiveRuntimes = managed.listActiveRuntimes
  return runner
}

export const PHASE4_HARNESS_IDS: HarnessId[] = [
  ...new Set(NODE_HARNESS_DEFINITIONS.map(({ sessionHarnessId }) => sessionHarnessId)),
]

export const PHASE4_ADVERTISED_HARNESS_IDS: readonly string[] = PHASE4_HARNESS_IDS

// Re-export for production turn runner wiring.
export { createCursorTurnRunner }
