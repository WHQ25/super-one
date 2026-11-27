import {
  CAPABILITY_IDS,
  type CapabilityId,
  type HostProbes,
  type MethodAuthorization,
  type OfferedCapability,
} from './capability-catalog'

const NOT_SERVED = new Set<CapabilityId>()

export function defaultHostProbes(): HostProbes {
  const proc = (globalThis as { process?: { platform?: string; env?: Record<string, string | undefined> } }).process
  const platform = proc?.platform ?? ''
  const display = platform === 'darwin' || platform === 'win32' || Boolean(proc?.env?.DISPLAY)
  return { display, xcode: false, adb: false, speechModels: [] }
}

export function deriveOfferedWithCases(
  lookupCases: (method: string) => MethodAuthorization[],
  input: {
    methods: readonly string[]
    inProcess?: boolean
    probes?: HostProbes
    disabled?: readonly string[]
  },
): OfferedCapability[] {
  const probes = input.probes ?? defaultHostProbes()
  const disabled = new Set(input.disabled ?? [])
  const served = new Set(input.methods)
  const inProcess = input.inProcess === true
  return CAPABILITY_IDS.map((id) => {
    if (disabled.has(id)) return { id, state: 'unavailable' as const, reason: 'disabled' }
    if (NOT_SERVED.has(id) && !hasServedMethod(lookupCases, id, served)) {
      return { id, state: 'unavailable' as const, reason: 'not served' }
    }
    const probe = probeBlock(id, probes)
    if (probe) {
      return {
        id,
        state: 'unavailable' as const,
        reason: probe,
        ...(id === 'ai.provider' ? { attributes: { models: [] as string[] } } : {}),
      }
    }
    const own = inProcess
      ? (served.size === 0 || hasServedMethod(lookupCases, id, served) || invocationOffered(id, true, probes))
      : hasServedMethod(lookupCases, id, served)
    if (!own) return { id, state: 'unavailable' as const, reason: 'not served' }
    const attributes = attributesFor(id, probes)
    return { id, state: 'available' as const, ...(attributes ? { attributes } : {}) }
  })
}

function hasServedMethod(
  lookupCases: (method: string) => MethodAuthorization[],
  id: CapabilityId,
  served: Set<string>,
): boolean {
  return [...served].some((method) => lookupCases(method).some((row) => row.capability === id))
}

function hasAiProvider(probes: HostProbes): boolean {
  return probes.speechModels.length > 0 || (probes.aiProviders?.length ?? 0) > 0
}

function invocationOffered(id: CapabilityId, inProcess: boolean, probes: HostProbes): boolean {
  if (!inProcess) return false
  if (id === 'browser' || id === 'computer') return probes.display
  if (id === 'device') return probes.xcode || probes.adb
  if (id === 'ai.provider') return hasAiProvider(probes)
  if (id === 'agent') return true
  return false
}

function probeBlock(id: CapabilityId, probes: HostProbes): string | null {
  if ((id === 'browser' || id === 'computer') && !probes.display) return 'no display'
  if (id === 'device' && !probes.xcode && !probes.adb) return 'no device runtime'
  if (id === 'ai.provider' && !hasAiProvider(probes)) return 'no ai provider'
  return null
}

function attributesFor(id: CapabilityId, probes: HostProbes): Record<string, unknown> | undefined {
  if (id === 'ai.provider' && hasAiProvider(probes)) {
    return {
      ...(probes.speechModels.length > 0 ? { models: [...probes.speechModels] } : {}),
      ...(probes.aiProviders && probes.aiProviders.length > 0 ? { providers: [...probes.aiProviders] } : {}),
    }
  }
  if (id === 'device') {
    const kinds = [...(probes.xcode ? ['ios-simulator'] : []), ...(probes.adb ? ['android'] : [])]
    return kinds.length > 0 ? { deviceKinds: kinds } : undefined
  }
  return undefined
}
