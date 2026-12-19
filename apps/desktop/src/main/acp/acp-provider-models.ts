import { antigravityAccountId } from '@superone/shared/antigravity-auth'
import type { AcpAgentConfigCatalog } from '@superone/shared/agent-types'
import { buildAntigravityGeminiProviderConfig, resolveChatService } from '../providers/resolver'

export function resolveAntigravityProbeLaunch(agentId: string, apiProviderId?: string | null) {
  if (agentId !== 'antigravity' || !apiProviderId) return {}
  const accountId = antigravityAccountId(apiProviderId) ?? undefined
  if (accountId) return { accountId }
  const geminiApiProvider = buildAntigravityGeminiProviderConfig(
    resolveChatService('antigravity', apiProviderId),
  )
  return geminiApiProvider ? { geminiApiProvider } : {}
}

export function buildCatalogFromGeminiProvider(
  prev: AcpAgentConfigCatalog | undefined,
  providerModels: Array<{ id: string; name?: string }>,
): AcpAgentConfigCatalog {
  const models = providerModels
    .map((m) => ({ id: m.id.trim(), name: m.name?.trim() || m.id.trim() }))
    .filter((m) => m.id.length > 0)
  const allowedIds = new Set(models.map((m) => m.id))
  const selectedModelId = prev?.selectedModelId && allowedIds.has(prev.selectedModelId)
    ? prev.selectedModelId
    : (models[0]?.id ?? null)
  const modelOption = {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select' as const,
    currentValue: selectedModelId ?? '',
    options: models.map((m) => ({ value: m.id, name: m.name })),
  }
  const nonModelOptions = (prev?.configOptions ?? []).filter(
    (opt) => opt.category !== 'model' && opt.id !== 'model',
  )
  return {
    configOptions: [modelOption, ...nonModelOptions],
    extraModels: undefined,
    selectedModelId,
    modelConfigId: 'model',
    extraModes: prev?.extraModes,
    selectedModeId: prev?.selectedModeId ?? null,
    modeConfigId: prev?.modeConfigId ?? null,
    slashCommands: prev?.slashCommands,
    updatedAt: new Date().toISOString(),
  }
}
