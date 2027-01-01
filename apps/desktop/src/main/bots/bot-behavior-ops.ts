import { createHash, randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import semver from 'semver'
import type Database from 'better-sqlite3'
import type { BotHomePrincipal, BotHomeRequestSource } from '@superone/shared/bot-home'
import {
  BOT_PIPELINE_EVENT_TYPES,
  flattenPipelineNodes,
  isPipelineDeclaration,
  type BotBehaviorCatalog,
  type BotBehaviorDependencySpec,
  type BotBehaviorReleaseLock,
  type BotBehaviorUpdateDiagnostic,
  type BotBehaviorUserConstraint,
  type BotBehaviorVersionSelector,
  type BotPipelineBaseRef,
  type BotPipelineDeclaration,
  type BotPipelineEventEdit,
  type BotPipelineEventOverride,
  type BotPipelineEventType,
  type BotPipelineInput,
  type BotPipelineManifest,
  type BotPipelineStep,
} from '@superone/shared/bot-program'
import {
  canonicalJson,
  compareCodeUnits,
  extractRetainedCatalogFromLock,
  inferPipelineEventOverride,
  isValidBehaviorId,
  matchesVersionSelector,
  parseVersionSelector,
  readLocalBehaviorFiles,
  readPipelineInput,
  resolveBotPipeline,
  validatePipelineDeclaration,
  writePipelineInput,
} from '@superone/runtime/bot'
import { deleteBotKv, getBotKv, setBotKv } from '../db/db-bot-home'

export const BEHAVIORS_MODE_KV_KEY = 'behaviors.mode'
export const BEHAVIORS_CONSTRAINTS_KV_KEY = 'behaviors.userConstraints'
export const BEHAVIORS_PENDING_CONSTRAINTS_KV_KEY = 'behaviors.pendingDraftConstraints'
export const BEHAVIORS_DIAGNOSTIC_KV_KEY = 'behaviors.updateDiagnostic'
export const BEHAVIORS_SUPPRESSED_UPDATES_KV_KEY = 'behaviors.suppressedUpdates'

export function isReservedHostBotKvKey(key: string): boolean {
  return key.startsWith('behaviors.')
}

export interface HostConstraintAuthority {
  hostAuthorized: true
  source: 'ui_toggle' | 'user_message' | 'user_control'
  sourceRef?: string
  reason?: string
}

export interface PendingDraftConstraint {
  eventType: BotPipelineEventType
  behaviorId: string
  enabled: boolean
  sourceRef?: string
  reason?: string
  createdAt: string
}

export function getStoredUserConstraints(db: Database.Database, botId: string): BotBehaviorUserConstraint[] {
  const raw = getBotKv(db, botId, BEHAVIORS_CONSTRAINTS_KV_KEY)
  return Array.isArray(raw) ? (raw as BotBehaviorUserConstraint[]) : []
}

export function getActiveStoredConstraints(db: Database.Database, botId: string): BotBehaviorUserConstraint[] {
  return getStoredUserConstraints(db, botId).filter((c) => !c.supersededAt)
}

function sameConstraintScope(a: BotBehaviorUserConstraint, b: Pick<BotBehaviorUserConstraint, 'scope' | 'eventType' | 'behaviorId'>): boolean {
  if (a.scope !== b.scope) return false
  if (a.scope === 'event_node') return a.eventType === b.eventType && a.behaviorId === b.behaviorId
  if (a.scope === 'behavior_version') return a.behaviorId === b.behaviorId
  return true
}

export function recordStoredUserConstraint(
  db: Database.Database,
  botId: string,
  input: {
    scope: BotBehaviorUserConstraint['scope']
    eventType?: BotPipelineEventType
    behaviorId?: string
    enabled?: boolean
    selector?: BotBehaviorVersionSelector
  },
  authority: HostConstraintAuthority,
): BotBehaviorUserConstraint {
  if (!authority?.hostAuthorized) {
    throw Object.assign(new Error('Host authorization is required to modify user constraints.'), { code: 'permission_denied' })
  }
  if (input.scope === 'event_node') {
    if (!input.eventType || !BOT_PIPELINE_EVENT_TYPES.includes(input.eventType)) {
      throw Object.assign(new Error(`Invalid eventType "${String(input.eventType)}" for event_node constraint.`), { code: 'invalid_argument' })
    }
    if (!input.behaviorId || !isValidBehaviorId(input.behaviorId)) {
      throw Object.assign(new Error(`Invalid behaviorId "${String(input.behaviorId)}" for event_node constraint.`), { code: 'invalid_argument' })
    }
    if (typeof input.enabled !== 'boolean') {
      throw Object.assign(new Error('Boolean enabled value is required for event_node constraint.'), { code: 'invalid_argument' })
    }
  } else if (input.scope === 'behavior_version') {
    if (!input.behaviorId || !isValidBehaviorId(input.behaviorId)) {
      throw Object.assign(new Error(`Invalid behaviorId "${String(input.behaviorId)}" for behavior_version constraint.`), { code: 'invalid_argument' })
    }
    const parsed = input.selector ? parseVersionSelector(input.selector) : { ok: false as const, error: 'Selector is required.' }
    if (!parsed.ok) throw Object.assign(new Error(parsed.error), { code: 'invalid_argument' })
  } else if (input.scope === 'base_version') {
    const parsed = input.selector ? parseVersionSelector(input.selector) : { ok: false as const, error: 'Selector is required.' }
    if (!parsed.ok) throw Object.assign(new Error(parsed.error), { code: 'invalid_argument' })
  } else {
    throw Object.assign(new Error(`Unsupported constraint scope "${String(input.scope)}".`), { code: 'invalid_argument' })
  }

  const now = new Date().toISOString()
  const id = `bcon_${randomUUID()}`
  const next: BotBehaviorUserConstraint = {
    id,
    botId,
    scope: input.scope,
    ...(input.eventType ? { eventType: input.eventType } : {}),
    ...(input.behaviorId ? { behaviorId: input.behaviorId } : {}),
    ...(typeof input.enabled === 'boolean' ? { enabled: input.enabled } : {}),
    ...(input.selector ? { selector: input.selector } : {}),
    source: authority.source,
    ...(authority.sourceRef ? { sourceRef: authority.sourceRef } : {}),
    ...(authority.reason ? { reason: authority.reason } : {}),
    createdAt: now,
  }
  const updated = getStoredUserConstraints(db, botId).map((item) =>
    !item.supersededAt && sameConstraintScope(item, next)
      ? { ...item, supersededAt: now, supersededBy: id }
      : item,
  )
  const active = updated.filter((item) => !item.supersededAt)
  const superseded = updated.filter((item) => Boolean(item.supersededAt)).slice(-99)
  setBotKv(db, botId, BEHAVIORS_CONSTRAINTS_KV_KEY, [...superseded, ...active, next])
  return next
}

export type ParsedUserConstraintDirective =
  | { kind: 'set'; command: boolean; scope: 'event_node'; eventType: BotPipelineEventType; behaviorId: string; enabled: boolean }
  | { kind: 'set'; command: boolean; scope: 'behavior_version'; behaviorId: string; selector: BotBehaviorVersionSelector }
  | { kind: 'set'; command: boolean; scope: 'base_version'; selector: BotBehaviorVersionSelector }
  | { kind: 'clear'; command: boolean; constraintId?: string; behaviorId?: string; eventType?: BotPipelineEventType }

export function parseUserBehaviorConstraintDirective(text: string): ParsedUserConstraintDirective | null {
  const trimmed = text.trim()
  if (!trimmed || /[?？"“”'‘’]/.test(trimmed)) return null

  const cmdMatch = /^\/behavior-constraint\s+(.+)$/i.exec(trimmed)
  if (cmdMatch) {
    const rest = cmdMatch[1]!.trim()
    const toggleMatch = /^(disable|enable)\s+([a-z0-9][a-z0-9_-]*)\s+on\s+([a-z_]+)$/i.exec(rest)
    if (toggleMatch) {
      const enabled = toggleMatch[1]!.toLowerCase() === 'enable'
      const behaviorId = toggleMatch[2]!
      const eventType = toggleMatch[3]! as BotPipelineEventType
      if (isValidBehaviorId(behaviorId) && BOT_PIPELINE_EVENT_TYPES.includes(eventType)) {
        return { kind: 'set', command: true, scope: 'event_node', eventType, behaviorId, enabled }
      }
    }
    const pinMatch = /^pin\s+([a-z0-9][a-z0-9_-]*)\s+(\S+)$/i.exec(rest)
    if (pinMatch) {
      const behaviorId = pinMatch[1]!
      const parsed = parseVersionSelector(pinMatch[2]!)
      if (isValidBehaviorId(behaviorId) && parsed.ok) {
        return { kind: 'set', command: true, scope: 'behavior_version', behaviorId, selector: parsed.normalized }
      }
    }
    const baseMatch = /^base\s+(\S+)$/i.exec(rest)
    if (baseMatch) {
      const parsed = parseVersionSelector(baseMatch[1]!)
      if (parsed.ok) {
        return { kind: 'set', command: true, scope: 'base_version', selector: parsed.normalized }
      }
    }
    const clearIdMatch = /^clear\s+(bcon_[a-z0-9-]+)$/i.exec(rest)
    if (clearIdMatch) {
      return { kind: 'clear', command: true, constraintId: clearIdMatch[1]! }
    }
    const clearTargetMatch = /^clear\s+([a-z0-9][a-z0-9_-]*)(?:\s+on\s+([a-z_]+))?$/i.exec(rest)
    if (clearTargetMatch) {
      const behaviorId = clearTargetMatch[1]!
      const eventType = clearTargetMatch[2] as BotPipelineEventType | undefined
      if (isValidBehaviorId(behaviorId) && (!eventType || BOT_PIPELINE_EVENT_TYPES.includes(eventType))) {
        return { kind: 'clear', command: true, behaviorId, ...(eventType ? { eventType } : {}) }
      }
    }
    return null
  }

  const englishToggle = /^(?:please\s+)?(disable|enable)\s+`?([a-z0-9][a-z0-9_-]*)`?\s+on\s+`?([a-z_]+)`?[.!]?$/i.exec(trimmed)
  if (englishToggle) {
    const enabled = englishToggle[1]!.toLowerCase() === 'enable'
    const behaviorId = englishToggle[2]!
    const eventType = englishToggle[3]! as BotPipelineEventType
    if (isValidBehaviorId(behaviorId) && BOT_PIPELINE_EVENT_TYPES.includes(eventType)) {
      return { kind: 'set', command: false, scope: 'event_node', eventType, behaviorId, enabled }
    }
  }
  const englishPin = /^(?:please\s+)?(?:pin|keep)\s+`?([a-z0-9][a-z0-9_-]*)`?\s+(?:to|at)\s+`?((?:\^)?\d+\.\d+\.\d+|latest)`?[.!]?$/i.exec(trimmed)
  if (englishPin) {
    const behaviorId = englishPin[1]!
    const parsed = parseVersionSelector(englishPin[2]!)
    if (isValidBehaviorId(behaviorId) && parsed.ok) {
      return { kind: 'set', command: false, scope: 'behavior_version', behaviorId, selector: parsed.normalized }
    }
  }
  const englishClear = /^(?:please\s+)?(?:lift|clear|remove)\s+(?:the\s+)?constraint\s+on\s+`?([a-z0-9][a-z0-9_-]*)`?(?:\s+on\s+`?([a-z_]+)`?)?[.!]?$/i.exec(trimmed)
  if (englishClear) {
    const behaviorId = englishClear[1]!
    const eventType = englishClear[2] as BotPipelineEventType | undefined
    if (isValidBehaviorId(behaviorId) && (!eventType || BOT_PIPELINE_EVENT_TYPES.includes(eventType))) {
      return { kind: 'clear', command: false, behaviorId, ...(eventType ? { eventType } : {}) }
    }
  }

  const zhToggleEventFirst = /^(?:请)?在\s*`?([a-z_]+)`?\s*(?:上|事件上)?\s*(禁用|关闭|停用|启用|开启)\s*`?([a-z0-9][a-z0-9_-]*)`?[。！!]?$/i.exec(trimmed)
  if (zhToggleEventFirst) {
    const eventType = zhToggleEventFirst[1]! as BotPipelineEventType
    const verb = zhToggleEventFirst[2]!
    const enabled = verb === '启用' || verb === '开启'
    const behaviorId = zhToggleEventFirst[3]!
    if (isValidBehaviorId(behaviorId) && BOT_PIPELINE_EVENT_TYPES.includes(eventType)) {
      return { kind: 'set', command: false, scope: 'event_node', eventType, behaviorId, enabled }
    }
  }
  const zhToggleActionFirst = /^(?:请)?(禁用|关闭|停用|启用|开启)\s*`?([a-z_]+)`?\s*(?:上的|事件的|的)\s*`?([a-z0-9][a-z0-9_-]*)`?[。！!]?$/i.exec(trimmed)
  if (zhToggleActionFirst) {
    const verb = zhToggleActionFirst[1]!
    const enabled = verb === '启用' || verb === '开启'
    const eventType = zhToggleActionFirst[2]! as BotPipelineEventType
    const behaviorId = zhToggleActionFirst[3]!
    if (isValidBehaviorId(behaviorId) && BOT_PIPELINE_EVENT_TYPES.includes(eventType)) {
      return { kind: 'set', command: false, scope: 'event_node', eventType, behaviorId, enabled }
    }
  }
  const zhPin = /^(?:请)?(?:将|把)?\s*`?([a-z0-9][a-z0-9_-]*)`?\s*(?:版本)?(?:固定到|锁定到|固定为|锁定为)\s*`?((?:\^)?\d+\.\d+\.\d+|latest)`?[。！!]?$/i.exec(trimmed)
  if (zhPin) {
    const behaviorId = zhPin[1]!
    const parsed = parseVersionSelector(zhPin[2]!)
    if (isValidBehaviorId(behaviorId) && parsed.ok) {
      return { kind: 'set', command: false, scope: 'behavior_version', behaviorId, selector: parsed.normalized }
    }
  }
  const zhClear = /^(?:请)?(?:解除|取消|清除)\s*`?([a-z0-9][a-z0-9_-]*)`?(?:\s*在\s*`?([a-z_]+)`?\s*(?:上的|上)?)?\s*(?:的)?约束[。！!]?$/i.exec(trimmed)
  if (zhClear) {
    const behaviorId = zhClear[1]!
    const eventType = zhClear[2] as BotPipelineEventType | undefined
    if (isValidBehaviorId(behaviorId) && (!eventType || BOT_PIPELINE_EVENT_TYPES.includes(eventType))) {
      return { kind: 'clear', command: false, behaviorId, ...(eventType ? { eventType } : {}) }
    }
  }
  return null
}

const TRUSTED_USER_PRINCIPAL_KINDS = new Set<BotHomePrincipal['kind']>(['desktop_window', 'paired_phone', 'controller_desktop'])

function validateDirectiveTarget(
  directive: Extract<ParsedUserConstraintDirective, { kind: 'set' }>,
  context?: { catalog?: BotBehaviorCatalog; behaviorsDir?: string; runningLock?: BotBehaviorReleaseLock | null },
): string | null {
  if (!context?.catalog) return null
  const catalog = context.catalog
  const lock = context.runningLock ?? null
  if (directive.scope === 'base_version') {
    const baseVersions = [
      ...catalog.bases.map((b) => b.version),
      ...(lock?.base?.version ? [lock.base.version] : []),
    ]
    if (!baseVersions.some((v) => matchesVersionSelector(v, directive.selector))) {
      return `No available base pipeline version matches "${directive.selector}".`
    }
    return null
  }
  if (directive.scope === 'behavior_version') {
    const matchingEntries = catalog.behaviors.filter((b) => b.id === directive.behaviorId)
    const lockedDep = lock?.dependencies[directive.behaviorId]
    const knownVersions = [
      ...matchingEntries.map((b) => b.version),
      ...(lockedDep?.source === 'builtin' && lockedDep.version ? [lockedDep.version] : []),
    ]
    if (knownVersions.length === 0) {
      return `Unknown built-in behavior "${directive.behaviorId}".`
    }
    if (!knownVersions.some((v) => matchesVersionSelector(v, directive.selector))) {
      return `Behavior "${directive.behaviorId}" has no available version matching "${directive.selector}".`
    }
    return null
  }
  const knownIds = new Set<string>(catalog.behaviors.map((b) => b.id))
  if (lock) {
    for (const id of Object.keys(lock.dependencies)) knownIds.add(id)
  }
  if (context.behaviorsDir && existsSync(context.behaviorsDir)) {
    for (const id of Object.keys(readLocalBehaviorFiles(context.behaviorsDir))) knownIds.add(id)
  }
  if (!knownIds.has(directive.behaviorId)) {
    return `Unknown behavior "${directive.behaviorId}".`
  }
  return null
}

export function applyStoredUserMessageDirective(
  db: Database.Database,
  botId: string,
  input: {
    text: string
    entryId: string
    requestId: string
    principal?: BotHomePrincipal
    source?: BotHomeRequestSource
    trustedDirectUser: boolean
  },
  context?: { catalog?: BotBehaviorCatalog; behaviorsDir?: string; runningLock?: BotBehaviorReleaseLock | null },
): { matched: boolean; command: boolean; summary?: string; recorded?: BotBehaviorUserConstraint; clearedCount?: number } {
  if (!input.trustedDirectUser || input.source !== 'user') return { matched: false, command: false }
  if (!input.principal || !TRUSTED_USER_PRINCIPAL_KINDS.has(input.principal.kind)) return { matched: false, command: false }
  const directive = parseUserBehaviorConstraintDirective(input.text)
  if (!directive) return { matched: false, command: false }
  const authority: HostConstraintAuthority = {
    hostAuthorized: true,
    source: 'user_message',
    sourceRef: input.entryId || input.requestId,
    reason: input.text.trim().slice(0, 240),
  }
  if (directive.kind === 'set') {
    const targetError = validateDirectiveTarget(directive, context)
    if (targetError) {
      return {
        matched: directive.command,
        command: directive.command,
        summary: `Constraint ignored: ${targetError}`,
      }
    }
    const recorded = recordStoredUserConstraint(db, botId, directive, authority)
    const summary =
      directive.scope === 'event_node'
        ? `Recorded user constraint: ${directive.enabled ? 'enable' : 'disable'} ${directive.behaviorId} on ${directive.eventType}.`
        : directive.scope === 'behavior_version'
          ? `Recorded user constraint: pin ${directive.behaviorId} to ${directive.selector}.`
          : `Recorded user constraint: pin base pipeline to ${directive.selector}.`
    return { matched: true, command: directive.command, summary, recorded }
  }
  const active = getActiveStoredConstraints(db, botId)
  let clearedCount = 0
  for (const item of active) {
    const matches =
      (directive.constraintId && item.id === directive.constraintId) ||
      (!directive.constraintId &&
        item.behaviorId === directive.behaviorId &&
        (!directive.eventType || item.eventType === directive.eventType))
    if (matches && clearStoredUserConstraint(db, botId, item.id, authority)) {
      clearedCount += 1
    }
  }
  const summary =
    clearedCount > 0
      ? `Cleared ${clearedCount} user constraint(s).`
      : 'No matching active user constraint found.'
  return { matched: true, command: directive.command, summary, clearedCount }
}

export function clearStoredUserConstraint(
  db: Database.Database,
  botId: string,
  constraintId: string,
  authority: HostConstraintAuthority,
): boolean {
  if (!authority?.hostAuthorized) {
    throw Object.assign(new Error('Host authorization is required to lift user constraints.'), { code: 'permission_denied' })
  }
  const now = new Date().toISOString()
  let found = false
  const updated = getStoredUserConstraints(db, botId).map((item) => {
    if (item.id === constraintId && !item.supersededAt) {
      found = true
      return { ...item, supersededAt: now, supersededBy: authority.sourceRef ?? 'user_clear' }
    }
    return item
  })
  if (found) setBotKv(db, botId, BEHAVIORS_CONSTRAINTS_KV_KEY, updated)
  return found
}

export function getPendingDraftConstraints(db: Database.Database, botId: string): PendingDraftConstraint[] {
  const raw = getBotKv(db, botId, BEHAVIORS_PENDING_CONSTRAINTS_KV_KEY)
  return Array.isArray(raw) ? (raw as PendingDraftConstraint[]) : []
}

export function stagePendingDraftConstraint(
  db: Database.Database,
  botId: string,
  pending: PendingDraftConstraint,
): void {
  const existing = getPendingDraftConstraints(db, botId).filter(
    (item) => !(item.eventType === pending.eventType && item.behaviorId === pending.behaviorId),
  )
  setBotKv(db, botId, BEHAVIORS_PENDING_CONSTRAINTS_KV_KEY, [...existing, pending])
}

export function discardPendingDraftConstraints(db: Database.Database, botId: string): void {
  deleteBotKv(db, botId, BEHAVIORS_PENDING_CONSTRAINTS_KV_KEY)
}

export function promotePendingDraftConstraints(
  db: Database.Database,
  botId: string,
  deployedPipeline: BotPipelineManifest,
  authority: HostConstraintAuthority,
): BotBehaviorUserConstraint[] {
  const pending = getPendingDraftConstraints(db, botId)
  if (pending.length === 0) return []
  const promoted: BotBehaviorUserConstraint[] = []
  for (const item of pending) {
    const nodes = flattenPipelineNodes(deployedPipeline[item.eventType] ?? [])
    const node = nodes.find((n) => n.id === item.behaviorId)
    const actualEnabled = node ? node.enabled !== false : false
    if (actualEnabled !== item.enabled) continue
    promoted.push(
      recordStoredUserConstraint(
        db,
        botId,
        {
          scope: 'event_node',
          eventType: item.eventType,
          behaviorId: item.behaviorId,
          enabled: item.enabled,
        },
        {
          hostAuthorized: true,
          source: authority.source,
          sourceRef: item.sourceRef ?? authority.sourceRef,
          reason: item.reason ?? authority.reason,
        },
      ),
    )
  }
  discardPendingDraftConstraints(db, botId)
  return promoted
}

export function computeCatalogSuppressionKey(deployedCommit: string, catalog: BotBehaviorCatalog): string {
  return `rollback:${createHash('sha256')
    .update(
      canonicalJson({
        deployed: deployedCommit,
        bases: catalog.bases.map((b) => `${b.id}@${b.version}:${b.digest}`).sort(compareCodeUnits),
        behaviors: catalog.behaviors.map((b) => `${b.id}@${b.version}:${b.digest}`).sort(compareCodeUnits),
      }),
    )
    .digest('hex')}`
}

export function computeLockFingerprint(lock: BotBehaviorReleaseLock | null): string | null {
  if (!lock) return null
  const deps: Record<string, string> = {}
  for (const id of Object.keys(lock.dependencies).sort(compareCodeUnits)) {
    const d = lock.dependencies[id]!
    deps[id] = `${d.source}:${d.version ?? 'local'}:${d.digest}`
  }
  return createHash('sha256')
    .update(
      canonicalJson({
        base: lock.base ? `${lock.base.id}@${lock.base.version}:${lock.base.digest}` : null,
        dependencies: deps,
        effectivePipelineDigest: lock.effectivePipelineDigest,
      }),
    )
    .digest('hex')
}

export function detectSilentDowngrade(
  previousLock: BotBehaviorReleaseLock | null,
  nextLock: BotBehaviorReleaseLock | null,
): string | null {
  if (!previousLock || !nextLock) return null
  if (
    previousLock.base &&
    nextLock.base &&
    previousLock.base.id === nextLock.base.id &&
    semver.lt(nextLock.base.version, previousLock.base.version)
  ) {
    return `Refusing silent downgrade of base "${nextLock.base.id}" from ${previousLock.base.version} to ${nextLock.base.version}.`
  }
  for (const id of Object.keys(previousLock.dependencies).sort(compareCodeUnits)) {
    const prev = previousLock.dependencies[id]!
    const next = nextLock.dependencies[id]
    if (
      prev.source === 'builtin' &&
      next?.source === 'builtin' &&
      prev.version &&
      next.version &&
      (prev.catalogId ?? prev.id) === (next.catalogId ?? next.id) &&
      semver.lt(next.version, prev.version)
    ) {
      return `Refusing silent downgrade of behavior "${id}" from ${prev.version} to ${next.version}.`
    }
  }
  return null
}

export function listCatalogVersionsSummary(catalog: BotBehaviorCatalog) {
  const baseMap = new Map<string, { id: string; versions: string[]; hostApiVersion: string }>()
  for (const base of catalog.bases) {
    const entry = baseMap.get(base.id) ?? { id: base.id, versions: [], hostApiVersion: base.hostApiVersion }
    entry.versions.push(base.version)
    baseMap.set(base.id, entry)
  }
  for (const item of baseMap.values()) item.versions.sort(semver.rcompare)

  const behaviorMap = new Map<string, { id: string; versions: string[]; supportedEvents: BotPipelineEventType[]; hostApiVersion: string }>()
  for (const b of catalog.behaviors) {
    const entry = behaviorMap.get(b.id) ?? {
      id: b.id,
      versions: [],
      supportedEvents: [...b.supportedEvents],
      hostApiVersion: b.hostApiVersion,
    }
    entry.versions.push(b.version)
    behaviorMap.set(b.id, entry)
  }
  for (const item of behaviorMap.values()) item.versions.sort(semver.rcompare)

  return {
    hostApiVersion: catalog.hostApiVersion,
    bases: [...baseMap.values()].sort((a, b) => compareCodeUnits(a.id, b.id)),
    behaviors: [...behaviorMap.values()].sort((a, b) => compareCodeUnits(a.id, b.id)),
  }
}

export function mergeManifestIntoDeclaration(
  currentDeclaration: BotPipelineDeclaration,
  targetManifest: BotPipelineManifest,
  behaviorsDir: string,
  catalog: BotBehaviorCatalog,
  retainedCatalog?: Partial<BotBehaviorCatalog>,
): BotPipelineDeclaration {
  const localFiles = readLocalBehaviorFiles(behaviorsDir)
  const baseEntries = [...catalog.bases, ...(retainedCatalog?.bases ?? [])]
  const baseEntry = currentDeclaration.extends
    ? baseEntries
        .filter((b) => b.id === currentDeclaration.extends!.id)
        .sort((a, b) => semver.rcompare(a.version, b.version))[0] ?? null
    : null

  const dependencies: Record<string, BotBehaviorDependencySpec> = {
    ...(currentDeclaration.dependencies ?? {}),
  }
  const baseDefaults = new Set(Object.keys(baseEntry?.defaultDependencies ?? {}))
  for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
    for (const node of flattenPipelineNodes(targetManifest[eventType] ?? [])) {
      if (dependencies[node.id]) continue
      if (localFiles[node.id]) {
        dependencies[node.id] = { source: 'local' }
      } else if (!baseDefaults.has(node.id)) {
        const builtin = catalog.behaviors.find((b) => b.id === node.id)
        if (builtin) {
          dependencies[node.id] = { source: 'builtin', version: 'latest' }
        } else {
          dependencies[node.id] = { source: 'local' }
        }
      }
    }
  }

  const events: Partial<Record<BotPipelineEventType, BotPipelineEventOverride>> = {}
  for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
    const baseSteps = baseEntry?.events[eventType]
    const targetSteps = targetManifest[eventType]
    if (!baseEntry) {
      if (targetSteps !== undefined) events[eventType] = { replace: targetSteps }
      continue
    }
    if ((baseSteps ?? []).length === 0 && (targetSteps ?? []).length === 0) continue
    const inferred = inferPipelineEventOverride(eventType, baseSteps, targetSteps)
    if (inferred.kind === 'edits' || inferred.kind === 'replace') {
      events[eventType] = inferred.override
    }
  }

  return {
    schemaVersion: 2,
    extends: currentDeclaration.extends,
    ...(Object.keys(dependencies).length > 0 ? { dependencies } : {}),
    ...(Object.keys(events).length > 0 ? { events } : {}),
  }
}

export function applyDeclarationToggle(
  behaviorsDir: string,
  eventType: BotPipelineEventType,
  behaviorId: string,
  enabled: boolean,
  catalog: BotBehaviorCatalog,
  runningLock: BotBehaviorReleaseLock | null,
): BotPipelineInput {
  const current = readPipelineInput(behaviorsDir)
  if (!current.ok) throw new Error(`pipeline.json: ${current.error}`)
  if (!isPipelineDeclaration(current.value)) {
    const manifest: BotPipelineManifest = { ...current.value }
    const updateSteps = (steps: BotPipelineStep[]): BotPipelineStep[] =>
      steps.map((step) => {
        if (typeof step === 'string') return step === behaviorId ? (enabled ? behaviorId : { id: behaviorId, enabled: false }) : step
        if ('parallel' in step) return { parallel: step.parallel.map(updateSteps) }
        return step.id === behaviorId ? (enabled ? behaviorId : { id: behaviorId, enabled: false }) : step
      })
    manifest[eventType] = updateSteps(manifest[eventType] ?? [])
    return manifest
  }

  const decl = current.value
  const existingOverride = decl.events?.[eventType]
  let nextOverride: BotPipelineEventOverride
  if (existingOverride && 'replace' in existingOverride) {
    const updateSteps = (steps: BotPipelineStep[]): BotPipelineStep[] =>
      steps.map((step) => {
        if (typeof step === 'string') return step === behaviorId ? (enabled ? behaviorId : { id: behaviorId, enabled: false }) : step
        if ('parallel' in step) return { parallel: step.parallel.map(updateSteps) }
        return step.id === behaviorId ? (enabled ? behaviorId : { id: behaviorId, enabled: false }) : step
      })
    nextOverride = { replace: updateSteps(existingOverride.replace) }
  } else {
    const prevEdits = (existingOverride && 'edits' in existingOverride ? existingOverride.edits : []).filter(
      (edit) => !('setEnabled' in edit && edit.setEnabled === behaviorId),
    )
    const candidateEdits: BotPipelineEventEdit[] = [...prevEdits, { setEnabled: behaviorId, enabled }]
    const resolvedBase = resolveBotPipeline({
      declaration: { ...decl, events: { ...(decl.events ?? {}), [eventType]: { edits: prevEdits } } },
      catalog,
      retainedCatalog: extractRetainedCatalogFromLock(runningLock),
      localFiles: readLocalBehaviorFiles(behaviorsDir),
      requireMessageReceived: false,
    })
    const alreadyMatches =
      resolvedBase.ok &&
      flattenPipelineNodes(resolvedBase.value.effectivePipeline[eventType] ?? []).some(
        (n) => n.id === behaviorId && (n.enabled !== false) === enabled,
      )
    nextOverride = { edits: alreadyMatches ? prevEdits : candidateEdits }
  }

  const nextEvents: Partial<Record<BotPipelineEventType, BotPipelineEventOverride>> = {
    ...(decl.events ?? {}),
  }
  if ('edits' in nextOverride && nextOverride.edits.length === 0) {
    delete nextEvents[eventType]
  } else {
    nextEvents[eventType] = nextOverride
  }

  return {
    schemaVersion: 2,
    extends: decl.extends,
    ...(decl.dependencies && Object.keys(decl.dependencies).length > 0 ? { dependencies: decl.dependencies } : {}),
    ...(Object.keys(nextEvents).length > 0 ? { events: nextEvents } : {}),
  }
}

export interface ConfigureDraftInput {
  base?: BotPipelineBaseRef | null
  dependencies?: Record<string, BotBehaviorDependencySpec | null>
  eventType?: BotPipelineEventType
  edits?: BotPipelineEventEdit[]
  replace?: BotPipelineStep[]
  clearEventOverride?: boolean
}

function requireDraftDeclaration(behaviorsDir: string): BotPipelineDeclaration {
  const raw = readPipelineInput(behaviorsDir)
  if (!raw.ok) {
    throw Object.assign(new Error(`Cannot modify draft: pipeline.json is invalid (${raw.error}).`), {
      code: 'failed_precondition',
    })
  }
  if (!isPipelineDeclaration(raw.value)) {
    throw Object.assign(
      new Error('Cannot modify draft: pipeline.json uses legacy v1 manifest format. Migrate or convert it to schemaVersion 2 first.'),
      { code: 'failed_precondition' },
    )
  }
  return raw.value
}

function moveDirSafely(src: string, dst: string): void {
  mkdirSync(dirname(dst), { recursive: true })
  try {
    renameSync(src, dst)
  } catch {
    cpSync(src, dst, { recursive: true })
    rmSync(src, { recursive: true, force: true })
  }
}

export function configureDraftDeclarationFiles(
  behaviorsDir: string,
  input: ConfigureDraftInput,
  catalog: BotBehaviorCatalog,
  runningLock: BotBehaviorReleaseLock | null,
  constraints: BotBehaviorUserConstraint[],
): { declaration: BotPipelineDeclaration; effectivePipeline: BotPipelineManifest; lock: BotBehaviorReleaseLock } {
  const baseDecl = requireDraftDeclaration(behaviorsDir)

  const nextBase = input.base !== undefined ? input.base : baseDecl.extends
  const nextDeps: Record<string, BotBehaviorDependencySpec> = { ...(baseDecl.dependencies ?? {}) }
  if (input.dependencies) {
    for (const [id, spec] of Object.entries(input.dependencies)) {
      if (spec === null) delete nextDeps[id]
      else nextDeps[id] = spec
    }
  }
  const nextEvents: Partial<Record<BotPipelineEventType, BotPipelineEventOverride>> = {
    ...(baseDecl.events ?? {}),
  }
  if (input.eventType) {
    if (input.clearEventOverride) {
      delete nextEvents[input.eventType]
    } else if (input.replace !== undefined) {
      nextEvents[input.eventType] = { replace: input.replace }
    } else if (input.edits !== undefined) {
      nextEvents[input.eventType] = { edits: input.edits }
    }
  }

  const candidate: BotPipelineDeclaration = {
    schemaVersion: 2,
    extends: nextBase,
    ...(Object.keys(nextDeps).length > 0 ? { dependencies: nextDeps } : {}),
    ...(Object.keys(nextEvents).length > 0 ? { events: nextEvents } : {}),
  }
  const checked = validatePipelineDeclaration(candidate)
  if (!checked.ok) throw Object.assign(new Error(checked.error.message), { resolutionError: checked.error })

  const resolved = resolveBotPipeline({
    declaration: checked.value,
    catalog,
    retainedCatalog: extractRetainedCatalogFromLock(runningLock),
    localFiles: readLocalBehaviorFiles(behaviorsDir),
    constraints,
  })
  if (!resolved.ok) throw Object.assign(new Error(resolved.error.message), { resolutionError: resolved.error })
  const constraintBlock = resolved.value.lock.blockedUpgrades?.find((item) => item.code === 'constraint_conflict')
  if (constraintBlock && detectSilentDowngrade(runningLock, resolved.value.lock)) {
    throw Object.assign(new Error(constraintBlock.reason), {
      resolutionError: {
        code: 'constraint_conflict',
        message: constraintBlock.reason,
        ...(constraintBlock.eventType ? { eventType: constraintBlock.eventType } : {}),
        behaviorId: constraintBlock.id,
        ...(constraintBlock.requirement ? { requirement: constraintBlock.requirement } : {}),
      },
    })
  }

  writePipelineInput(behaviorsDir, checked.value)
  return {
    declaration: checked.value,
    effectivePipeline: resolved.value.effectivePipeline,
    lock: resolved.value.lock,
  }
}

export function forkBehaviorInDraft(
  behaviorsDir: string,
  targetId: string,
  catalog: BotBehaviorCatalog,
  runningLock: BotBehaviorReleaseLock | null,
): { behaviorId: string; files: string[]; upstreamVersion: string; upstreamDigest: string } {
  if (!isValidBehaviorId(targetId)) throw new Error(`Invalid behavior id "${targetId}".`)
  const decl = requireDraftDeclaration(behaviorsDir)
  const localDir = join(behaviorsDir, targetId)
  if (existsSync(localDir)) {
    throw Object.assign(
      new Error(`Local behavior "${targetId}" already exists in the draft. Edit it directly or run use_upstream before forking again.`),
      { code: 'already_exists' },
    )
  }

  const draftResolved = resolveBotPipeline({
    declaration: decl,
    catalog,
    retainedCatalog: extractRetainedCatalogFromLock(runningLock),
    localFiles: readLocalBehaviorFiles(behaviorsDir),
    requireMessageReceived: false,
  })
  const draftDep = draftResolved.ok ? draftResolved.value.lock.dependencies[targetId] : undefined
  const lockedDep = runningLock?.dependencies[targetId]
  const chosenDep =
    draftDep && draftDep.source === 'builtin' && draftDep.version
      ? draftDep
      : lockedDep && lockedDep.source === 'builtin' && lockedDep.version
        ? lockedDep
        : null

  let files: Record<string, string> | null = null
  let upstreamId = targetId
  let upstreamVersion = ''
  let upstreamDigest = ''

  if (chosenDep && chosenDep.version) {
    files = chosenDep.files
    upstreamId = chosenDep.catalogId ?? targetId
    upstreamVersion = chosenDep.version
    upstreamDigest = chosenDep.digest
  } else {
    const entry = catalog.behaviors
      .filter((b) => b.id === targetId)
      .sort((a, b) => semver.rcompare(a.version, b.version))[0]
    if (!entry) throw new Error(`Built-in behavior "${targetId}" is not available to fork.`)
    files = entry.files
    upstreamId = entry.id
    upstreamVersion = entry.version
    upstreamDigest = entry.digest
  }

  const written: string[] = []
  for (const relPath of Object.keys(files).sort(compareCodeUnits)) {
    const abs = join(behaviorsDir, targetId, relPath)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, files[relPath]!, 'utf8')
    written.push(`${targetId}/${relPath}`)
  }

  const nextDecl: BotPipelineDeclaration = {
    schemaVersion: 2,
    extends: decl.extends,
    dependencies: {
      ...(decl.dependencies ?? {}),
      [targetId]: {
        source: 'local',
        provenance: {
          upstreamId,
          upstreamVersion,
          upstreamDigest,
          forkedAt: new Date().toISOString(),
        },
      },
    },
    ...(decl.events ? { events: decl.events } : {}),
  }
  try {
    writePipelineInput(behaviorsDir, nextDecl)
  } catch (err) {
    rmSync(localDir, { recursive: true, force: true })
    throw err
  }
  return { behaviorId: targetId, files: written, upstreamVersion, upstreamDigest }
}

export function restoreUpstreamBehaviorInDraft(
  behaviorsDir: string,
  targetId: string,
  version: BotBehaviorVersionSelector,
  catalog: BotBehaviorCatalog,
  runningLock: BotBehaviorReleaseLock | null,
  constraints: BotBehaviorUserConstraint[],
): { declaration: BotPipelineDeclaration; lock: BotBehaviorReleaseLock; backupPath?: string } {
  if (!isValidBehaviorId(targetId)) throw new Error(`Invalid behavior id "${targetId}".`)
  const parsed = parseVersionSelector(version)
  if (!parsed.ok) throw new Error(parsed.error)

  const decl = requireDraftDeclaration(behaviorsDir)

  const nextDeps: Record<string, BotBehaviorDependencySpec> = {
    ...(decl.dependencies ?? {}),
    [targetId]: { source: 'builtin', version: parsed.normalized },
  }
  const nextDecl: BotPipelineDeclaration = {
    schemaVersion: 2,
    extends: decl.extends,
    dependencies: nextDeps,
    ...(decl.events ? { events: decl.events } : {}),
  }

  const nextLocals = { ...readLocalBehaviorFiles(behaviorsDir) }
  delete nextLocals[targetId]
  const resolved = resolveBotPipeline({
    declaration: nextDecl,
    catalog,
    retainedCatalog: extractRetainedCatalogFromLock(runningLock),
    localFiles: nextLocals,
    constraints,
  })
  if (!resolved.ok) throw Object.assign(new Error(resolved.error.message), { resolutionError: resolved.error })

  const localDir = join(behaviorsDir, targetId)
  let backupPath: string | undefined
  if (existsSync(localDir)) {
    const backupRoot = join(dirname(behaviorsDir), '.behaviors-backups')
    backupPath = join(backupRoot, `${targetId}-${Date.now()}-${randomUUID().slice(0, 8)}`)
    moveDirSafely(localDir, backupPath)
  }
  try {
    writePipelineInput(behaviorsDir, nextDecl)
  } catch (err) {
    if (backupPath && existsSync(backupPath) && !existsSync(localDir)) {
      moveDirSafely(backupPath, localDir)
    }
    throw err
  }
  return { declaration: nextDecl, lock: resolved.value.lock, ...(backupPath ? { backupPath } : {}) }
}

export function markStoredDiagnosticSurfaced(
  db: Database.Database,
  botId: string,
  diagnosticId: string,
  reviewSessionId: string,
): void {
  const raw = getBotKv(db, botId, BEHAVIORS_DIAGNOSTIC_KV_KEY)
  if (!raw || typeof raw !== 'object') return
  const diag = raw as BotBehaviorUpdateDiagnostic
  if (diag.id !== diagnosticId) return
  const existing = diag.surfacedInReviewIds ?? []
  if (existing.includes(reviewSessionId)) return
  setBotKv(db, botId, BEHAVIORS_DIAGNOSTIC_KV_KEY, {
    ...diag,
    surfacedInReviewIds: [...existing.slice(-9), reviewSessionId],
  })
}
