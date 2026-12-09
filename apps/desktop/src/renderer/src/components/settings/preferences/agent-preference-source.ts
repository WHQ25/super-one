import { useMemo } from 'react'
import type { AppSettings, AppSettingsPatch, SandboxCapability, SandboxProbeResult } from '@superone/shared/agent-types'
import { nodeAgentPreference, nodeAgentSettingsPatch } from '@superone/shared/environment/settings-rpc'
import { applyNodeAgentSettings, invalidateDefaultPermissionModeCache } from '@/stores/chat'
import { useSettingsStore } from '@/stores/settings'

type AgentPreference = AppSettings['agentPreference']

/**
 * Where a preferences page reads and writes session defaults: this desktop's
 * settings, or the node the settings target points at. Both speak the
 * `agentPreference` shape, so a page renders the same rows for either and
 * never falls back from one to the other.
 */
export interface AgentPreferenceSource {
  /** The node these settings live on; null for this desktop. */
  connectionId: string | null
  load(): Promise<AgentPreference>
  /** Writes `patch` and resolves with the stored preferences. A node stores Claude and Codex defaults only. */
  save(patch: NonNullable<AppSettingsPatch['agentPreference']>): Promise<AgentPreference>
  /** The node's sandbox capability and dependency probe; null on this desktop, which keeps its own in the app store. */
  probeSandbox(): Promise<{ capability: SandboxCapability; probe: SandboxProbeResult } | null>
}

/**
 * One read per node at a time. A page and its sections load together, so they
 * share the answer: one cannot show a failure the other never saw.
 */
const nodeReads = new Map<string, Promise<AgentPreference>>()

function readNodePreference(connectionId: string): Promise<AgentPreference> {
  const inflight = nodeReads.get(connectionId)
  if (inflight) return inflight
  const read = window.environment.getRemoteAgentSettings(connectionId)
    .then((settings) => {
      applyNodeAgentSettings(connectionId, settings)
      return nodeAgentPreference(settings)
    })
    .finally(() => { nodeReads.delete(connectionId) })
  nodeReads.set(connectionId, read)
  return read
}

export function agentPreferenceSource(connectionId: string | null): AgentPreferenceSource {
  if (!connectionId) {
    return {
      connectionId: null,
      load: async () => (await window.app.getAppSettings()).agentPreference,
      save: async (patch) => (await window.app.saveAppSettings({ agentPreference: patch })).agentPreference,
      probeSandbox: async () => null,
    }
  }
  return {
    connectionId,
    load: () => readNodePreference(connectionId),
    save: async (patch) => {
      const settings = await window.environment.patchRemoteAgentSettings(connectionId, nodeAgentSettingsPatch(patch))
      applyNodeAgentSettings(connectionId, settings)
      return nodeAgentPreference(settings)
    },
    probeSandbox: async () => {
      const result = await window.environment.probeRemoteSandbox(connectionId)
      return { capability: result.capability, probe: result.probe }
    },
  }
}

/** The source for the current settings target. */
export function useAgentPreferenceSource(): AgentPreferenceSource {
  const providerScope = useSettingsStore((s) => s.providerScope)
  const connectionId = providerScope === 'local' ? null : providerScope
  return useMemo(() => agentPreferenceSource(connectionId), [connectionId])
}

/** Refresh the draft defaults a save changed: this desktop's cache, or nothing — a node save already re-seeded its drafts. */
export function afterLocalSave(source: AgentPreferenceSource, invalidate: () => Promise<void> = invalidateDefaultPermissionModeCache): Promise<void> {
  return source.connectionId ? Promise.resolve() : invalidate()
}
