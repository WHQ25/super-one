import type { AcpRuntimeHost } from '../acp-runtime'

const noop = () => {}

/** A host with no agents installed, no MCP servers and silent logging, for driver tests. */
export function createTestAcpRuntimeHost(overrides: Partial<AcpRuntimeHost> = {}): AcpRuntimeHost {
  return {
    log: { debug: noop, info: noop, warn: noop, error: noop },
    trace: noop,
    clientVersion: () => '1.0.0',
    ensurePath: async () => {},
    resolveGrokLaunch: async () => null,
    resolveAntigravityLaunch: () => null,
    assertCliCompatible: noop,
    assertCliVersionCompatible: noop,
    isHarnessNotReadyError: () => false,
    mcp: {
      listConfigs: () => [],
      withSessionServers: (configs) => [...configs],
      superoneHttpConfig: () => null,
      superoneStdioConfig: () => null,
    },
    prepareAntigravitySuperoneMcp: () => null,
    preDecidesPermission: () => false,
    pushBashOutput: noop,
    getUnsavedBuffer: () => null,
    mainThreadGuard: { noteTaskLifecycle: noop, noteParentCall: noop, clear: noop },
    ...overrides,
  }
}
