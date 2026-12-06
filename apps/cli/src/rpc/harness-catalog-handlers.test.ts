import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DEFAULT_NODE_AGENT_SETTINGS } from '@superone/runtime/settings'
import type { RemoteHarnessOption, RemoteSystemInfo } from '@superone/shared/agent-types'
import { HARNESS_LAUNCH_OPTIONS } from '@superone/shared/launch-options'
import { dispatchHarnessCatalogRpc, type HarnessCatalogRpcContext } from './harness-catalog-handlers'
import { CLI_EXTENSION_METHODS, dispatchRpc, type RpcContext } from './handlers'
import type { AuthenticatedClient } from '../auth/auth-service'
import type { ProjectRegistry } from '../workspace/project-registry'
import type { ProviderStore } from '../provider/provider-store'
import type { HarnessManager } from '../session/harness-manager'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function context(overrides: Omit<Partial<HarnessCatalogRpcContext>, 'client'> & { client?: Partial<AuthenticatedClient> } = {}): HarnessCatalogRpcContext {
  const projectDir = mkdtempSync(join(tmpdir(), 'hc-project-'))
  const homeDir = mkdtempSync(join(tmpdir(), 'hc-home-'))
  dirs.push(projectDir, homeDir)
  mkdirSync(join(projectDir, '.claude', 'skills', 'demo'), { recursive: true })
  writeFileSync(join(projectDir, '.claude', 'skills', 'demo', 'SKILL.md'), '---\ndescription: Demo skill\n---\n')
  mkdirSync(join(projectDir, '.claude', 'commands'), { recursive: true })
  writeFileSync(join(projectDir, '.claude', 'commands', 'lint.md'), '---\ndescription: Lint\n---\n')
  const { client, ...rest } = overrides
  return {
    client: { clientSessionId: 'c1', deviceId: 'd1', scopes: ['session:read'], pairedAt: 0, ...client } as AuthenticatedClient,
    projects: {
      get: (id: string) => id === 'p1' ? { projectId: 'p1', path: projectDir, name: 't', repoIdentity: null } : null,
      touch: () => {},
    } as unknown as ProjectRegistry,
    providers: { listBindings: () => [], getCredentialDecrypted: () => null, listCustomPlatforms: () => [] } as unknown as ProviderStore,
    harnesses: { readySessionHarnessIds: () => ['claude', 'codex', 'acp-grok'] } as unknown as HarnessManager,
    homeDir,
    probeModels: async (harnessId) => [
      { id: `${harnessId}-small`, name: 'Small', description: '' },
      { id: `${harnessId}-large`, name: 'Large', description: '' },
    ],
    agentSettings: () => ({ ...DEFAULT_NODE_AGENT_SETTINGS, claude: { ...DEFAULT_NODE_AGENT_SETTINGS.claude, defaultModel: 'claude-large' } }),
    ...rest,
  }
}

describe('phone composer catalogs on a node', () => {
  it('lists only the harnesses this node can start, in suggestion order', async () => {
    const res = await dispatchHarnessCatalogRpc('harness.options', {}, context())
    expect((res?.result as { options: RemoteHarnessOption[] }).options).toEqual([
      { key: 'claude', provider: 'claude', acpAgentId: null, label: 'Claude Code' },
      { key: 'codex', provider: 'codex', acpAgentId: null, label: 'Codex' },
      { key: 'acp-grok', provider: 'acp-grok', acpAgentId: 'grok-build', label: 'Grok' },
    ])
  })

  it('keeps a mesh grant to the harnesses it allows', async () => {
    const res = await dispatchHarnessCatalogRpc('harness.options', {}, context({ client: { mesh: true, meshHarnessAllow: ['codex'] } as Partial<AuthenticatedClient> }))
    expect((res?.result as { options: RemoteHarnessOption[] }).options.map((option) => option.provider)).toEqual(['codex'])
  })

  it('serves the node catalog with the node defaults', async () => {
    const res = await dispatchHarnessCatalogRpc('harness.systemInfo', { projectId: 'p1', harnessId: 'claude' }, context())
    expect(res?.error).toBeUndefined()
    const info = res?.result as RemoteSystemInfo
    expect(info.models?.map((model) => model.id)).toEqual(['claude-small', 'claude-large'])
    expect(info.defaults?.model).toBe('claude-large')
    expect(info.permissionModes).toEqual([...HARNESS_LAUNCH_OPTIONS.claude.permissionModes])
  })

  it('refuses a harness the node cannot start, rather than serving an empty catalog', async () => {
    const res = await dispatchHarnessCatalogRpc('harness.systemInfo', { projectId: 'p1', harnessId: 'cursor' }, context())
    expect(res?.error).toMatchObject({ code: 'failed_precondition', details: { unsupported: true, harnessId: 'cursor' } })
  })

  it('lists the project skills, agents and project commands', async () => {
    const res = await dispatchHarnessCatalogRpc('harness.projectResources', { projectId: 'p1', harnessId: 'claude' }, context())
    const resources = res?.result as { skills: Array<{ name: string }>; projectSlashCommands: Array<{ name: string }> }
    expect(resources.skills.map((skill) => skill.name)).toContain('demo')
    expect(resources.projectSlashCommands.map((command) => command.name)).toEqual(['lint'])
  })

  it('requires session read access', async () => {
    const res = await dispatchHarnessCatalogRpc('harness.options', {}, context({ client: { scopes: ['environment:read'] } }))
    expect(res?.error?.code).toBe('forbidden')
  })

  it('leaves other methods to the next dispatcher', async () => {
    expect(await dispatchHarnessCatalogRpc('harness.resources', {}, context())).toBeNull()
  })

  it('is served and advertised by the node dispatcher', async () => {
    const home = mkdtempSync(join(tmpdir(), 'hc-node-'))
    dirs.push(home)
    const { client, harnesses } = context()
    const res = await dispatchRpc('harness.options', {}, { client, harnesses, settingsConfigPath: join(home, 'config.json') } as unknown as RpcContext)
    expect((res.result as { options: RemoteHarnessOption[] }).options.map((option) => option.provider)).toEqual(['claude', 'codex', 'acp-grok'])
    for (const method of ['harness.options', 'harness.systemInfo', 'harness.projectResources']) expect(CLI_EXTENSION_METHODS.has(method)).toBe(true)
  })
})
