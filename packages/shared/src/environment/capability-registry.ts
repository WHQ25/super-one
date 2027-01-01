import type { AuthScope } from './auth'
import { normalizeSessionHarnessId } from './harness-installation'
import { MOD_UI_MUTATING_OPS } from '../mod-ui'
import {
  CAPABILITY_BY_ID,
  CAPABILITY_IDS,
  CAPABILITY_LEGACY_SCOPES,
  type CapabilityId,
  type HostProbes,
  type MethodAuth,
  type MethodAuthorization,
  type OfferedCapability,
  type ScopeMode,
} from './capability-catalog'
import { defaultHostProbes, deriveOfferedWithCases } from './capability-offered'
import { grantLimits } from './capability-scope'

export * from './capability-catalog'
export { defaultHostProbes }

const SESSION_FILTER = new Set([
  'session.list', 'session.listPinned', 'session.listSettled', 'session.searchTitle',
  'session.events', 'session.snapshot', 'session.activity', 'session.linkMetadata', 'session.linkResolve',
  'sessionList.page', 'sessionList.pinned', 'sessionList.settled', 'sessionList.search',
  'sessionList.find', 'sessionList.scheduledSends',
])

const SESSION_UNAVAILABLE = new Set([
  'session.cleanup', 'sessionList.deleteOlderThan',
  'draft.list', 'draft.upsert', 'draft.open', 'draft.close', 'draft.delete',
  'collaboration.listProfiles',
  'automation.triggerFromWebhook',
  'webhook.list', 'webhook.get', 'webhook.create', 'webhook.update', 'webhook.delete',
  'webhook.setSecret', 'webhook.deleteSecret', 'webhook.listDeliveries',
  'webhook.test', 'webhook.listBindings', 'webhook.unbindSession',
])

const SESSION_READ = new Set([
  'session.get', 'session.list', 'session.listPinned', 'session.listSettled', 'session.searchTitle',
  'session.events', 'session.messages.list', 'session.load', 'session.transcriptWindow',
  'session.transcriptFold', 'session.historyIndex', 'session.subscribeDetail', 'session.snapshot',
  'session.archive', 'session.linkMetadata', 'session.linkResolve', 'session.activity', 'session.voiceStatus', 'session.getGoal',
  'session.suggestedTaskLaunchOptions', 'composer.await',
  'session.scheduledSend.get', 'session.previewRewind', 'session.contextUsage', 'session.mcpStatus',
  'session.inbox.list', 'session.connection.reconnect', 'session.catchUpPrompt', 'session.toolChunk',
  'session.collaborationMailbox.list', 'session.workflowAgents', 'session.workflowScript',
  'sessionList.scheduledSends', 'sessionList.page', 'sessionList.pinned', 'sessionList.settled',
  'sessionList.search', 'sessionList.find',
  'draft.list', 'collaboration.listProfiles',
])

const BINDING_METHODS = new Set([
  'session.hostActionsPoll', 'session.claimHostAction', 'session.renewHostActionClaim', 'session.respondHostAction',
  'invocation.raiseInteraction',
])

const EITHER_METHODS = new Set([
  'artifact.stat', 'artifact.get', 'artifact.list', 'artifact.put', 'session.notifyArtifactCompleted',
])

const GIT_WRITE = new Set([
  'git.switchBranch', 'git.createBranch', 'git.worktreeActivate', 'git.worktreeAssignBranch',
  'git.worktreeHandoff', 'git.worktreeRollback', 'git.uploadBundle', 'git.applyIncomingBranch',
  'git.fetch', 'git.init',
])

const WORKSPACE_WRITE = new Set([
  'workspace.writeFile', 'workspace.rename', 'workspace.move', 'workspace.delete', 'workspace.mkdir',
])

const RESOURCE_READ = /^(skills|plugins|mcp|agents|hooks)\.(list|get|read|readFile|readMarketplace|readMarketplaceFile|listMarketplace)$/

const CODEX_READ = new Set([
  'codex.listAccounts', 'codex.getAuthStatus', 'codex.getAccountStatus', 'codex.getRateLimits',
  'codex.getAccountUsage', 'codex.getServerDiagnostics', 'codex.getConfigRequirements',
  'codex.detectExternalAgent',
])

const PROVIDER_READ = new Set([
  'provider.listCredentials', 'provider.listBindings', 'provider.listCustomPlatforms',
  'provider.listModels',
  'sessionProviders.list', 'sessionProviders.get', 'sessionProviders.getBase',
])

const TOPIC_CASES = ['session', 'sessionList', 'drafts', 'projects', 'terminal', 'terminalList', 'environment', 'miniappHosts', 'miniapp'] as const

function rule(
  method: string,
  capability: CapabilityId,
  auth: MethodAuth,
  scopeMode: ScopeMode,
  legacyScope: AuthScope | null,
  when?: string,
): MethodAuthorization {
  const def = CAPABILITY_BY_ID.get(capability)
  if (def && def.scopes.length > 0 && scopeMode === 'none') {
    throw new Error(`${method} is on scoped capability ${capability} and needs a scope mode`)
  }
  if (def && def.scopes.length === 0 && scopeMode !== 'none') {
    throw new Error(`${method} is on unscoped capability ${capability}`)
  }
  return { method, capability, auth, scopeMode, legacyScope, ...(when ? { when } : {}) }
}

function topicCase(kind: string, wildcardSession = false): MethodAuthorization {
  if (kind === 'projects') return rule('topic.subscribe', 'agent', 'grant', 'filter', 'project:read', kind)
  if (kind === 'terminal' || kind === 'terminalList') return rule('topic.subscribe', 'agent', 'grant', 'filter', 'terminal:operate', kind)
  if (kind === 'environment') return rule('topic.subscribe', 'agent', 'grant', 'filter', 'environment:read', kind)
  if (kind === 'miniappHosts') return rule('topic.subscribe', 'agent', 'grant', 'filter', 'session:read', kind)
  if (kind === 'miniapp') return rule('topic.subscribe', 'agent', 'grant', 'filter', 'workspace:read', kind)
  if (kind === 'drafts') return rule('topic.subscribe', 'agent', 'grant', 'unavailable', 'session:read', kind)
  if (kind === 'sessionList') return rule('topic.subscribe', 'agent', 'grant', 'filter', 'session:read', kind)
  return rule('topic.subscribe', 'agent', 'grant', wildcardSession ? 'filter' : 'input', 'session:read', kind === 'session' ? 'session' : kind)
}

function mcpAppsRequestCase(operation: string | undefined): MethodAuthorization {
  if (operation === 'writeResource') return rule('mcpApps.request', 'agent', 'grant', 'filter', 'workspace:write', 'writeResource')
  if (operation === 'load') return rule('mcpApps.request', 'agent', 'grant', 'filter', 'session:read', 'load')
  return rule('mcpApps.request', 'agent', 'grant', 'filter', 'session:operate', operation ?? 'other')
}

function isSessionScopedMethod(method: string): boolean {
  return (
    method.startsWith('session.')
    || method.startsWith('sessionList.')
    || method.startsWith('draft.')
    || method.startsWith('collaboration.')
    || method.startsWith('composer.')
    || method.startsWith('artifact.')
    || method === 'invocation.raiseInteraction'
    || method === 'topic.unsubscribe'
    || method === 'webhook.sendToSession'
    || method === 'webhook.isSessionActive'
  )
}

function agentScopeMode(method: string): ScopeMode {
  if (SESSION_FILTER.has(method)) return 'filter'
  if (SESSION_UNAVAILABLE.has(method)) return 'unavailable'
  if (isSessionScopedMethod(method)) return 'input'
  return 'filter'
}

function legacyOf(method: string): AuthScope | null {
  if (method === 'topic.unsubscribe' || method === 'session.unsubscribeDetail') return null
  if (method === 'git.clone') return 'project:manage'
  if (method === 'git.setDefaultClonePath') return 'node:admin'
  if (method === 'codex.plugins.list') return 'workspace:read'
  if (CODEX_READ.has(method)) return 'environment:read'
  if (method.startsWith('codex.')) return 'node:admin'
  if (method === 'claude.listAccounts') return 'environment:read'
  if (method === 'plugins.updateMarketplace') return 'workspace:write'
  if (RESOURCE_READ.test(method)) return 'workspace:read'
  if (/^(skills|plugins|mcp|agents|hooks)\./.test(method)) return 'workspace:write'
  if (PROVIDER_READ.has(method)) return 'environment:read'
  if (method.startsWith('provider.') || method.startsWith('sessionProviders.')) return 'node:admin'
  if (method === 'automation.list') return 'session:read'
  if (method.startsWith('automation.')) return 'session:operate'
  if (method === 'webhook.list' || method === 'webhook.get' || method === 'webhook.listDeliveries' || method === 'webhook.listBindings' || method === 'webhook.isSessionActive') return 'session:read'
  if (method.startsWith('webhook.')) return 'session:operate'
  if (method === 'settings.get' || method === 'sandbox.probe') return 'environment:read'
  if (method === 'settings.patch' || method.startsWith('harness.')) {
    if (method === 'harness.systemInfo' || method === 'harness.usage' || method === 'harness.options' || method === 'harness.projectResources') return 'session:read'
    if (method === 'harness.resources' || method === 'harness.connect') return 'environment:read'
    return 'node:admin'
  }
  if (method.startsWith('environment.')) {
    if (method === 'environment.list' || method === 'environment.mentionTargets' || method === 'environment.agentMentionTargets' || method === 'environment.favicon') return 'session:read'
    return 'environment:read'
  }
  if (method === 'project.list' || method === 'project.get') return 'project:read'
  if (method.startsWith('project.')) return 'project:manage'
  if (method.startsWith('fs.') || method === 'files.read' || method === 'files.listDir' || method === 'files.videoPoster' || method === 'files.search') {
    return 'workspace:read'
  }
  if (method === 'files.mkdir' || method === 'files.upload' || method === 'files.uploadComplete') return 'workspace:write'
  if (WORKSPACE_WRITE.has(method)) return 'workspace:write'
  if (method.startsWith('workspace.') || method === 'git.worktreeInfo') return 'workspace:read'
  if (GIT_WRITE.has(method)) return 'workspace:write'
  if (method.startsWith('git.')) return method === 'git.searchGithub' || method === 'git.defaultClonePath' ? 'session:read' : 'workspace:read'
  if (method.startsWith('terminal.')) return 'terminal:operate'
  if (method.startsWith('artifact.')) return method === 'artifact.put' || method === 'artifact.delete' ? 'session:operate' : 'session:read'
  if (method === 'miniapp.list' || method === 'miniapp.readAsset' || method === 'miniapp.devServer'
    || method === 'miniapp.readAllowedFile' || method === 'miniapp.getInstallMeta'
    || method === 'miniapp.getPreapproved' || method === 'miniapp.devRegistry.list') {
    return 'workspace:read'
  }
  if (method === 'miniapp.hostList') return 'session:read'
  if (method === 'miniapp.open' || method === 'miniapp.close' || method === 'miniapp.authorize'
    || method === 'miniapp.unauthorize' || method === 'miniapp.rpc' || method === 'miniapp.rpcCancel'
    || method === 'miniapp.toolInterceptSubmit' || method === 'miniapp.toolInterceptCancel') {
    return 'session:operate'
  }
  if (method.startsWith('miniapp.')) return 'workspace:write'
  if (method === 'mcpApps.resolveAttachment' || method === 'mcpApps.resource') return 'session:read'
  if (method.startsWith('mcpApps.')) return 'session:operate'
  if (method === 'widget.saveTemplate') return 'workspace:write'
  if (method === 'client.mintNodeCode' || method === 'client.pairNode') return 'access:manage'
  if (method === 'client.markSeen' || method === 'client.markUnseen' || method === 'client.appendLog') return 'environment:read'
  if (method === 'media.listProviders' || method === 'speech.listProviders') return 'session:read'
  if (method === 'speech.transcribe') return 'environment:read'
  if (SESSION_READ.has(method)) return 'session:read'
  if (
    method === 'bot.home.open'
    || method === 'bot.home.attachment'
    || method === 'bot.home.read'
    || method === 'bot.home.subscribe'
  ) {
    return 'session:read'
  }
  if (method === 'bot.syncSecrets' || method === 'bot.removeTool' || method === 'bot.toggleMcpServer') return 'node:admin'
  if (
    method.startsWith('session.') || method.startsWith('sessionList.')
    || method.startsWith('draft.') || method.startsWith('collaboration.')
    || method.startsWith('composer.') || method.startsWith('bot.')
  ) {
    return 'session:operate'
  }
  if (method === 'mesh.roster' || method === 'mesh.sync' || method === 'mesh.deliverRemoval' || method === 'mesh.move' || method === 'mesh.bind' || method === 'mesh.offers') return null
  if (method === 'mesh.chainsFor') return 'session:read'
  if (method === 'access.listGrants' || method === 'access.setGrants') return 'access:manage'
  if (method === 'invocation.wake' || method === 'invocation.raiseInteraction') return 'session:operate'
  return null
}

function capabilityOfName(method: string): CapabilityId | null {
  if (method.startsWith('speech.') || method.startsWith('media.') || method.startsWith('model.')) {
    return 'ai.provider'
  }
  if (
    method === 'client.mintNodeCode'
    || method === 'client.pairNode'
    || method.startsWith('access.')
    || method.startsWith('settings.')
    || method === 'sandbox.probe'
    || (method.startsWith('harness.') && method !== 'harness.systemInfo' && method !== 'harness.usage' && method !== 'harness.options' && method !== 'harness.projectResources')
    || /^(skills|plugins|mcp|agents|hooks)\./.test(method)
    || method.startsWith('provider.')
    || method.startsWith('sessionProviders.')
    || method.startsWith('codex.')
    || method === 'claude.listAccounts'
    || method === 'bot.syncSecrets'
    || method === 'bot.removeTool'
    || method === 'bot.toggleMcpServer'
  ) {
    return 'access'
  }
  if (
    method === 'client.markSeen'
    || method === 'client.markUnseen'
    || method === 'client.appendLog'
    || method.startsWith('environment.')
    || method === 'harness.systemInfo'
    || method === 'harness.usage'
    || method === 'harness.options'
    || method === 'harness.projectResources'
    || method.startsWith('project.')
    || method.startsWith('fs.')
    || method.startsWith('files.')
    || method.startsWith('workspace.')
    || method.startsWith('git.')
    || method.startsWith('terminal.')
    || method.startsWith('automation.')
    || method.startsWith('webhook.')
    || method.startsWith('mcpApps.')
    || method.startsWith('widget.')
    || method.startsWith('miniapp.')
    || method.startsWith('miniapp_')
    || method.startsWith('session.')
    || method.startsWith('sessionList.')
    || method.startsWith('draft.')
    || method.startsWith('collaboration.')
    || method.startsWith('composer.')
    || method.startsWith('artifact.')
    || method === 'invocation.raiseInteraction'
    || method === 'topic.unsubscribe'
    || method.startsWith('bot.')
    || method === 'mesh.roster'
    || method === 'mesh.sync'
    || method === 'mesh.deliverRemoval'
    || method === 'mesh.move'
    || method === 'mesh.bind'
    || method === 'mesh.offers'
    || method === 'mesh.chainsFor'
    || method.startsWith('forward.')
  ) {
    return 'agent'
  }
  return null
}

function one(method: string): MethodAuthorization | null {
  if (BINDING_METHODS.has(method)) return rule(method, 'agent', 'binding', 'input', legacyOf(method))
  if (EITHER_METHODS.has(method)) return rule(method, 'agent', 'either', 'input', legacyOf(method))
  const capability = capabilityOfName(method)
  if (!capability) return null
  const scoped = (CAPABILITY_BY_ID.get(capability)?.scopes.length ?? 0) > 0
  const mode = scoped ? (capability === 'agent' ? agentScopeMode(method) : 'input') : 'none'
  const row = rule(method, capability, 'grant', mode, legacyOf(method))
  // `mesh.move` carries an instruction signed with an owner's or admin's roster key, checked by the moved member.
  // `mesh.bind` carries a proof signed with the caller's member key; `mesh.offers` reports what the bound member grants.
  if (
    method === 'mesh.roster' || method === 'mesh.sync' || method === 'mesh.move' || method === 'mesh.bind' || method === 'mesh.offers'
    || method === 'environment.descriptor' || method === 'environment.health'
  ) {
    row.rosterExchange = true
  }
  return row
}

function archiveCase(input?: unknown): MethodAuthorization | null {
  if (!input || typeof input !== 'object') return null
  const record = input as { tool?: unknown; args?: unknown }
  if (record.tool === 'project_list') return rule('session.archive', 'agent', 'grant', 'filter', 'session:read', 'project_list')
  const args = record.args && typeof record.args === 'object' ? record.args as { sessionId?: unknown } : null
  if (typeof args?.sessionId === 'string' && args.sessionId.length > 0) {
    return rule('session.archive', 'agent', 'grant', 'input', 'session:read', 'session_read')
  }
  return rule('session.archive', 'agent', 'grant', 'filter', 'session:read', 'archive_filter')
}

export function methodCases(method: string, input?: unknown): MethodAuthorization[] {
  if (method === 'topic.subscribe' || method === 'topic.catchUp' || method === 'topic.update') {
    const entries = topicEntries(input)
    if (entries) {
      return entries.map((entry) => ({
        ...topicCase(entry.kind, entry.kind === 'session' && entry.sessionId === '*'),
        method,
      }))
    }
    return TOPIC_CASES.map((kind) => ({ ...topicCase(kind), method }))
  }
  if (method === 'session.archive') {
    const specific = archiveCase(input)
    return specific ? [specific] : [one(method)!]
  }
  if (method === 'mcpApps.request') {
    const operation = mcpOperation(input)
    if (operation === undefined && input !== undefined) return [mcpAppsRequestCase(undefined)]
    if (typeof operation === 'string') return [mcpAppsRequestCase(operation)]
    return ['writeResource', 'load', 'other'].map((op) => mcpAppsRequestCase(op))
  }
  if (method === 'session.modUi') {
    const op = input && typeof input === 'object' ? String((input as { op?: unknown }).op ?? '') : undefined
    const read = rule(method, 'agent', 'grant', 'input', 'session:read', 'read')
    const mutate = rule(method, 'agent', 'grant', 'input', 'session:operate', 'mutate')
    if (op === undefined) return [read, mutate]
    return MOD_UI_MUTATING_OPS.has(op as never) ? [mutate] : [read]
  }
  if (method === 'invocation.wake') {
    const capability = wakeCapability(input)
    const wakeRule = (id: CapabilityId) => {
      const scoped = (CAPABILITY_BY_ID.get(id)?.scopes.length ?? 0) > 0
      const legacy = CAPABILITY_LEGACY_SCOPES[id].includes('session:operate') ? 'session:operate' as const : null
      return rule(method, id, 'grant', scoped ? 'input' : 'none', legacy, id)
    }
    if (capability) return [wakeRule(capability)]
    return CAPABILITY_IDS.filter((id) => id !== 'access').map((id) => wakeRule(id))
  }
  const row = one(method)
  return row ? [row] : []
}

export function capabilityOf(method: string): MethodAuthorization | null {
  if (method === 'topic.subscribe' || method === 'topic.catchUp' || method === 'topic.update') return null
  if (method === 'mcpApps.request' || method === 'invocation.wake' || method === 'session.modUi') return null
  return one(method)
}

export function deriveOffered(input: {
  methods: readonly string[]
  inProcess?: boolean
  probes?: HostProbes
  disabled?: readonly string[]
}): OfferedCapability[] {
  return deriveOfferedWithCases((method) => methodCases(method), input)
}

function topicEntries(input: unknown): Array<{ kind: string; sessionId?: string }> | null {
  if (!input || typeof input !== 'object') return null
  const topics = (input as { topics?: unknown }).topics
  if (!Array.isArray(topics)) return null
  const parsed: Array<{ kind: string; sessionId?: string }> = []
  for (const topic of topics) {
    if (!topic || typeof topic !== 'object') return null
    const kind = (topic as { kind?: unknown }).kind
    if (typeof kind !== 'string') return null
    const sessionId = (topic as { sessionId?: unknown }).sessionId
    parsed.push({ kind, ...(typeof sessionId === 'string' ? { sessionId } : {}) })
  }
  return parsed
}

function mcpOperation(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const request = (input as { request?: { operation?: unknown } }).request
  const operation = request?.operation ?? (input as { operation?: unknown }).operation
  return typeof operation === 'string' ? operation : undefined
}

function wakeCapability(input: unknown): CapabilityId | null {
  if (!input || typeof input !== 'object') return null
  const id = (input as { capability?: unknown }).capability
  return typeof id === 'string' && CAPABILITY_BY_ID.has(id as CapabilityId) ? id as CapabilityId : null
}

export interface MeshGrantView {
  capability: string
  scope?: Record<string, unknown> | null
}

export interface MeshAuthz {
  ok: boolean
  capability: string
  reason?: 'not_granted' | 'unavailable' | 'unmapped'
  filterHarnesses?: string[] | null
}

export function authorizeMeshCall(input: {
  method: string
  payload?: unknown
  grants: readonly MeshGrantView[]
  binding?: boolean
  lookupHarness?: (sessionId: string) => string | null | undefined
}): MeshAuthz {
  const cases = methodCases(input.method, input.payload)
  if (cases.length === 0) return { ok: false, capability: '', reason: 'unmapped' }
  if (cases.some((row) => row.rosterExchange)) {
    return { ok: true, capability: cases[0]!.capability }
  }
  const relevant = selectCases(input.method, input.payload, cases)
  for (let index = 0; index < relevant.length; index += 1) {
    const decision = decideCase(relevant[index]!, { ...input, topicIndex: index })
    if (!decision.ok) return decision
  }
  const first = relevant[0]!
  const filterRow = relevant.find((row) => row.scopeMode === 'filter')
  const filter = filterRow ? harnessFilter(grantsFor(input.grants, filterRow.capability), filterRow.capability) : undefined
  return { ok: true, capability: first.capability, ...(filter !== undefined ? { filterHarnesses: filter } : {}) }
}

function selectCases(method: string, payload: unknown, cases: MethodAuthorization[]): MethodAuthorization[] {
  if (method === 'topic.subscribe' || method === 'topic.catchUp' || method === 'topic.update') {
    const entries = topicEntries(payload)
    if (!entries) return cases.filter((row) => row.when === 'session')
    return cases
  }
  if (method === 'mcpApps.request') return [mcpAppsRequestCase(mcpOperation(payload))]
  if (method === 'session.modUi') {
    const op = payload && typeof payload === 'object' ? String((payload as { op?: unknown }).op ?? '') : ''
    const when = payload === undefined ? null : MOD_UI_MUTATING_OPS.has(op as never) ? 'mutate' : 'read'
    return when ? cases.filter((row) => row.when === when) : cases
  }
  if (method === 'invocation.wake') {
    const capability = wakeCapability(payload)
    return capability ? cases.filter((row) => row.capability === capability) : cases.slice(0, 1)
  }
  return cases
}

function decideCase(
  row: MethodAuthorization,
  input: {
    grants: readonly MeshGrantView[]
    binding?: boolean
    payload?: unknown
    lookupHarness?: (sessionId: string) => string | null | undefined
    topicIndex?: number
  },
): MeshAuthz {
  if (row.auth === 'binding') {
    return input.binding ? { ok: true, capability: row.capability } : { ok: false, capability: row.capability, reason: 'not_granted' }
  }
  if (row.auth === 'either' && input.binding) return { ok: true, capability: row.capability }
  const grants = grantsFor(input.grants, row.capability)
  if (grants.length === 0) return { ok: false, capability: row.capability, reason: 'not_granted' }
  if (row.scopeMode === 'unavailable' && grants.every((grant) => isNarrowed(grant, row.capability))) {
    return { ok: false, capability: row.capability, reason: 'unavailable' }
  }
  if (row.scopeMode === 'input') {
    const value = scopeValue(row, input.payload, input.lookupHarness, input.topicIndex)
    if (value === undefined) return { ok: true, capability: row.capability }
    if (!grants.some((grant) => scopeCovers(grant, row.capability, value))) {
      return { ok: false, capability: row.capability, reason: 'not_granted' }
    }
  }
  return { ok: true, capability: row.capability }
}

function grantMatchesCapability(grant: MeshGrantView, capability: string): boolean {
  return grant.capability === capability || (grant.capability === '*' && capability !== 'access')
}

/** Grants that cover the capability. One whose scope cannot be enforced covers nothing. */
function grantsFor(grants: readonly MeshGrantView[], capability: string): MeshGrantView[] {
  return grants.filter((grant) => grantMatchesCapability(grant, capability) && grantLimits(grant, capability) !== null)
}

function isNarrowed(grant: MeshGrantView, capability: string): boolean {
  const limits = grantLimits(grant, capability)
  return !limits || limits.size > 0
}

/**
 * Whether every grant that covers the capability narrows it. Then only part
 * of what the capability reaches is granted.
 */
export function capabilityIsNarrowed(grants: readonly MeshGrantView[], capability: string): boolean {
  const covering = grantsFor(grants, capability)
  return covering.length > 0 && covering.every((grant) => isNarrowed(grant, capability))
}

/** Session lists whose result is nothing but rows that name their harness. */
const SESSION_ROWS = new Set(['session.list', 'session.listPinned', 'session.searchTitle'])

/** Calls that never list or name sessions; narrowing by harness does not limit them. */
const NARROWED_PASS = /^(project|fs|files|workspace|git|terminal)\.|^environment\.(descriptor|health)$/

/** Tools a session runs on another member that never list or name sessions; narrowing by harness does not limit them. */
const NARROWED_PASS_TOOLS = /^terminal_/

/**
 * Whether grants let their holder have a tool of `capability` run on this
 * device for a session. Such a tool is held to no harness or device kind, so
 * a narrowed grant covers only a tool its narrowing does not limit: a
 * terminal tool under `agent` narrowed to some harnesses. Without `tool`,
 * whether they cover any tool of the capability. A grant whose scope cannot
 * be enforced covers nothing.
 */
export function grantsCoverMemberTool(grants: readonly MeshGrantView[], capability: string, tool?: string): boolean {
  const passes = capability === 'agent' && (tool === undefined || NARROWED_PASS_TOOLS.test(tool))
  return grantsFor(grants, capability).some((grant) =>
    [...grantLimits(grant, capability)!.keys()].every((dimension) => passes && dimension === 'harness'))
}

/**
 * What a host that passes a narrowed `agent` grant on does with a call it
 * sends on for another member. `input` calls are decided before they are
 * sent. `rows` results are session rows, cut to the allowed harnesses.
 * `pass` calls are not about sessions. `refuse` calls would need filtering
 * only the provider can do: paged or counted lists, feeds, snapshots.
 */
export function narrowedRouteMode(method: string, payload?: unknown): 'input' | 'rows' | 'refuse' | 'pass' {
  const cases = selectCases(method, payload, methodCases(method, payload))
  if (cases.length === 0 || cases.some((row) => row.capability !== 'agent' || row.auth === 'binding')) return 'refuse'
  if (cases.every((row) => row.scopeMode === 'input')) return 'input'
  if (SESSION_ROWS.has(method)) return 'rows'
  return cases.every((row) => row.scopeMode === 'filter') && NARROWED_PASS.test(method) ? 'pass' : 'refuse'
}

export function grantCoversCapabilityScope(grant: MeshGrantView, capability: string, value: string): boolean {
  return grantMatchesCapability(grant, capability) && scopeCovers(grant, capability, value)
}

function scopeCovers(grant: MeshGrantView, capability: string, value: string): boolean {
  const limits = grantLimits(grant, capability)
  return !!limits && [...limits.values()].every((allowed) => allowed.has(value))
}

function harnessFilter(grants: MeshGrantView[], capability: string): string[] | null {
  if (grants.some((grant) => !isNarrowed(grant, capability))) return null
  return [...new Set(grants.flatMap((grant) => [...grantLimits(grant, capability)?.get('harness') ?? []]))]
}

function extractSessionId(record: Record<string, unknown>, row: MethodAuthorization, topicIndex?: number): string {
  if (row.method.startsWith('topic.') && row.when === 'session') {
    return topicSessionId(record.topics, topicIndex)
  }
  if (row.method === 'session.archive') {
    const args = record.args && typeof record.args === 'object' ? record.args as Record<string, unknown> : {}
    return typeof args.sessionId === 'string' ? args.sessionId : ''
  }
  const direct = record.sessionId ?? record.parentSessionId ?? record.callerSessionId ?? record.fromSessionId
  return typeof direct === 'string' ? direct : ''
}

function scopeValue(
  row: MethodAuthorization,
  payload: unknown,
  lookup?: (sessionId: string) => string | null | undefined,
  topicIndex?: number,
): string | undefined {
  const record = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
  if (row.capability === 'device') {
    const kind = record.deviceKind ?? record.kind
    return typeof kind === 'string' ? kind : undefined
  }
  if (row.capability !== 'agent') return undefined
  if (row.method === 'session.create') {
    const raw = typeof record.harnessId === 'string' ? record.harnessId : 'claude'
    return normalizeSessionHarnessId(raw) ?? raw
  }
  const sessionId = extractSessionId(record, row, topicIndex)
  if (!sessionId || sessionId === '*' || !lookup) return undefined
  const found = lookup(sessionId)
  if (found == null) return undefined
  return normalizeSessionHarnessId(found) ?? found
}

function topicSessionId(topics: unknown, topicIndex: number | undefined): string {
  if (!Array.isArray(topics) || topicIndex == null) return ''
  const topic = topics[topicIndex]
  if (!topic || typeof topic !== 'object') return ''
  const sessionId = (topic as { sessionId?: unknown }).sessionId
  return typeof sessionId === 'string' ? sessionId : ''
}

export function harnessForMeshCall(
  method: string,
  payload: unknown,
  lookup: (sessionId: string) => string | null | undefined,
): string | null {
  const row = methodCases(method, payload)[0]
  if (!row || row.capability !== 'agent') return null
  return scopeValue(row, payload, lookup) ?? null
}
