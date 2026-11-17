import type { AuthScope } from './auth'

export const CAPABILITY_IDS = [
  'session', 'project', 'fs.read', 'fs.write', 'git', 'terminal',
  'settings', 'provider', 'automation', 'access',
  'browser', 'computer', 'device',
  'speech.transcribe', 'speech.generate', 'media.image', 'media.video', 'model.chat',
  'miniapp', 'mcpApps', 'widget', 'machine', 'forward',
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
}

const FULL_TRUST_REASON: Record<CapabilityId, { fullTrust: boolean; reason: string }> = {
  session: { fullTrust: true, reason: 'Hosting an agent runs code as this member.' },
  terminal: { fullTrust: true, reason: 'A shell is code execution as this member.' },
  'fs.write': { fullTrust: true, reason: 'Writing files can replace credentials or code this member will run.' },
  project: { fullTrust: true, reason: 'A project can be opened on any path, including outside a workspace.' },
  git: { fullTrust: true, reason: 'Clone and write can place code this member runs.' },
  automation: { fullTrust: true, reason: 'A scheduled automation executes as this member.' },
  provider: { fullTrust: true, reason: 'Provider credentials can be read and their destination can be changed.' },
  settings: { fullTrust: true, reason: 'Node configuration can retarget credentials and installed tools.' },
  access: { fullTrust: true, reason: 'The holder can rewrite grants, including every full-trust capability.' },
  computer: { fullTrust: true, reason: 'Computer use can drive a terminal and therefore run code.' },
  miniapp: { fullTrust: true, reason: 'A mini-app brings its own code onto this member.' },
  browser: {
    fullTrust: false,
    reason: 'Browser tools are page and tab operations (snapshot, query, act, screenshot, network, evaluate). Their schema does not read provider key files. evaluate runs in the page origin.',
  },
  device: {
    fullTrust: false,
    reason: 'Device tools boot, configure, and snapshot a simulator or device. The schema does not read this member\'s key files. A simulator is a separate OS.',
  },
  'speech.transcribe': {
    fullTrust: false,
    reason: 'Transcribe accepts audio and returns text for a configured model. It does not grant a shell or the provider key files.',
  },
  'speech.generate': {
    fullTrust: false,
    reason: 'Speech generation sends text to a configured model and returns audio. It does not grant a shell.',
  },
  'media.image': {
    fullTrust: false,
    reason: 'Image generation calls a configured model. Tool schemas do not take a filesystem root.',
  },
  'media.video': {
    fullTrust: false,
    reason: 'Video generation calls a configured model. Tool schemas do not take a filesystem root.',
  },
  'model.chat': {
    fullTrust: false,
    reason: 'A local model proxy that forwards chat requests without granting a host shell.',
  },
  machine: {
    fullTrust: false,
    reason: 'Hardware, usage, and descriptor reads. They do not run code or read key files.',
  },
  'fs.read': {
    fullTrust: false,
    reason: 'workspace.readFile stays inside the project root; fs.listDir and host file reads refuse the node home and secret directories for mesh callers.',
  },
  forward: {
    fullTrust: false,
    reason: 'Forwarding carries sealed frames. The forwarder holds no keys and gains no grant.',
  },
  mcpApps: {
    fullTrust: false,
    reason: 'MCP app calls render and update an app view. They do not grant a host shell.',
  },
  widget: {
    fullTrust: false,
    reason: 'Widget templates are documents this member stores. They do not run code.',
  },
}

export const CAPABILITY_SHAPES: Record<CapabilityId, CapabilityShape[]> = {
  session: ['rpc', 'topic'],
  project: ['rpc', 'topic'],
  'fs.read': ['rpc', 'topic'],
  'fs.write': ['rpc', 'topic'],
  git: ['rpc', 'topic'],
  terminal: ['rpc', 'topic'],
  settings: ['rpc', 'topic'],
  provider: ['rpc', 'topic'],
  automation: ['rpc', 'topic'],
  access: ['rpc'],
  browser: ['invocation', 'transfer'],
  computer: ['invocation', 'transfer'],
  device: ['invocation', 'transfer'],
  'speech.transcribe': ['rpc', 'invocation', 'transfer'],
  'speech.generate': ['rpc', 'invocation', 'transfer'],
  'media.image': ['rpc', 'invocation', 'transfer'],
  'media.video': ['rpc', 'invocation', 'transfer'],
  'model.chat': ['rpc'],
  miniapp: ['invocation', 'rpc'],
  mcpApps: ['invocation', 'rpc'],
  widget: ['invocation', 'rpc'],
  machine: ['rpc'],
  forward: ['rpc'],
}

export const CAPABILITY_SCOPE_DIMENSIONS: Partial<Record<CapabilityId, readonly string[]>> = {
  session: ['harness'],
  device: ['deviceKind'],
  'model.chat': ['model'],
}

export const CAPABILITY_LEGACY_SCOPES: Record<CapabilityId, readonly AuthScope[]> = {
  session: ['session:read', 'session:operate'],
  project: ['project:read', 'project:manage'],
  'fs.read': ['workspace:read'],
  'fs.write': ['workspace:write'],
  git: ['workspace:read', 'workspace:write', 'project:manage', 'node:admin', 'session:read'],
  terminal: ['terminal:operate'],
  settings: ['environment:read', 'node:admin', 'workspace:read', 'workspace:write'],
  provider: ['environment:read', 'node:admin', 'workspace:read'],
  automation: ['session:read', 'session:operate'],
  access: ['access:manage'],
  browser: [],
  computer: [],
  device: [],
  'speech.transcribe': ['environment:read', 'session:read'],
  'speech.generate': ['session:read'],
  'media.image': ['session:read'],
  'media.video': ['session:read'],
  'model.chat': [],
  miniapp: [],
  mcpApps: ['session:read', 'session:operate', 'workspace:write'],
  widget: ['workspace:write'],
  machine: ['environment:read', 'session:read'],
  forward: [],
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
  if (name.includes('_memory_') || name === 'read_manual' || name === 'environment_get_info') return 'machine'
  if (name.startsWith('browser_')) return 'browser'
  if (name.startsWith('computer_')) return 'computer'
  if (name.startsWith('device_')) return 'device'
  if (name === 'speech_transcribe' || name === 'speech_list_providers') return 'speech.transcribe'
  if (name === 'speech_generate') return 'speech.generate'
  if (name === 'media_generate_image' || name === 'media_list_providers') return 'media.image'
  if (name === 'media_generate_video' || name === 'media_video_status') return 'media.video'
  if (name.startsWith('miniapp_')) return 'miniapp'
  if (name.startsWith('mcp')) return 'mcpApps'
  if (name.startsWith('widget_')) return 'widget'
  if (name.startsWith('terminal_')) return 'terminal'
  if (name.startsWith('layout_') || name.startsWith('session_') || name.startsWith('session')) return 'session'
  if (name.startsWith('config_') || name.startsWith('agent_profile_')) return 'settings'
  if (name.startsWith('automation_')) return 'automation'
  if (name === 'project_list') return 'project'
  if (name === 'files_read') return 'fs.read'
  if (name === 'files_write') return 'fs.write'
  return null
}
