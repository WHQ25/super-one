import type { RemoteSystemInfo } from '@superone/shared/agent-types'
import type { EnvironmentRpcClient } from './environment-rpc-client'

/**
 * Full Control grants Agent, not access to provider administration. Use the
 * same scoped composer reads as a phone. The host filters harness.options
 * for this member, including grants restricted to a subset of harnesses.
 */
export async function meshDesktopCatalog(
  client: EnvironmentRpcClient,
  { projectId, harnessId, force }: { projectId: string; harnessId?: string; force?: boolean },
) {
  const { options } = await client.rpc<{ options: { provider: string }[] }>('harness.options')
  const available = new Set(options.map(option => option.provider))
  const wanted = harnessId ? [harnessId] : ['claude', 'codex', 'opencode']
  const result = await Promise.all(wanted.filter(id => available.has(id)).map(async id => {
    const input = { projectId, harnessId: id, force }
    const info = await client.rpc<RemoteSystemInfo>('harness.systemInfo', input)
    const models = info.models ?? []
    if (id === 'claude') {
      const project = await client.rpc<{ skills?: unknown[]; projectSlashCommands?: unknown[]; agents?: unknown[] }>(
        'harness.projectResources', input,
      )
      return [id, {
        models, account: info.account ?? {}, slashCommands: info.slashCommands ?? [],
        skills: project.skills ?? [], commands: project.projectSlashCommands ?? [],
        agents: project.agents ?? [], outputStyles: [],
      }] as const
    }
    if (id === 'opencode') return [id, { models, agents: info.agents ?? [], commands: info.slashCommands ?? [] }] as const
    return [id, { models, prompts: info.userSlashCommands ?? [] }] as const
  }))
  return Object.fromEntries(result)
}
