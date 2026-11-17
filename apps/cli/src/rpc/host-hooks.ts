import { listNodeLiveHarnessModels } from '../session/harness-model-catalog'
import type { HarnessManager } from '../session/harness-manager'
import type { ProviderStore } from '../provider/provider-store'
import type { RpcHostHooks } from '@superone/runtime/server'
import { isClaudeBinaryOverrideRunnable } from '../session/claude-turn-runner'
import { isCodexBinaryOverrideRunnable } from '../session/codex-turn-runner'
import { resolveCliReleaseVersion } from '../cli-release-version'
import { disableHarness, enableHarness } from '../session/harness-enable'
import { assertSessionHarnessRuntimeReady, probeHarnessReadiness } from '../session/harness-runtime-ready'
import { listHarnessModels } from '../provider/resolve-service'
import { resolveNodeOpenCodeProvider } from '../provider/opencode-provider'
import { loadNodeAgentSettings } from '@superone/runtime/settings'

/** CLI implementations of the host-specific RPC hooks. */
export function createCliRpcHostHooks(configPath?: string): RpcHostHooks {
  return {
    experimentalMeshEnabled: () => (configPath ? loadNodeAgentSettings(configPath).experimentalMeshEnabled === true : false),
    isCodexBinaryOverrideRunnable,
    isClaudeBinaryOverrideRunnable,
    resolveReleaseVersion: resolveCliReleaseVersion,
    listHarnessModels: (store, harness, apiProviderId, options) => harness === 'opencode'
      ? resolveNodeOpenCodeProvider(store as ProviderStore, apiProviderId)?.models ?? []
      : listHarnessModels(store as ProviderStore, harness, apiProviderId, options),
    listLiveHarnessModels: listNodeLiveHarnessModels,
    probeHarnessReadiness: (harnesses, id, providers) =>
      probeHarnessReadiness(harnesses, id, (providers as ProviderStore | null | undefined) ?? null),
    assertSessionHarnessRuntimeReady,
    enableHarness: (harnesses, input, providers) =>
      enableHarness(harnesses, input, (providers as ProviderStore | null | undefined) ?? null),
    disableHarness,
    forkHarnessResume: async ({ source, targetCwd, forkFromMessageId, ...opts }) => {
      const { forkNodeHarnessResume } = await import('../session/harness-fork')
      return forkNodeHarnessResume(
        source,
        targetCwd,
        {
          ...opts,
          harnesses: opts.harnesses as HarnessManager | undefined,
          providers: opts.providers as ProviderStore | undefined,
        },
        forkFromMessageId,
      )
    },
  }
}
