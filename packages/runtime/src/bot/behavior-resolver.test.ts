import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  BotBehaviorCatalog,
  BotPipelineDeclaration,
} from '@superone/shared/bot-program'
import {
  BOT_DEFAULT_BASE_ID,
  buildCatalogBaseEntry,
  buildCatalogBehaviorEntry,
  canonicalJson,
  computeFilesDigest,
  getBuiltinBehaviorCatalog,
  verifyCatalogIntegrity,
  type BotBehaviorCatalogDigestFixture,
} from './behavior-catalog'
import {
  matchesVersionSelector,
  parseVersionSelector,
  resolveBotPipeline,
  validatePipelineDeclaration,
} from './behavior-resolver'
import {
  ensureBehaviorRepo,
  removeBehaviorTreeForce,
  resolveBehaviorRuntimeDir,
  setBehaviorGitBackendForTests,
} from './behavior-repo'

const tempDirs: string[] = []

afterEach(() => {
  setBehaviorGitBackendForTests(null)
  for (const dir of tempDirs.splice(0)) removeBehaviorTreeForce(dir)
})

function makeCatalog(): BotBehaviorCatalog {
  const evolution100 = buildCatalogBehaviorEntry({
    id: 'evolution',
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_settled'],
    files: {
      'index.ts': 'export async function run() { return {} }\n',
      'shared.ts': 'export const guide = "v1"\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const evolution200 = buildCatalogBehaviorEntry({
    id: 'evolution',
    version: '2.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_settled'],
    files: {
      'index.ts': 'export async function run() { return { state: { evo: 2 } } }\n',
      'shared.ts': 'export const guide = "v2"\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const router023 = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '0.2.3',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'],
    files: {
      'index.ts': 'export async function run() { return { state: { target: { kind: "new" } } } }\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const router029 = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '0.2.9',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'],
    files: {
      'index.ts': 'export async function run() { return { state: { target: { kind: "new" }, v: "0.2.9" } } }\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const router030 = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '0.3.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'],
    files: {
      'index.ts': 'export async function run() { return { state: { target: { kind: "new" }, v: "0.3.0" } } }\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const router100 = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'],
    peerRequirements: [{ behaviorId: 'dispatch', range: '^1.0.0' }],
    stateContract: {
      produces: ['route.single', 'route.multi'],
      requiresConsumerCapabilities: [{ behaviorId: 'dispatch', capabilities: ['route.single', 'route.multi'] }],
    },
    files: {
      'index.ts': 'export async function run() { return { state: { target: { kind: "new" } } } }\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const router110 = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '1.1.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_created'],
    peerRequirements: [{ behaviorId: 'dispatch', range: '^1.0.0' }],
    stateContract: {
      produces: ['route.single', 'route.multi'],
      requiresConsumerCapabilities: [{ behaviorId: 'dispatch', capabilities: ['route.single', 'route.multi'] }],
    },
    files: {
      'index.ts': 'export async function run() { return { state: { target: { kind: "new" }, v: "1.1.0" } } }\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const router200 = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '2.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_created'],
    peerRequirements: [{ behaviorId: 'dispatch', range: '^2.0.0' }],
    stateContract: {
      produces: ['route.single', 'route.multi', 'route.v2'],
      requiresConsumerCapabilities: [{ behaviorId: 'dispatch', capabilities: ['route.single', 'route.multi', 'route.v2'] }],
    },
    files: {
      'index.ts': 'export async function run() { return { state: { target: { kind: "new" }, v: "2.0.0" } } }\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const dispatch100 = buildCatalogBehaviorEntry({
    id: 'dispatch',
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'],
    peerRequirements: [{ behaviorId: 'session-router', range: '^1.0.0' }],
    stateContract: {
      consumes: ['route.single', 'route.multi'],
    },
    files: {
      'index.ts': 'export async function run() { return {} }\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const dispatch120 = buildCatalogBehaviorEntry({
    id: 'dispatch',
    version: '1.2.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'],
    peerRequirements: [{ behaviorId: 'session-router', range: '^1.0.0' }],
    stateContract: {
      consumes: ['route.single', 'route.multi'],
    },
    files: {
      'index.ts': 'export async function run() { return { state: { d: "1.2.0" } } }\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const dispatch200 = buildCatalogBehaviorEntry({
    id: 'dispatch',
    version: '2.0.0',
    hostApiVersion: '^2.0.0',
    supportedEvents: ['message_received'],
    peerRequirements: [{ behaviorId: 'session-router', range: '^2.0.0' }],
    stateContract: {
      consumes: ['route.single', 'route.multi', 'route.v2'],
    },
    files: {
      'index.ts': 'export async function run() { return { state: { d: "2.0.0" } } }\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })

  const base100 = buildCatalogBaseEntry({
    id: BOT_DEFAULT_BASE_ID,
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    events: {
      message_received: ['evolution', 'session-router', 'dispatch'],
      message_routed: [],
      message_posted: [],
      turn_finished: [],
      session_created: [],
      session_settled: ['evolution'],
    },
    defaultDependencies: {
      evolution: { version: 'latest' },
      'session-router': { version: 'latest' },
      dispatch: { version: 'latest' },
    },
  })

  const base110 = buildCatalogBaseEntry({
    id: BOT_DEFAULT_BASE_ID,
    version: '1.1.0',
    hostApiVersion: '^1.0.0',
    events: {
      message_received: ['evolution', 'session-router', 'dispatch'],
      message_routed: [],
      message_posted: [],
      turn_finished: [],
      session_created: ['session-router'],
      session_settled: ['evolution'],
    },
    defaultDependencies: {
      evolution: { version: 'latest' },
      'session-router': { version: 'latest' },
      dispatch: { version: 'latest' },
    },
  })

  return {
    hostApiVersion: '1.0.0',
    bases: [base100, base110],
    behaviors: [
      evolution100,
      evolution200,
      router023,
      router029,
      router030,
      router100,
      router110,
      router200,
      dispatch100,
      dispatch120,
      dispatch200,
    ],
  }
}

describe('behavior catalog integrity', () => {
  it('verifies builtin catalog against committed digest fixture and includes helpers, guide text, and tests', () => {
    const builtin = getBuiltinBehaviorCatalog()
    const fixturePath = join(import.meta.dirname, 'behavior-catalog.fixture.json')
    const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as BotBehaviorCatalogDigestFixture
    expect(verifyCatalogIntegrity(builtin, fixture)).toEqual({ ok: true })

    const evolution = builtin.behaviors.find((item) => item.id === 'evolution')
    expect(evolution).toBeDefined()
    expect(Object.keys(evolution!.files).sort()).toEqual([
      'index.ts',
      'message_received.test.ts',
      'message_received.ts',
      'session_settled.test.ts',
      'session_settled.ts',
      'shared.ts',
    ])
    expect(evolution!.files['shared.ts']).toContain('<superone-bot-evolution-guide>')

    const mutatedFiles = { ...evolution!.files, 'shared.ts': `${evolution!.files['shared.ts']}\n` }
    expect(computeFilesDigest(mutatedFiles)).not.toBe(evolution!.digest)

    const mutatedCatalog: BotBehaviorCatalog = {
      ...builtin,
      behaviors: builtin.behaviors.map((item) =>
        item.id === 'evolution'
          ? buildCatalogBehaviorEntry({
              id: item.id,
              version: item.version,
              hostApiVersion: item.hostApiVersion,
              supportedEvents: item.supportedEvents,
              files: mutatedFiles,
            })
          : item,
      ),
    }
    const check = verifyCatalogIntegrity(mutatedCatalog, fixture)
    expect(check.ok).toBe(false)
    if (!check.ok) {
      expect(check.errors.some((e) => e.includes('Catalog version reuse with changed content: behavior evolution@'))).toBe(true)
    }
  })
})

describe('version selector parsing and matching', () => {
  it('supports latest (including cross-major), caret (including 0.x), and exact pins while rejecting invalid selectors', () => {
    expect(parseVersionSelector('latest')).toEqual({ ok: true, kind: 'latest', normalized: 'latest' })
    expect(parseVersionSelector('^1.0.0')).toEqual({ ok: true, kind: 'caret', normalized: '^1.0.0' })
    expect(parseVersionSelector('^0.2.3')).toEqual({ ok: true, kind: 'caret', normalized: '^0.2.3' })
    expect(parseVersionSelector('1.2.0')).toEqual({ ok: true, kind: 'exact', normalized: '1.2.0' })
    expect(parseVersionSelector('~1.0.0').ok).toBe(false)
    expect(parseVersionSelector('*').ok).toBe(false)
    expect(parseVersionSelector('>=1.0.0').ok).toBe(false)
    expect(parseVersionSelector('1.0.0-alpha.1').ok).toBe(false)

    expect(matchesVersionSelector('2.0.0', 'latest')).toBe(true)
    expect(matchesVersionSelector('2.0.0-beta.1', 'latest')).toBe(false)
    expect(matchesVersionSelector('1.9.0', '^1.0.0')).toBe(true)
    expect(matchesVersionSelector('2.0.0', '^1.0.0')).toBe(false)
    expect(matchesVersionSelector('0.2.9', '^0.2.3')).toBe(true)
    expect(matchesVersionSelector('0.3.0', '^0.2.3')).toBe(false)
    expect(matchesVersionSelector('0.0.3', '^0.0.3')).toBe(true)
    expect(matchesVersionSelector('0.0.4', '^0.0.3')).toBe(false)
    expect(matchesVersionSelector('1.2.0', '1.2.0')).toBe(true)
    expect(matchesVersionSelector('1.2.1', '1.2.0')).toBe(false)
  })
})

describe('behavior resolver and pipeline composition', () => {
  it('resolves the example declaration with local filter, cross-major latest, caret, exact pin, and inherited session_created', () => {
    const catalog = makeCatalog()
    const declaration: BotPipelineDeclaration = {
      schemaVersion: 2,
      extends: { id: '@superone/default', version: 'latest' },
      dependencies: {
        evolution: { source: 'builtin', version: 'latest' },
        'session-router': { source: 'builtin', version: '^1.0.0' },
        dispatch: { source: 'builtin', version: '1.2.0' },
        'message-filter': { source: 'local' },
      },
      events: {
        message_received: {
          edits: [{ before: 'session-router', insert: 'message-filter' }],
        },
      },
    }
    const localFiles = {
      'message-filter': {
        'index.ts': 'export async function run() { return {} }\n',
        'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
      },
    }

    const res = resolveBotPipeline({ declaration, catalog, localFiles })
    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(res.value.effectivePipeline.message_received).toEqual([
      'evolution',
      'message-filter',
      'session-router',
      'dispatch',
    ])
    expect(res.value.effectivePipeline.session_created).toEqual(['session-router'])
    expect(res.value.effectivePipeline.session_settled).toEqual(['evolution'])
    expect(res.value.lock.base?.version).toBe('1.1.0')
    expect(res.value.lock.dependencies.evolution?.version).toBe('2.0.0')
    expect(res.value.lock.dependencies['session-router']?.version).toBe('1.1.0')
    expect(res.value.lock.dependencies.dispatch?.version).toBe('1.2.0')
    expect(res.value.lock.dependencies['message-filter']?.source).toBe('local')
    expect(Object.keys(res.value.lock.dependencies)).toEqual([
      'dispatch',
      'evolution',
      'message-filter',
      'session-router',
    ])
  })

  it('supports 0.x caret ranges and reports blocked upgrades when newer peer or host versions cannot compose', () => {
    const catalog = makeCatalog()
    const zeroX = resolveBotPipeline({
      catalog,
      declaration: {
        schemaVersion: 2,
        extends: { id: '@superone/default', version: '1.0.0' },
        dependencies: {
          'session-router': { source: 'builtin', version: '^0.2.3' },
          dispatch: { source: 'local' },
        },
      },
      localFiles: {
        dispatch: { 'index.ts': 'export async function run() { return {} }\n' },
      },
    })
    expect(zeroX.ok).toBe(true)
    if (zeroX.ok) {
      expect(zeroX.value.lock.dependencies['session-router']?.version).toBe('0.2.9')
    }

    const blockedPeer = resolveBotPipeline({
      catalog,
      declaration: {
        schemaVersion: 2,
        extends: { id: '@superone/default', version: 'latest' },
        dependencies: {
          'session-router': { source: 'builtin', version: 'latest' },
          dispatch: { source: 'builtin', version: 'latest' },
        },
      },
    })
    expect(blockedPeer.ok).toBe(true)
    if (!blockedPeer.ok) return
    expect(blockedPeer.value.lock.dependencies['session-router']?.version).toBe('1.1.0')
    expect(blockedPeer.value.lock.dependencies.dispatch?.version).toBe('1.2.0')
    expect(blockedPeer.value.lock.blockedUpgrades?.some((item) => item.id === 'dispatch' && item.candidateVersion === '2.0.0' && item.code === 'incompatible_host')).toBe(true)
    expect(blockedPeer.value.lock.blockedUpgrades?.some((item) => item.id === 'session-router' && item.candidateVersion === '2.0.0' && item.code === 'incompatible_peer')).toBe(true)
  })

  it('detects state contract incompatibilities between router and dispatch even when peer ranges allow them', () => {
    const routerV2Contract = buildCatalogBehaviorEntry({
      id: 'session-router',
      version: '1.5.0',
      hostApiVersion: '^1.0.0',
      supportedEvents: ['message_received'],
      stateContract: {
        produces: ['route.single', 'route.multi', 'route.priority'],
        requiresConsumerCapabilities: [{ behaviorId: 'dispatch', capabilities: ['route.priority'] }],
      },
      files: { 'index.ts': 'export async function run() { return {} }\n' },
    })
    const dispatchV1 = buildCatalogBehaviorEntry({
      id: 'dispatch',
      version: '1.0.0',
      hostApiVersion: '^1.0.0',
      supportedEvents: ['message_received'],
      stateContract: {
        consumes: ['route.single', 'route.multi'],
      },
      files: { 'index.ts': 'export async function run() { return {} }\n' },
    })
    const base = buildCatalogBaseEntry({
      id: '@superone/default',
      version: '1.0.0',
      hostApiVersion: '^1.0.0',
      events: { message_received: ['session-router', 'dispatch'] },
      defaultDependencies: {
        'session-router': { version: 'latest' },
        dispatch: { version: 'latest' },
      },
    })
    const res = resolveBotPipeline({
      catalog: { hostApiVersion: '1.0.0', bases: [base], behaviors: [routerV2Contract, dispatchV1] },
      declaration: { schemaVersion: 2, extends: { id: '@superone/default', version: 'latest' } },
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error.code).toBe('incompatible_state_contract')
      expect(res.error.eventType).toBe('message_received')
      expect(res.error.behaviorId).toBe('session-router')
      expect(res.error.requirement).toContain('route.priority')
    }
  })

  it('rejects unavailable pins without downgrading and supports verified retained versions', () => {
    const catalog = makeCatalog()
    const missing = resolveBotPipeline({
      catalog,
      declaration: {
        schemaVersion: 2,
        extends: { id: '@superone/default', version: 'latest' },
        dependencies: {
          dispatch: { source: 'builtin', version: '1.9.9' },
        },
      },
    })
    expect(missing.ok).toBe(false)
    if (!missing.ok) {
      expect(missing.error.code).toBe('unavailable_version')
      expect(missing.error.behaviorId).toBe('dispatch')
      expect(missing.error.requirement).toContain('1.9.9')
    }

    const retainedDispatch = buildCatalogBehaviorEntry({
      id: 'dispatch',
      version: '1.9.9',
      hostApiVersion: '^1.0.0',
      supportedEvents: ['message_received'],
      peerRequirements: [{ behaviorId: 'session-router', range: '^1.0.0' }],
      stateContract: { consumes: ['route.single', 'route.multi'] },
      files: { 'index.ts': 'export async function run() { return { state: { retained: true } } }\n' },
    })
    const withRetained = resolveBotPipeline({
      catalog,
      retainedCatalog: { behaviors: [retainedDispatch] },
      declaration: {
        schemaVersion: 2,
        extends: { id: '@superone/default', version: 'latest' },
        dependencies: {
          dispatch: { source: 'builtin', version: '1.9.9' },
        },
      },
    })
    expect(withRetained.ok).toBe(true)
    if (withRetained.ok) {
      expect(withRetained.value.lock.dependencies.dispatch?.version).toBe('1.9.9')
    }
  })

  it('supports local forks with provenance and rejects source collisions and invalid paths before materializing', () => {
    const catalog = makeCatalog()
    const upstreamRouter = catalog.behaviors.find((b) => b.id === 'session-router' && b.version === '1.1.0')!

    const forked = resolveBotPipeline({
      catalog,
      declaration: {
        schemaVersion: 2,
        extends: { id: '@superone/default', version: 'latest' },
        dependencies: {
          'session-router': {
            source: 'local',
            provenance: {
              upstreamId: upstreamRouter.id,
              upstreamVersion: upstreamRouter.version,
              upstreamDigest: upstreamRouter.digest,
            },
          },
        },
      },
      localFiles: {
        'session-router': {
          'index.ts': 'export async function run() { return { state: { forked: true } } }\n',
        },
      },
    })
    expect(forked.ok).toBe(true)
    if (forked.ok) {
      expect(forked.value.lock.dependencies['session-router']?.source).toBe('local')
      expect(forked.value.lock.dependencies['session-router']?.provenance?.upstreamVersion).toBe('1.1.0')
    }

    const collision = resolveBotPipeline({
      catalog,
      declaration: {
        schemaVersion: 2,
        extends: { id: '@superone/default', version: 'latest' },
      },
      localFiles: {
        dispatch: { 'index.ts': 'export async function run() { return {} }\n' },
      },
    })
    expect(collision.ok).toBe(false)
    if (!collision.ok) {
      expect(collision.error.code).toBe('source_collision')
      expect(collision.error.behaviorId).toBe('dispatch')
    }

    const traversal = resolveBotPipeline({
      catalog,
      declaration: {
        schemaVersion: 2,
        extends: { id: '@superone/default', version: 'latest' },
        dependencies: { custom: { source: 'local' } },
      },
      localFiles: {
        custom: { '../escape.ts': 'bad' },
      },
    })
    expect(traversal.ok).toBe(false)
    if (!traversal.ok) {
      expect(traversal.error.code).toBe('invalid_path')
    }
  })

  it('handles nested parallel edits, missing anchors, event replacement, scoped disable, and extends: null opt-out', () => {
    const baseWithParallel = buildCatalogBaseEntry({
      id: '@superone/parallel',
      version: '1.0.0',
      hostApiVersion: '^1.0.0',
      events: {
        message_received: ['evolution', { parallel: [['session-router', 'dispatch'], ['audit']] }],
        session_created: ['session-router'],
      },
      defaultDependencies: {
        evolution: { version: 'latest' },
        'session-router': { version: 'latest' },
        dispatch: { version: 'latest' },
        audit: { version: 'latest' },
      },
    })
    const auditEntry = buildCatalogBehaviorEntry({
      id: 'audit',
      version: '1.0.0',
      hostApiVersion: '^1.0.0',
      supportedEvents: ['message_received'],
      files: { 'index.ts': 'export async function run() { return {} }\n' },
    })
    const baseCatalog = makeCatalog()
    const catalog: BotBehaviorCatalog = {
      ...baseCatalog,
      bases: [...baseCatalog.bases, baseWithParallel],
      behaviors: [...baseCatalog.behaviors, auditEntry],
    }

    const nested = resolveBotPipeline({
      catalog,
      declaration: {
        schemaVersion: 2,
        extends: { id: '@superone/parallel', version: 'latest' },
        dependencies: {
          guard: { source: 'local' },
          tagger: { source: 'local' },
        },
        events: {
          message_received: {
            edits: [
              { before: 'dispatch', insert: 'guard' },
              { after: 'audit', insert: 'tagger' },
              { setEnabled: 'audit', enabled: false },
            ],
          },
          session_created: { replace: [] },
        },
      },
      localFiles: {
        guard: { 'index.ts': 'export async function run() { return {} }\n' },
        tagger: { 'index.ts': 'export async function run() { return {} }\n' },
      },
    })
    expect(nested.ok).toBe(true)
    if (nested.ok) {
      expect(nested.value.effectivePipeline.message_received).toEqual([
        'evolution',
        {
          parallel: [
            ['session-router', 'guard', 'dispatch'],
            [{ id: 'audit', enabled: false }, 'tagger'],
          ],
        },
      ])
      expect(nested.value.effectivePipeline.session_created).toEqual([])
    }

    const missingAnchor = resolveBotPipeline({
      catalog,
      declaration: {
        schemaVersion: 2,
        extends: { id: '@superone/default', version: 'latest' },
        dependencies: { guard: { source: 'local' } },
        events: {
          message_received: {
            edits: [{ before: 'non-existent', insert: 'guard' }],
          },
        },
      },
      localFiles: { guard: { 'index.ts': 'export async function run() { return {} }\n' } },
    })
    expect(missingAnchor.ok).toBe(false)
    if (!missingAnchor.ok) {
      expect(missingAnchor.error.code).toBe('missing_anchor')
      expect(missingAnchor.error.eventType).toBe('message_received')
      expect(missingAnchor.error.behaviorId).toBe('non-existent')
    }

    const optOut = resolveBotPipeline({
      catalog,
      declaration: {
        schemaVersion: 2,
        extends: null,
        dependencies: {
          dispatch: { source: 'builtin', version: '1.2.0' },
          custom: { source: 'local' },
        },
        events: {
          message_received: { replace: ['custom', 'dispatch'] },
        },
      },
      localFiles: { custom: { 'index.ts': 'export async function run() { return {} }\n' } },
    })
    expect(optOut.ok).toBe(true)
    if (optOut.ok) {
      expect(optOut.value.lock.base).toBeNull()
      expect(optOut.value.effectivePipeline).toEqual({ message_received: ['custom', 'dispatch'] })
      expect(optOut.value.lock.dependencies.dispatch?.version).toBe('1.2.0')
    }

    expect(
      validatePipelineDeclaration({
        schemaVersion: 2,
        extends: null,
        events: {
          message_received: { edits: [], replace: [] },
        },
      }).ok,
    ).toBe(false)
  })

  it('produces identical lock and materialized trees across both system and isomorphic git backends', async () => {
    const catalog = makeCatalog()
    const declaration: BotPipelineDeclaration = {
      schemaVersion: 2,
      extends: { id: '@superone/default', version: 'latest' },
      dependencies: {
        'message-filter': { source: 'local' },
        dispatch: { source: 'builtin', version: '1.2.0' },
      },
      events: {
        message_received: {
          edits: [{ before: 'session-router', insert: 'message-filter' }],
        },
      },
    }
    const localFiles = {
      'message-filter': {
        'index.ts': 'export async function run() { return {} }\n',
        'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
      },
    }

    const resolvedA = resolveBotPipeline({ declaration, catalog, localFiles })
    const resolvedB = resolveBotPipeline({ declaration, catalog, localFiles })
    expect(resolvedA.ok && resolvedB.ok).toBe(true)
    if (!resolvedA.ok || !resolvedB.ok) return
    expect(canonicalJson(resolvedA.value.lock)).toBe(canonicalJson(resolvedB.value.lock))
    expect(resolvedA.value.files).toEqual(resolvedB.value.files)

    const snapshots: Record<string, string>[] = []
    for (const backend of ['system', 'isomorphic'] as const) {
      setBehaviorGitBackendForTests(backend)
      const home = mkdtempSync(join(tmpdir(), `superone-m1-${backend}-`))
      tempDirs.push(home)
      await ensureBehaviorRepo(home, resolvedA.value.files)
      const runtimeDir = await resolveBehaviorRuntimeDir(home, 'default')
      const out: Record<string, string> = {}
      for (const relPath of Object.keys(resolvedA.value.files).sort()) {
        out[relPath] = readFileSync(join(runtimeDir, relPath), 'utf8')
      }
      snapshots.push(out)
    }
    expect(snapshots[0]).toEqual(snapshots[1])
  })

  it('rejects duplicate catalog entries with changed content in primary or retained catalogs before deduplication', () => {
    const catalog = makeCatalog()
    const origRouter = catalog.behaviors.find((b) => b.id === 'session-router' && b.version === '1.0.0')!
    const mutatedRouter = buildCatalogBehaviorEntry({
      id: 'session-router',
      version: '1.0.0',
      hostApiVersion: '^1.0.0',
      supportedEvents: ['message_received'],
      files: {
        'index.ts': 'export async function run() { return { state: { tampered: true } } }\n',
        'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
      },
    })
    const dupBehaviorCatalog: BotBehaviorCatalog = {
      ...catalog,
      behaviors: [...catalog.behaviors, mutatedRouter],
    }
    const baseDecl: BotPipelineDeclaration = {
      schemaVersion: 2,
      extends: { id: '@superone/default', version: '1.0.0' },
    }
    const res1 = resolveBotPipeline({ declaration: baseDecl, catalog: dupBehaviorCatalog })
    expect(res1.ok).toBe(false)
    if (!res1.ok) expect(res1.error.message).toContain('Catalog version reuse with changed content: behavior session-router@1.0.0')

    const mutatedBase = buildCatalogBaseEntry({
      id: BOT_DEFAULT_BASE_ID,
      version: '1.0.0',
      hostApiVersion: '^1.0.0',
      events: { message_received: ['dispatch'], session_settled: [] },
      defaultDependencies: { dispatch: { version: 'latest' } },
    })
    const dupBaseCatalog: BotBehaviorCatalog = {
      ...catalog,
      bases: [...catalog.bases, mutatedBase],
    }
    const res2 = resolveBotPipeline({ declaration: baseDecl, catalog: dupBaseCatalog })
    expect(res2.ok).toBe(false)
    if (!res2.ok) expect(res2.error.message).toContain('Catalog version reuse with changed content: base @superone/default@1.0.0')

    const retainedDup: BotBehaviorCatalog = {
      hostApiVersion: catalog.hostApiVersion,
      bases: [],
      behaviors: [origRouter, mutatedRouter],
    }
    const res3 = resolveBotPipeline({ declaration: baseDecl, catalog, retainedCatalog: retainedDup })
    expect(res3.ok).toBe(false)
    if (!res3.ok) expect(res3.error.message).toContain('Catalog version reuse with changed content: behavior session-router@1.0.0')
  })

  it('produces insertion-order-independent canonical JSON and file digests for NFC and NFD filenames', () => {
    const nfc = 'é.ts'
    const nfd = 'e\u0301.ts'
    expect(nfc).not.toBe(nfd)
    const filesA: Record<string, string> = { [nfc]: 'export const a = 1\n', [nfd]: 'export const b = 2\n' }
    const filesB: Record<string, string> = { [nfd]: 'export const b = 2\n', [nfc]: 'export const a = 1\n' }
    expect(computeFilesDigest(filesA)).toBe(computeFilesDigest(filesB))
    expect(canonicalJson(filesA)).toBe(canonicalJson(filesB))
  })
})
