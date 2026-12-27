import { isClaudeAccountProvider } from '@superone/shared/agent-types'
import { isCodexAccountProvider } from '@superone/shared/codex-accounts'
import { isAntigravityAccountProvider } from '@superone/shared/antigravity-auth'
import type { HarnessId, ProviderModelEnv } from '@superone/shared/agent-types'
import {
  CONSUMER_IDS,
  effectiveEndpoints,
  enabledEndpointModels,
  endpointServes,
  findPlan,
  findPlatform,
  mergeEndpoint,
  selectEndpoint,
  type CapabilityTask,
  type ConsumerBinding,
  type ConsumerId,
  type Credential,
  type Platform,
  type ServiceEndpoint,
} from '@superone/shared/platform-registry'

export interface ProviderResolveOptions {
  experimentalClaudeOpenAiChatEnabled?: boolean
}

const HARNESS_CONSUMERS: Partial<Record<HarnessId, ConsumerId>> = {
  claude: 'chat:claude',
  codex: 'chat:codex',
  'acp-antigravity': 'chat:antigravity',
  dsh: 'chat:dsh',
}

export function consumerForHarness(harness: HarnessId): ConsumerId | null {
  return HARNESS_CONSUMERS[harness] ?? null
}

export function harnessAutoSelectsFirstCredential(harness: HarnessId): boolean {
  return consumerForHarness(harness) === 'chat:dsh'
}

export interface EffectiveService {
  credential: Credential
  platform: Platform
  planId: string
  endpointId: string
  brand: string
  baseUrl: string
  modelMapping: ProviderModelEnv
  extraEnv: Record<string, string>
  endpoints: ServiceEndpoint[]
}

/** Credentials whose plan/key can serve the given consumer (i.e. has a matching endpoint). */
export function credentialsForConsumer(
  platforms: Platform[],
  credentials: Credential[],
  consumer: ConsumerId | null,
  options?: ProviderResolveOptions,
): Credential[] {
  if (!consumer) return []
  return credentials.filter((c) => {
    const platform = findPlatform(platforms, c.platformId)
    const plan = findPlan(platform, c.planId)
    if (!platform || !plan) return false
    const endpoints = effectiveEndpoints(platform, plan, c)
    return !!selectEndpoint(plan, consumer, undefined, c, endpoints, options)
  })
}

/**
 * Renderer mirror of the main-process resolver's selection logic (no secrets).
 * sessionCredentialId (an explicit in-chat switch) wins over the global binding; a stale id falls back.
 */
export function resolveEffective(
  platforms: Platform[],
  credentials: Credential[],
  bindings: ConsumerBinding[],
  consumer: ConsumerId | null,
  sessionCredentialId?: string | null,
  options?: ProviderResolveOptions,
): EffectiveService | null {
  if (!consumer) return null
  if (isCodexAccountProvider(sessionCredentialId) || isClaudeAccountProvider(sessionCredentialId) || isAntigravityAccountProvider(sessionCredentialId)) return null
  const binding = bindings.find((b) => b.consumer === consumer)
  const pick = (id: string | null | undefined): Credential | undefined =>
    id ? credentials.find((c) => c.id === id) : undefined
  const cred = pick(sessionCredentialId) ?? pick(binding?.credentialId)
  if (!cred) return null
  const platform = findPlatform(platforms, cred.platformId)
  const plan = findPlan(platform, cred.planId)
  if (!platform || !plan) return null
  const usingBound = cred.id === binding?.credentialId
  const endpoints = effectiveEndpoints(platform, plan, cred)
  const selected = selectEndpoint(
    plan,
    consumer,
    usingBound ? binding?.endpointId : undefined,
    cred,
    endpoints,
    options,
  )
  if (!selected) return null
  const { endpoint } = selected
  const merged = mergeEndpoint(endpoint, cred.overrides?.[endpoint.id], usingBound ? binding?.config : undefined)
  return {
    credential: cred,
    platform,
    planId: plan.id,
    endpointId: endpoint.id,
    brand: platform.brand,
    baseUrl: merged.baseUrl || plan.baseUrl,
    modelMapping: merged.modelMapping,
    extraEnv: merged.extraEnv,
    endpoints,
  }
}

/** Credential id currently selected after applying a session override and global binding. */
export function resolveEffectiveProviderId(
  platforms: Platform[],
  credentials: Credential[],
  bindings: ConsumerBinding[],
  consumer: ConsumerId | null,
  sessionCredentialId?: string | null,
  options?: ProviderResolveOptions,
): string | null {
  if (!consumer) return null
  if (sessionCredentialId) {
    const isAccount = isCodexAccountProvider(sessionCredentialId)
      || isClaudeAccountProvider(sessionCredentialId)
      || isAntigravityAccountProvider(sessionCredentialId)
    if (isAccount) return sessionCredentialId
    if (!credentials.some((c) => c.id === sessionCredentialId)) return sessionCredentialId
  }
  return resolveEffective(
    platforms,
    credentials,
    bindings,
    consumer,
    sessionCredentialId,
    options,
  )?.credential.id ?? null
}

export function brandOfCredential(platforms: Platform[], credential: Credential): string | null {
  return findPlatform(platforms, credential.platformId)?.brand ?? null
}

/**
 * Display identity of a credential's platform for provider pickers: brand key (icon lookup),
 * platform name (label / icon-less fallback) and, for custom platforms, the site favicon.
 * Custom platforms have no `BRANDS` entry, so `icon` is the only mark they can render.
 */
export function providerDisplayForCredential(
  platforms: Platform[],
  credential: Credential,
): { brand: string | null; name: string; icon?: string } {
  const platform = findPlatform(platforms, credential.platformId)
  return { brand: platform?.brand ?? null, name: platform?.name ?? credential.name, icon: platform?.icon }
}

export interface ServiceModelGroup {
  credential: Credential
  models: Array<{ id: string; name: string }>
}

export type SpeechModelGroup = ServiceModelGroup

export function serviceModelGroups(platforms: Platform[], credentials: Credential[], task: CapabilityTask): ServiceModelGroup[] {
  const groups: ServiceModelGroup[] = []
  for (const credential of credentials) {
    const platform = findPlatform(platforms, credential.platformId)
    const plan = findPlan(platform, credential.planId)
    if (!platform || !plan) continue
    const seen = new Set<string>()
    const models: ServiceModelGroup['models'] = []
    for (const endpoint of effectiveEndpoints(platform, plan, credential)) {
      if (endpoint.disabled || !endpointServes(endpoint, task)) continue
      for (const model of enabledEndpointModels(endpoint, task, credential)) {
        if (seen.has(model.id)) continue
        seen.add(model.id)
        models.push({ id: model.id, name: model.name?.trim() || model.id })
      }
    }
    if (models.length > 0) groups.push({ credential, models })
  }
  return groups
}

/** Enabled TTS models for each credential, in registry order. Accounts with none are omitted. */
export function speechModelGroups(platforms: Platform[], credentials: Credential[]): SpeechModelGroup[] {
  return serviceModelGroups(platforms, credentials, 'tts')
}

export function decisionModelGroups(platforms: Platform[], credentials: Credential[]): ServiceModelGroup[] {
  return serviceModelGroups(platforms, credentials, 'decision')
}

/**
 * Model the speech binding will use. A missing or disabled id falls back to that
 * account's first enabled speech model. No binding means auto.
 */
export function selectedSpeechModel(
  groups: SpeechModelGroup[],
  binding: ConsumerBinding | undefined,
): { credential: Credential; modelId: string; modelName: string } | null {
  if (!binding) return null
  const group = groups.find((item) => item.credential.id === binding.credentialId)
  const model = group?.models.find((item) => item.id === binding.config?.modelId) ?? group?.models[0]
  if (!group || !model) return null
  return { credential: group.credential, modelId: model.id, modelName: model.name }
}

/** Consumers this platform can serve (has at least one matching endpoint across its plans). */
export function platformConsumers(platform: Platform): ConsumerId[] {
  return CONSUMER_IDS.filter((consumer) => platform.plans.some((plan) => !!selectEndpoint(plan, consumer)))
}

/** Group platforms by brand for the settings list (stable insertion order). */
export function platformsByBrand(platforms: Platform[]): Array<{ brand: string; platforms: Platform[] }> {
  const groups = new Map<string, Platform[]>()
  for (const p of platforms) {
    const list = groups.get(p.brand) ?? []
    list.push(p)
    groups.set(p.brand, list)
  }
  return [...groups.entries()].map(([brand, ps]) => ({ brand, platforms: ps }))
}
