/**
 * The decision model the user has configured in Settings → Providers: a key on
 * a platform that speaks a decision wire, with at least one model enabled.
 */

import { getBinding, listCredentials } from '../providers/credential-store'
import { listServiceModels, resolveService } from '../providers/resolver'
import type { DecisionModelConfig } from './model'
import { isDecisionProtocol } from './wires'

export interface DecisionProvider extends DecisionModelConfig {
  credentialId: string
}

function forCredential(credentialId: string | undefined, savedModelId?: string): DecisionProvider | null {
  const service = resolveService('decision', { credentialId })
  if (!service?.apiKey) return null
  const models = listServiceModels('decision', service.credentialId)
  const modelId = models.some((m) => m.id === savedModelId) ? savedModelId : models[0]?.id
  if (!modelId) return null
  // A key can enable decision models on more than one endpoint; the model says which one answers.
  const routed = resolveService('decision', { credentialId: service.credentialId, modelId }) ?? service
  if (!isDecisionProtocol(routed.protocol)) return null
  return {
    credentialId: routed.credentialId,
    protocol: routed.protocol,
    apiKey: routed.apiKey,
    baseURL: routed.baseUrl || undefined,
    modelId,
  }
}

/**
 * The bound provider with its saved model, else the first key that can serve
 * one — the same default the settings row shows when nothing is bound.
 */
export function resolveDecisionProvider(): DecisionProvider | null {
  const binding = getBinding('decision')
  const bound = forCredential(binding?.credentialId, binding?.config?.modelId)
  if (bound) return bound
  for (const credential of listCredentials()) {
    const provider = forCredential(credential.id)
    if (provider) return provider
  }
  return null
}
