import type { AgentProfileConfirmEditor, AgentProfileDraft, HarnessId, SessionAgentProfile } from '@superone/shared/agent-types'
import type { AgentProfileCatalog } from '@superone/shared/agent-launch-defaults'
import type { BotSpec } from '@superone/shared/bot'
import { isEnvironment } from '@superone/shared/environment/client-view'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import { harnessLaunchCatalog, launchConfirmEditor } from '../session/launch-catalog'

export function remoteProfileCatalog(profile: SessionAgentProfile): AgentProfileCatalog {
  return {
    models: profile.models.map((model) => ({
      id: model.id,
      ...(model.supportedEffortLevels ? { supportedEffortLevels: model.supportedEffortLevels } : {}),
      ...(model.supportedReasoningEfforts ? { supportedReasoningEfforts: model.supportedReasoningEfforts } : {}),
      ...(model.serviceTiers ? { serviceTiers: model.serviceTiers } : {}),
    })),
    ...(profile.efforts.length ? { efforts: profile.efforts } : {}),
  }
}

function findRemoteProfile(profiles: readonly SessionAgentProfile[], harnessId: HarnessId, acpAgentId?: string | null): SessionAgentProfile | undefined {
  const targetId = baseSessionProviderId(harnessId, acpAgentId)
  return profiles.find((profile) => profile.id === targetId)
    ?? profiles.find((profile) => profile.harnessId === harnessId && (!acpAgentId || profile.acpAgentId === acpAgentId))
}

export async function listKnownEnvironments() {
  try {
    const { remotePort } = await import('../session/collaboration-remote')
    return await (await remotePort()).listEnvironments()
  } catch {
    return []
  }
}

export type ResolvedCatalog =
  | { ok: true; catalog: AgentProfileCatalog; editor: AgentProfileConfirmEditor; validateCatalog: boolean; environmentLabel?: string }
  | { ok: false; error: string }

export async function resolveCatalogAndEditor(
  spec: BotSpec,
  draft: AgentProfileDraft,
  knownEnvs?: Awaited<ReturnType<typeof listKnownEnvironments>>,
): Promise<ResolvedCatalog> {
  if (spec.computer.kind === 'host') {
    const catalog = await harnessLaunchCatalog(spec.runtime.harnessId, spec.runtime.acpAgentId)
    return {
      ok: true,
      catalog,
      editor: launchConfirmEditor(spec.runtime.harnessId, draft, catalog),
      validateCatalog: true,
    }
  }
  if (spec.computer.kind === 'sandbox') {
    const catalog: AgentProfileCatalog = { models: [] }
    return { ok: true, catalog, editor: { draft, catalog }, validateCatalog: false }
  }
  const envs = knownEnvs ?? await listKnownEnvironments()
  const environmentId = spec.computer.environmentId
  const env = envs.find((item) => isEnvironment(item, environmentId))
  if (!env) {
    return { ok: false, error: `Unknown environment ${environmentId}. Use an id from session_collab_list_agents → environments[], or local.` }
  }
  if (!env.connected) {
    const catalog: AgentProfileCatalog = { models: [] }
    return { ok: true, catalog, editor: { draft, catalog }, validateCatalog: false, environmentLabel: env.label }
  }
  const { remoteAgentProfiles } = await import('../session/collaboration-remote')
  const remote = await remoteAgentProfiles(environmentId).catch(() => ({ supported: false as const }))
  const profileHarnesses = remote.supported ? [...new Set(remote.profiles.map((profile) => profile.harnessId))] : []
  const advertised = env.harnessIds.length ? env.harnessIds : profileHarnesses
  if (advertised.length > 0 && !advertised.includes(spec.runtime.harnessId) && !profileHarnesses.includes(spec.runtime.harnessId)) {
    return {
      ok: false,
      error: `Harness "${spec.runtime.harnessId}" is not available on ${env.label}. Available harnesses: ${advertised.join(', ')}.`,
    }
  }
  if (remote.supported) {
    const profile = findRemoteProfile(remote.profiles, spec.runtime.harnessId, spec.runtime.acpAgentId)
    if (profile) {
      const catalog = remoteProfileCatalog(profile)
      return {
        ok: true,
        catalog,
        editor: { draft, agent: profile, catalog },
        validateCatalog: true,
        environmentLabel: env.label,
      }
    }
    if (remote.profiles.length > 0) {
      const available = [...new Set([...env.harnessIds, ...profileHarnesses])]
      return {
        ok: false,
        error: `Harness "${spec.runtime.harnessId}" is not available on ${env.label}. Available harnesses: ${available.join(', ') || 'none'}.`,
      }
    }
  }
  const catalog: AgentProfileCatalog = { models: [] }
  return { ok: true, catalog, editor: { draft, catalog }, validateCatalog: false, environmentLabel: env.label }
}
