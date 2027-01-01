import { describe, expect, it } from 'vitest'
import { capabilityDefinition, methodCases } from '@superone/shared/environment/capability-registry'
import { SESSION_LIST_OPERATION_METHODS, SESSION_OPERATION_METHODS } from '@superone/shared/environment/session-operations'
import { createClaudeAccountMethods } from './rpc-claude-accounts'
import { AUTOMATION_RPC_METHODS, dispatchAutomationRpc } from './rpc-automations'
import { CODEX_RPC_METHODS, dispatchCodexRpc } from './rpc-codex'
import { dispatchRpc, SHARED_RPC_METHODS } from './rpc-dispatch'
import { RESOURCE_RPC_METHODS, dispatchResourceRpc } from './rpc-resources'
import { SESSION_PROVIDER_RPC_METHODS, dispatchSessionProviderRpc } from './rpc-session-providers'
import type { RpcContext } from './rpc-context'

const emptyClient = {
  clientSessionId: 'mesh-parity',
  scopes: [] as [],
  devicePublicKeyFingerprint: 'fp',
  devicePublicKeyPem: 'pem',
}

function host(): RpcContext {
  const port = {}
  return {
    client: emptyClient,
    identity: { environmentId: 'env-1', label: 'node', publicKeyFingerprint: 'fp' },
    idempotency: {
      payloadHash: () => 'h',
      runExclusive: <T>(_c: string, _o: string, _k: string, _h: string, execute: () => Promise<T>) => execute(),
    },
    leases: {},
    settingsConfigPath: '/tmp/none/config.json',
    hooks: {
      // Serve the methods the mesh setting gates too, so each one's scope is checked.
      experimentalMeshEnabled: () => true,
      isCodexBinaryOverrideRunnable: () => false,
      isClaudeBinaryOverrideRunnable: () => false,
      resolveReleaseVersion: () => '1.0.0',
      forkHarnessResume: () => undefined,
    },
    capabilities: { coldSessionResume: false, turnReattach: false, hostActionV1: false },
    startedAt: 0,
    idempotencyKey: 'k',
    projects: port,
    sessions: {
      servedOperations: new Set([...SESSION_OPERATION_METHODS, ...SESSION_LIST_OPERATION_METHODS]),
      requestCleanupConfirm: () => undefined,
      forkOnHost: () => undefined,
    },
    // A host with agent terminal tools serves `terminal.tool`.
    terminals: { toolHost: () => ({}) },
    harnesses: port,
    providers: port,
    workspaceFs: { atRoot: () => null },
    workspaceWatch: port,
    workspaceTailWatch: port,
    workspaceGit: port,
    collaboration: port,
    drafts: port,
    artifacts: port,
    mcpApps: port,
    miniApps: port,
    mesh: { roster: () => ({}), sync: () => ({}), deliverRemoval: () => ({}) },
    streams: {
      open: () => undefined,
      close: () => undefined,
      get: () => ({ setTopics: () => undefined, close: () => undefined }),
      push: () => undefined,
    },
  } as unknown as RpcContext
}

function payloadFor(method: string): unknown {
  if (method === 'topic.subscribe' || method === 'topic.catchUp' || method === 'topic.update') {
    return {
      subscriptionId: 'sub',
      afterSequence: '0',
      topics: [{ kind: 'session', environmentId: 'env-1', sessionId: 's1' }],
    }
  }
  return {}
}

async function denialMessage(method: string): Promise<string> {
  const payload = payloadFor(method)
  if (SHARED_RPC_METHODS.has(method)) {
    const result = await dispatchRpc(method, payload, host())
    return result.error?.message ?? ''
  }
  if (RESOURCE_RPC_METHODS.has(method)) {
    const result = await dispatchResourceRpc(method, payload, { client: emptyClient, projects: { get: () => null, touch: () => undefined } } as never)
    return result?.error?.message ?? ''
  }
  if (AUTOMATION_RPC_METHODS.has(method)) {
    const result = await dispatchAutomationRpc(method, payload, { client: emptyClient } as never)
    return (await result)?.error?.message ?? ''
  }
  if (SESSION_PROVIDER_RPC_METHODS.has(method)) {
    const result = dispatchSessionProviderRpc(method, payload, { client: emptyClient, sessionProviders: {} as never })
    return result?.error?.message ?? ''
  }
  if (CODEX_RPC_METHODS.has(method)) {
    const result = await dispatchCodexRpc(method, payload, { client: emptyClient, projects: { get: () => null }, codex: {} } as never)
    return result?.error?.message ?? ''
  }
  if (method === 'claude.listAccounts') {
    const api = createClaudeAccountMethods(async () => [], async () => undefined)
    const result = await api.dispatch(method, payload, { client: emptyClient })
    return result?.error?.message ?? ''
  }
  return ''
}

const METHODS = [
  ...SHARED_RPC_METHODS,
  ...RESOURCE_RPC_METHODS,
  ...AUTOMATION_RPC_METHODS,
  ...SESSION_PROVIDER_RPC_METHODS,
  ...CODEX_RPC_METHODS,
  'claude.listAccounts',
]

describe('legacy scope parity', () => {
  it('records the scope each shipped method requires today', async () => {
    const failures: string[] = []
    for (const method of METHODS) {
      const cases = methodCases(method, payloadFor(method))
      if (cases.length === 0) {
        failures.push(`${method}: unmapped`)
        continue
      }
      const legacy = cases[0]!.legacyScope
      let message = ''
      try {
        message = await denialMessage(method)
      } catch (error) {
        failures.push(`${method}: threw ${error instanceof Error ? error.message : String(error)}`)
        continue
      }
      if (legacy === null) {
        if (message.includes('missing scopes')) failures.push(`${method}: unexpected scope check ${message}`)
        continue
      }
      const prefix = 'missing scopes: '
      if (!message.startsWith(prefix)) {
        failures.push(`${method}: expected ${legacy}, got ${message || '(no error)'}`)
        continue
      }
      const listed = message.slice(prefix.length).split(', ')
      if (listed[0] !== legacy) failures.push(`${method}: first scope ${listed[0]} != ${legacy}`)
    }
    expect(failures).toEqual([])
  })

  it('keeps each recorded scope inside the capability it maps back to', () => {
    const failures: string[] = []
    for (const method of METHODS) {
      for (const row of methodCases(method)) {
        if (row.legacyScope === null) continue
        const def = capabilityDefinition(row.capability)
        if (!def?.legacyScopes.includes(row.legacyScope)) {
          failures.push(`${method} ${row.when ?? ''} ${row.legacyScope} not in ${row.capability}`)
        }
      }
    }
    expect(failures).toEqual([])
  })
})
