import type { AuthScope } from './auth'

export const CAPABILITY_IDS = [
  'agent',
  'browser',
  'computer',
  'device',
  'ai.provider',
  'access',
] as const

export type CapabilityId = (typeof CAPABILITY_IDS)[number]

export type CapabilityShape = 'rpc' | 'topic' | 'invocation' | 'transfer' | 'media'

export type ScopeMode = 'input' | 'filter' | 'unavailable' | 'none'

export type MethodAuth = 'grant' | 'binding' | 'either'

export interface MethodAuthorization {
  method: string
  when?: string
  capability: CapabilityId
  auth: MethodAuth
  scopeMode: ScopeMode
  legacyScope: AuthScope | null
  rosterExchange?: boolean
}

export interface CapabilityDefinition {
  id: CapabilityId
  shapes: CapabilityShape[]
  scopes: readonly string[]
  fullTrust: boolean
  reason: string
  legacyScopes: readonly AuthScope[]
}

export interface OfferedCapability {
  id: CapabilityId
  state: 'available' | 'unavailable'
  reason?: string
  attributes?: Record<string, unknown>
  origin?: string
  path?: string[]
}

export interface HostProbes {
  display: boolean
  xcode: boolean
  adb: boolean
  speechModels: readonly string[]
  aiProviders?: readonly string[]
}

const FULL_TRUST_REASON: Record<CapabilityId, { fullTrust: boolean; reason: string }> = {
  agent: {
    fullTrust: true,
    reason: 'Running an agent, opening projects, editing files, and using terminals or git execute code as this member.',
  },
  browser: {
    fullTrust: false,
    reason: 'Browser tools are page and tab operations (snapshot, query, act, screenshot, network, evaluate). Their schema does not read provider key files. evaluate runs in the page origin.',
  },
  computer: {
    fullTrust: true,
    reason: 'Computer use can drive a terminal and therefore run code.',
  },
  device: {
    fullTrust: false,
    reason: 'Device tools boot, configure, and snapshot a simulator or device. The schema does not read this member\'s key files. A simulator is a separate OS.',
  },
  'ai.provider': {
    fullTrust: false,
    reason: 'Shares configured AI provider capabilities (speech transcription/generation, image/video generation, and model chat) without granting a host shell or exposing key files.',
  },
  access: {
    fullTrust: true,
    reason: 'The holder can change node settings, provider bindings, and rewrite grants including every full-trust capability.',
  },
}

export const CAPABILITY_SHAPES: Record<CapabilityId, CapabilityShape[]> = {
  agent: ['rpc', 'topic', 'invocation'],
  browser: ['invocation', 'transfer'],
  computer: ['invocation', 'transfer'],
  device: ['invocation', 'transfer'],
  'ai.provider': ['rpc', 'invocation', 'transfer'],
  access: ['rpc'],
}

export const CAPABILITY_SCOPE_DIMENSIONS: Partial<Record<CapabilityId, readonly string[]>> = {
  agent: ['harness'],
  device: ['deviceKind'],
}

export const CAPABILITY_LEGACY_SCOPES: Record<CapabilityId, readonly AuthScope[]> = {
  agent: ['session:read', 'session:operate', 'project:read', 'project:manage', 'workspace:read', 'workspace:write', 'terminal:operate', 'environment:read'],
  browser: [],
  computer: [],
  device: [],
  'ai.provider': ['environment:read', 'session:read'],
  access: ['access:manage', 'node:admin', 'environment:read', 'workspace:read', 'workspace:write'],
}

export const CAPABILITIES: readonly CapabilityDefinition[] = CAPABILITY_IDS.map((id) => ({
  id,
  shapes: CAPABILITY_SHAPES[id],
  scopes: CAPABILITY_SCOPE_DIMENSIONS[id] ?? [],
  fullTrust: FULL_TRUST_REASON[id].fullTrust,
  reason: FULL_TRUST_REASON[id].reason,
  legacyScopes: CAPABILITY_LEGACY_SCOPES[id],
}))

export const CAPABILITY_BY_ID = new Map(CAPABILITIES.map((def) => [def.id, def]))

export function capabilityDefinition(id: string): CapabilityDefinition | null {
  return CAPABILITY_BY_ID.get(id as CapabilityId) ?? null
}

export function capabilitiesInEverything(): CapabilityId[] {
  return CAPABILITY_IDS.filter((id) => id !== 'access')
}

const HOST_STORE_TOOLS = new Set([
  'config_apply', 'config_read', 'project_list', 'environment_get_info', 'session_suggest_task',
  'session_cleanup', 'session_list', 'session_read', 'session_rename', 'session_search',
  'session_tag', 'session_tag_list',
])

export type BuiltinToolClass = 'static' | 'host-store' | 'desktop-resource' | 'desktop-specific'

export function builtinToolClass(name: string): BuiltinToolClass | null {
  if (name === 'read_manual') return 'static'
  if (name.includes('_memory_') || HOST_STORE_TOOLS.has(name)) return 'host-store'
  if (name.startsWith('automation_') || name.startsWith('widget_') || name.startsWith('agent_profile_')) return 'host-store'
  if (name.startsWith('layout_') || name.startsWith('session_collab_')) return 'desktop-specific'
  if (
    name.startsWith('browser_') || name.startsWith('computer_') || name.startsWith('device_')
    || name.startsWith('media_') || name.startsWith('speech_') || name.startsWith('miniapp_')
    || name.startsWith('terminal_') || name.startsWith('mcp')
  ) return 'desktop-resource'
  if (name.startsWith('session_')) return 'host-store'
  return null
}

export function capabilityOfTool(name: string): CapabilityId | null {
  if (name.startsWith('browser_')) return 'browser'
  if (name.startsWith('computer_')) return 'computer'
  if (name.startsWith('device_')) return 'device'
  if (name.startsWith('speech_') || name.startsWith('media_')) return 'ai.provider'
  if (
    name.includes('_memory_') || name === 'read_manual' || name === 'environment_get_info'
    || name.startsWith('miniapp_') || name.startsWith('mcp') || name.startsWith('widget_')
    || name.startsWith('terminal_') || name.startsWith('layout_') || name.startsWith('session_')
    || name.startsWith('session') || name.startsWith('config_') || name.startsWith('agent_profile_')
    || name.startsWith('automation_') || name === 'project_list' || name === 'files_read' || name === 'files_write'
  ) {
    return 'agent'
  }
  return null
}
