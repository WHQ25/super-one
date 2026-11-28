/**
 * What a harness's launch settings are checked against on this desktop, and
 * the confirm-card editor built from it. Used by every card that lets the user
 * pick a model, effort, options and permission mode for an agent it saves.
 */

import type { AgentProfileConfirmEditor, AgentProfileDraft, HarnessId } from '@superone/shared/agent-types'
import type { AgentProfileCatalog } from '@superone/shared/agent-launch-defaults'
import type { AgentProfileListChoice } from '@superone/shared/agent-launch-options'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { isAcpProtocolHarness } from '@superone/shared/acp-brand'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import log from '../logger'
import { listSessionAgentProfiles, profileResources, resolveAcpAgentId } from './agent-profiles'
import { getSessionProvider } from './session-provider-repo'
import type { SessionProvider } from './types'

export function harnessDisplayName(harnessId: HarnessId): string {
  return HARNESS_CAPABILITIES[harnessId]?.displayName ?? harnessId
}

/** dsh presets come from its runtime, not the resource cache; undefined when it cannot list them now. */
async function deepseekPresetChoices(): Promise<AgentProfileListChoice[] | undefined> {
  try {
    const { getDeepseekRuntime } = await import('../deepseek/deepseek-runtime-host')
    const { listDeepseekPresets } = await import('@superone/deepseek/presets')
    const presets = await listDeepseekPresets((await getDeepseekRuntime()).context)
    return presets.filter((preset) => !preset.broken).map((preset) => ({ value: preset.id, label: preset.name || preset.id }))
  } catch (err) {
    log.warn('[launch-catalog] deepseek presets unavailable: %s', err instanceof Error ? err.message : String(err))
    return undefined
  }
}

/** Everything launches on this provider row are checked against, harness-wide lists included. */
export async function providerLaunchCatalog(row: SessionProvider): Promise<AgentProfileCatalog> {
  const agentPreset = row.harnessId === 'dsh' ? await deepseekPresetChoices() : undefined
  return profileResources(row, {
    acpAgentId: isAcpProtocolHarness(row.harnessId) ? resolveAcpAgentId(row) : null,
    ...(agentPreset ? { lists: { agentPreset } } : {}),
  }).catalog
}

/** The harness's built-in row's catalog; empty when the harness has no row here. */
export async function harnessLaunchCatalog(harnessId: HarnessId, acpAgentId?: string | null): Promise<AgentProfileCatalog> {
  const row = getSessionProvider(baseSessionProviderId(harnessId, acpAgentId))
  return row ? providerLaunchCatalog(row) : { models: [] }
}

/** What a confirm card edits: the proposal as raw values, and the harness controls' catalog. */
export function launchConfirmEditor(harnessId: HarnessId, draft: AgentProfileDraft, catalog: AgentProfileCatalog): AgentProfileConfirmEditor {
  const agent = listSessionAgentProfiles().find((profile) => profile.id === baseSessionProviderId(harnessId))
  return {
    draft,
    ...(agent ? { agent } : {}),
    // Only what option rows read: the full catalog would ride every relay copy of the request.
    catalog: {
      models: catalog.models.map(({ id, supportedEffortLevels, supportedReasoningEfforts, defaultReasoningEffort, serviceTiers, contextWindows, parameters }) => ({
        id,
        ...((supportedEffortLevels ?? supportedReasoningEfforts?.map((effort) => effort.value)) ? { supportedEffortLevels: supportedEffortLevels ?? supportedReasoningEfforts!.map((effort) => effort.value) } : {}),
        ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
        ...(serviceTiers ? { serviceTiers } : {}),
        ...(contextWindows ? { contextWindows } : {}),
        ...(parameters ? { parameters } : {}),
      })),
      ...(catalog.host ? { host: catalog.host } : {}),
      ...(catalog.efforts ? { efforts: catalog.efforts } : {}),
    },
  }
}
