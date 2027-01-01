import { createHash } from 'node:crypto'
import semver from 'semver'
import type {
  BotBehaviorCatalog,
  BotBehaviorCatalogEntry,
  BotPipelineBaseCatalogEntry,
  BotPipelineDeclaration,
  BotPipelineEventType,
  BotPipelineManifest,
} from '@superone/shared/bot-program'
import {
  INITIAL_DISPATCH_BEHAVIOR_SOURCE,
  INITIAL_DISPATCH_TEST_SOURCE,
  INITIAL_EVOLUTION_BEHAVIOR_SOURCE,
  INITIAL_EVOLUTION_MESSAGE_SOURCE,
  INITIAL_EVOLUTION_MESSAGE_TEST_SOURCE,
  INITIAL_EVOLUTION_SESSION_SETTLED_SOURCE,
  INITIAL_EVOLUTION_SESSION_SETTLED_TEST_SOURCE,
  INITIAL_EVOLUTION_SHARED_SOURCE,
  INITIAL_SESSION_ROUTER_BEHAVIOR_SOURCE,
  INITIAL_SESSION_ROUTER_TEST_SOURCE,
} from './behavior-templates'

export const BOT_HOST_API_VERSION = '1.0.0'
export const BOT_DEFAULT_BASE_ID = '@superone/default'
export const BOT_DEFAULT_BASE_VERSION = '1.0.0'
export const BOT_SESSION_ROUTER_VERSION = '1.0.0'
export const BOT_DISPATCH_VERSION = '1.0.0'
export const BOT_EVOLUTION_VERSION = '1.0.0'

export const BOT_DECLARATION_FILE = '.pipeline-declaration.json'
export const BOT_LOCK_FILE = '.pipeline-lock.json'
export const BOT_RELEASE_METADATA_FILE = '.pipeline-release.json'
export const BOT_ACTION_SNAPSHOTS_DIR = '.action-snapshots'

export const BOT_GENERATED_BEHAVIOR_ENTRIES = new Set([
  BOT_DECLARATION_FILE,
  BOT_LOCK_FILE,
  BOT_RELEASE_METADATA_FILE,
  BOT_ACTION_SNAPSHOTS_DIR,
])

export const DEFAULT_BASE_PIPELINE_EVENTS: BotPipelineManifest = {
  message_received: ['evolution', 'session-router', 'dispatch'],
  message_routed: [],
  message_posted: [],
  turn_finished: [],
  session_created: ['session-router'],
  session_settled: ['evolution'],
}

export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort(compareCodeUnits)) {
      const next = (value as Record<string, unknown>)[key]
      if (next !== undefined) out[key] = canonicalize(next)
    }
    return out
  }
  return value
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value))
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function computeFilesDigest(files: Record<string, string>): string {
  const entries = Object.keys(files)
    .sort(compareCodeUnits)
    .map((relPath) => [relPath, files[relPath] ?? ''])
  return sha256Hex(JSON.stringify(entries))
}

export function computeActionSnapshotFilesDigest(files: Record<string, string>): string {
  const prefix = `${BOT_ACTION_SNAPSHOTS_DIR}/`
  const normalized: Record<string, string> = {}
  for (const relPath of Object.keys(files).sort(compareCodeUnits)) {
    const key = relPath.startsWith(prefix) ? relPath.slice(prefix.length) : relPath
    normalized[key] = files[relPath] ?? ''
  }
  return computeFilesDigest(normalized)
}

export function computePipelineDigest(manifest: BotPipelineManifest): string {
  return sha256Hex(canonicalJson(manifest))
}

export function computeBaseDigest(base: Omit<BotPipelineBaseCatalogEntry, 'digest'>): string {
  return sha256Hex(
    canonicalJson({
      id: base.id,
      version: base.version,
      hostApiVersion: base.hostApiVersion,
      events: base.events,
      defaultDependencies: base.defaultDependencies,
    }),
  )
}

export function computeCatalogDigest(catalog: BotBehaviorCatalog): string {
  const bases = [...catalog.bases]
    .sort((a, b) => compareCodeUnits(a.id, b.id) || semver.compare(a.version, b.version))
    .map((item) => ({
      id: item.id,
      version: item.version,
      digest: item.digest,
      hostApiVersion: item.hostApiVersion,
    }))
  const behaviors = [...catalog.behaviors]
    .sort((a, b) => compareCodeUnits(a.id, b.id) || semver.compare(a.version, b.version))
    .map((item) => ({
      id: item.id,
      version: item.version,
      digest: item.digest,
      hostApiVersion: item.hostApiVersion,
      supportedEvents: [...item.supportedEvents].sort(compareCodeUnits),
      peerRequirements: item.peerRequirements ?? [],
      stateContract: item.stateContract ?? null,
    }))
  return sha256Hex(canonicalJson({ hostApiVersion: catalog.hostApiVersion, bases, behaviors }))
}

export function buildCatalogBehaviorEntry(
  input: Omit<BotBehaviorCatalogEntry, 'digest'>,
): BotBehaviorCatalogEntry {
  const sortedFiles: Record<string, string> = {}
  for (const key of Object.keys(input.files).sort(compareCodeUnits)) {
    sortedFiles[key] = input.files[key]!
  }
  return {
    ...input,
    supportedEvents: [...input.supportedEvents],
    files: sortedFiles,
    digest: computeFilesDigest(sortedFiles),
  }
}

export function buildCatalogBaseEntry(
  input: Omit<BotPipelineBaseCatalogEntry, 'digest'>,
): BotPipelineBaseCatalogEntry {
  const normalized: Omit<BotPipelineBaseCatalogEntry, 'digest'> = {
    id: input.id,
    version: input.version,
    hostApiVersion: input.hostApiVersion,
    events: input.events,
    defaultDependencies: input.defaultDependencies,
  }
  return {
    ...normalized,
    digest: computeBaseDigest(normalized),
  }
}

export function isValidCatalogRelativePath(relPath: string): boolean {
  if (!relPath || relPath.includes('\0') || relPath.includes('\\') || relPath.startsWith('/')) return false
  const parts = relPath.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..' || part === '.git')) return false
  return true
}

export function getBuiltinBehaviorCatalog(): BotBehaviorCatalog {
  const sessionRouter = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: BOT_SESSION_ROUTER_VERSION,
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_created'] as BotPipelineEventType[],
    peerRequirements: [{ behaviorId: 'dispatch', range: '^1.0.0' }],
    stateContract: {
      produces: ['route.single', 'route.multi'],
      requiresConsumerCapabilities: [{ behaviorId: 'dispatch', capabilities: ['route.single', 'route.multi'] }],
    },
    files: {
      'index.ts': INITIAL_SESSION_ROUTER_BEHAVIOR_SOURCE,
      'index.test.ts': INITIAL_SESSION_ROUTER_TEST_SOURCE,
    },
  })

  const dispatch = buildCatalogBehaviorEntry({
    id: 'dispatch',
    version: BOT_DISPATCH_VERSION,
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'] as BotPipelineEventType[],
    peerRequirements: [{ behaviorId: 'session-router', range: '^1.0.0' }],
    stateContract: {
      consumes: ['route.single', 'route.multi'],
    },
    files: {
      'index.ts': INITIAL_DISPATCH_BEHAVIOR_SOURCE,
      'index.test.ts': INITIAL_DISPATCH_TEST_SOURCE,
    },
  })

  const evolution = buildCatalogBehaviorEntry({
    id: 'evolution',
    version: BOT_EVOLUTION_VERSION,
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_settled'] as BotPipelineEventType[],
    files: {
      'index.ts': INITIAL_EVOLUTION_BEHAVIOR_SOURCE,
      'shared.ts': INITIAL_EVOLUTION_SHARED_SOURCE,
      'message_received.ts': INITIAL_EVOLUTION_MESSAGE_SOURCE,
      'message_received.test.ts': INITIAL_EVOLUTION_MESSAGE_TEST_SOURCE,
      'session_settled.ts': INITIAL_EVOLUTION_SESSION_SETTLED_SOURCE,
      'session_settled.test.ts': INITIAL_EVOLUTION_SESSION_SETTLED_TEST_SOURCE,
    },
  })

  const defaultBase = buildCatalogBaseEntry({
    id: BOT_DEFAULT_BASE_ID,
    version: BOT_DEFAULT_BASE_VERSION,
    hostApiVersion: '^1.0.0',
    events: DEFAULT_BASE_PIPELINE_EVENTS,
    defaultDependencies: {
      evolution: { version: 'latest' },
      'session-router': { version: 'latest' },
      dispatch: { version: 'latest' },
    },
  })

  return {
    hostApiVersion: BOT_HOST_API_VERSION,
    bases: [defaultBase],
    behaviors: [dispatch, evolution, sessionRouter],
  }
}

export function defaultBehaviorDeclaration(): BotPipelineDeclaration {
  return {
    schemaVersion: 2,
    extends: { id: BOT_DEFAULT_BASE_ID, version: 'latest' },
  }
}

export interface BotBehaviorCatalogDigestFixture {
  hostApiVersion: string
  bases: Array<{ id: string; version: string; digest: string }>
  behaviors: Array<{ id: string; version: string; digest: string }>
}

export function createCatalogDigestFixture(catalog: BotBehaviorCatalog): BotBehaviorCatalogDigestFixture {
  return {
    hostApiVersion: catalog.hostApiVersion,
    bases: [...catalog.bases]
      .sort((a, b) => compareCodeUnits(a.id, b.id) || semver.compare(a.version, b.version))
      .map(({ id, version, digest }) => ({ id, version, digest })),
    behaviors: [...catalog.behaviors]
      .sort((a, b) => compareCodeUnits(a.id, b.id) || semver.compare(a.version, b.version))
      .map(({ id, version, digest }) => ({ id, version, digest })),
  }
}

export function verifyCatalogIntegrity(
  current: BotBehaviorCatalog,
  previous?: BotBehaviorCatalogDigestFixture | BotBehaviorCatalog,
): { ok: true } | { ok: false; errors: string[] } {
  const errors: string[] = []
  if (!semver.valid(current.hostApiVersion)) {
    errors.push(`Invalid hostApiVersion "${current.hostApiVersion}".`)
  }

  const seenBases = new Map<string, string>()
  for (const base of current.bases) {
    if (!semver.valid(base.version) || semver.prerelease(base.version)) {
      errors.push(`Base "${base.id}" has invalid stable version "${base.version}".`)
    }
    if (!semver.validRange(base.hostApiVersion)) {
      errors.push(`Base "${base.id}@${base.version}" has invalid hostApiVersion "${base.hostApiVersion}".`)
    }
    const expectedDigest = computeBaseDigest(base)
    if (base.digest !== expectedDigest) {
      errors.push(`Base "${base.id}@${base.version}" digest mismatch.`)
    }
    const key = `${base.id}@${base.version}`
    const prev = seenBases.get(key)
    if (prev !== undefined) {
      errors.push(
        prev === base.digest
          ? `Duplicate base entry "${key}".`
          : `Catalog version reuse with changed content: base ${key}.`,
      )
    } else {
      seenBases.set(key, base.digest)
    }
  }

  const seenBehaviors = new Map<string, string>()
  for (const behavior of current.behaviors) {
    if (!semver.valid(behavior.version) || semver.prerelease(behavior.version)) {
      errors.push(`Behavior "${behavior.id}" has invalid stable version "${behavior.version}".`)
    }
    if (!semver.validRange(behavior.hostApiVersion)) {
      errors.push(`Behavior "${behavior.id}@${behavior.version}" has invalid hostApiVersion "${behavior.hostApiVersion}".`)
    }
    for (const relPath of Object.keys(behavior.files)) {
      if (!isValidCatalogRelativePath(relPath)) {
        errors.push(`Behavior "${behavior.id}@${behavior.version}" has invalid file path "${relPath}".`)
      }
    }
    const expectedDigest = computeFilesDigest(behavior.files)
    if (behavior.digest !== expectedDigest) {
      errors.push(`Behavior "${behavior.id}@${behavior.version}" digest mismatch.`)
    }
    const key = `${behavior.id}@${behavior.version}`
    const prev = seenBehaviors.get(key)
    if (prev !== undefined) {
      errors.push(
        prev === behavior.digest
          ? `Duplicate behavior entry "${key}".`
          : `Catalog version reuse with changed content: behavior ${key}.`,
      )
    } else {
      seenBehaviors.set(key, behavior.digest)
    }
  }

  if (previous) {
    for (const prevBase of previous.bases) {
      const key = `${prevBase.id}@${prevBase.version}`
      const currDigest = seenBases.get(key)
      if (currDigest !== undefined && currDigest !== prevBase.digest) {
        errors.push(`Catalog version reuse with changed content: base ${key} (previous ${prevBase.digest}, current ${currDigest}).`)
      }
    }
    for (const prevBehavior of previous.behaviors) {
      const key = `${prevBehavior.id}@${prevBehavior.version}`
      const currDigest = seenBehaviors.get(key)
      if (currDigest !== undefined && currDigest !== prevBehavior.digest) {
        errors.push(`Catalog version reuse with changed content: behavior ${key} (previous ${prevBehavior.digest}, current ${currDigest}).`)
      }
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors }
}
