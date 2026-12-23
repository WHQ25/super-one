/**
 * Host Action channel — store + SessionRuntime API (integration-first, SQLite).
 */
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HOST_ACTION_TOOL_GROUPS,
} from '@superone/shared/environment'
import { EventLog } from './event-log'
import { createSqliteHostActionStore } from './host-action-store'
import {
  createSimulatedTurnRunner,
  SessionRuntime,
  type LeaseGuard,
  type NodeSessionRecord,
  type TurnRunner,
} from './session-runtime'
import { createSqliteSessionStore } from './sqlite-session-store'

const dbs: Database.Database[] = []

afterEach(async () => {
  while (dbs.length) {
    const db = dbs.pop()
    try {
      db?.close()
    } catch {
      /* ignore */
    }
  }
})

function openDb() {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE sessions (
      session_id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL,
      harness_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      title TEXT,
      status TEXT NOT NULL,
      transcript_json TEXT NOT NULL,
      pending_interaction_json TEXT,
      provider_resume TEXT,
      cwd TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      is_hidden INTEGER NOT NULL DEFAULT 0,
      is_settled INTEGER NOT NULL DEFAULT 0,
      is_user_renamed INTEGER NOT NULL DEFAULT 0,
      controller_client_session_id TEXT,
      host_action_capability_version INTEGER NOT NULL DEFAULT 0,
      host_action_tool_groups_json TEXT NOT NULL DEFAULT '[]',
      always_allowed_tools_json TEXT NOT NULL DEFAULT '[]',
      settings_json TEXT,
      is_automation INTEGER NOT NULL DEFAULT 0,
      automation_id TEXT,
      tags_json TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE session_collaboration_grants (
      child_session_id TEXT,
      parent_session_id TEXT,
      kind TEXT
    );
    CREATE TABLE session_continuations (
      from_session_id TEXT PRIMARY KEY NOT NULL,
      to_session_id TEXT UNIQUE NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE environment_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      timestamp INTEGER NOT NULL,
      aggregate_type TEXT NOT NULL,
      aggregate_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      event_version INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      causation_request_id TEXT,
      environment_id TEXT NOT NULL,
      session_version INTEGER
    );
  `)
  dbs.push(db)
  return db
}

function boot(runner?: TurnRunner, meshTargets?: {
  sessionHostId: string
  enabled?: () => boolean
  resolve(member: string): { clientSessionId: string; providerDirectory: string; tag: string } | null
  members(): { id: string; offers: readonly string[]; grantsCaller: readonly string[] }[]
}, extra: Omit<NonNullable<ConstructorParameters<typeof SessionRuntime>[5]>, 'hostActions' | 'meshTargets'> = {}) {
  const db = openDb()
  const events = new EventLog(db as never, 'env-ha')
  const leases: LeaseGuard = { assertValid: () => {} }
  const hostActions = createSqliteHostActionStore(db as never)
  const runtime = new SessionRuntime(
    createSqliteSessionStore(db as never),
    events,
    leases,
    'env-ha',
    runner ?? createSimulatedTurnRunner({ delayMs: 5, chunks: ['x'] }),
    { hostActions, meshTargets, ...extra },
  )
  return { db, events, runtime, hostActions }
}

function createBoundSession(
  runtime: SessionRuntime,
  controller = 'client-A',
): NodeSessionRecord {
  return runtime.create({
    projectId: 'p1',
    harnessId: 'codex',
    controllerClientSessionId: controller,
  })
}

async function holdTurn(
  runtime: SessionRuntime,
  sessionId: string,
  hold: { release?: () => void; released: Promise<void> },
  client = 'client-A',
) {
  await runtime.send({
    sessionId,
    text: 'hold',
    client: { clientSessionId: client },
    leaseId: 'L',
    generation: 'G',
  })
  // send is fire-and-forget; ensure status streaming
  for (let i = 0; i < 50; i++) {
    if (runtime.get(sessionId)?.status === 'streaming') return
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error('turn did not start')
}

describe('sqlite session tags', () => {
  it('persists tags_json through SessionRuntime.setTags', () => {
    const { runtime } = boot()
    const session = createBoundSession(runtime)
    const out = runtime.setTags(session.sessionId, ['oauth'])
    expect(out.tags).toEqual(['oauth'])
    expect(runtime.get(session.sessionId)?.tags).toEqual(['oauth'])
  })
})

describe('Host Action store', () => {
  it('atomically claims — second claim with same version conflicts', () => {
    const { hostActions } = boot()
    const row = hostActions.create({
      sessionId: 's1',
      controllerClientSessionId: 'c1',
      toolName: 'browser.tabs',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: { x: 1 },
      replayPolicy: 'safe',
    })
    const a = hostActions.claim({
      actionId: row.actionId,
      expectedVersion: row.version,
      controllerClientSessionId: 'c1',
    })
    expect(a.claimToken).toBeTruthy()
    expect(a.row.state).toBe('claimed')
    expect(() =>
      hostActions.claim({
        actionId: row.actionId,
        expectedVersion: row.version,
        controllerClientSessionId: 'c1',
      }),
    ).toThrow(/conflict|pending/i)
  })

  it('renews a live claim up to the action deadline and refuses every other caller', () => {
    // A Host Action whose outputs are still uploading asks for more time
    // rather than deferring them (docs/architecture/session-sync-zone.md §4.1).
    const { hostActions } = boot()
    const row = hostActions.create({
      sessionId: 's1',
      controllerClientSessionId: 'c1',
      toolName: 'computer.snapshot',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: {},
      replayPolicy: 'safe',
      deadlineMs: 120_000,
      now: 1_000,
    })
    const claimed = hostActions.claim({
      actionId: row.actionId,
      expectedVersion: row.version,
      controllerClientSessionId: 'c1',
      claimTtlMs: 10_000,
      now: 1_000,
    })
    expect(claimed.row.claimExpiresAt).toBe(11_000)

    const renewed = hostActions.renewClaim({
      actionId: row.actionId,
      claimToken: claimed.claimToken,
      controllerClientSessionId: 'c1',
      ttlMs: 30_000,
      now: 5_000,
    })
    expect(renewed.claimExpiresAt).toBe(35_000)
    expect(renewed.version).toBeGreaterThan(claimed.row.version)

    // The action's own deadline is the ceiling; a claim cannot outlive it.
    const capped = hostActions.renewClaim({
      actionId: row.actionId,
      claimToken: claimed.claimToken,
      controllerClientSessionId: 'c1',
      ttlMs: 10 * 60_000,
      now: 6_000,
    })
    expect(capped.claimExpiresAt).toBe(row.deadline)

    expect(() => hostActions.renewClaim({
      actionId: row.actionId, claimToken: 'not-the-token', controllerClientSessionId: 'c1', ttlMs: 1_000,
    })).toThrow(/forbidden|token/i)
    expect(() => hostActions.renewClaim({
      actionId: row.actionId, claimToken: claimed.claimToken, controllerClientSessionId: 'other', ttlMs: 1_000,
    })).toThrow(/controller/i)
  })

  it('refuses to renew a claim that has already expired, sweep or no sweep', () => {
    // The sweep runs on a timer; a claim is dead the moment it expires, not
    // the moment something notices.
    const { hostActions } = boot()
    const row = hostActions.create({
      sessionId: 's1',
      controllerClientSessionId: 'c1',
      toolName: 'computer.snapshot',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: {},
      replayPolicy: 'safe',
      now: 1_000,
    })
    const claimed = hostActions.claim({
      actionId: row.actionId, expectedVersion: row.version, controllerClientSessionId: 'c1', claimTtlMs: 1_000, now: 1_000,
    })
    expect(() => hostActions.renewClaim({
      actionId: row.actionId, claimToken: claimed.claimToken, controllerClientSessionId: 'c1', ttlMs: 10_000, now: 3_000,
    })).toThrow(/expired|precondition/i)
  })

  it('refuses to renew a claim the expiry sweep already took back', () => {
    const { hostActions } = boot()
    const row = hostActions.create({
      sessionId: 's1',
      controllerClientSessionId: 'c1',
      toolName: 'computer.snapshot',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: {},
      replayPolicy: 'safe',
    })
    const claimed = hostActions.claim({
      actionId: row.actionId, expectedVersion: row.version, controllerClientSessionId: 'c1', claimTtlMs: 1_000, now: 1_000,
    })
    hostActions.reconcileExpired(3_000)
    expect(() => hostActions.renewClaim({
      actionId: row.actionId, claimToken: claimed.claimToken, controllerClientSessionId: 'c1', ttlMs: 10_000, now: 3_100,
    })).toThrow(/claimed|precondition/i)
  })

  it('accepts identical terminal response and rejects conflicting payload', () => {
    const { hostActions } = boot()
    const row = hostActions.create({
      sessionId: 's1',
      controllerClientSessionId: 'c1',
      toolName: 'browser.tabs',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: {},
      replayPolicy: 'safe',
    })
    const { claimToken } = hostActions.claim({
      actionId: row.actionId,
      expectedVersion: row.version,
      controllerClientSessionId: 'c1',
    })
    const first = hostActions.respond({
      actionId: row.actionId,
      claimToken,
      controllerClientSessionId: 'c1',
      outcome: 'succeeded',
      result: { tabs: [] },
    })
    expect(first.duplicate).toBe(false)
    expect(first.row.state).toBe('succeeded')

    const second = hostActions.respond({
      actionId: row.actionId,
      claimToken,
      controllerClientSessionId: 'c1',
      outcome: 'succeeded',
      result: { tabs: [] },
    })
    expect(second.duplicate).toBe(true)

    expect(() =>
      hostActions.respond({
        actionId: row.actionId,
        claimToken,
        controllerClientSessionId: 'c1',
        outcome: 'succeeded',
        result: { tabs: [1] },
      }),
    ).toThrow(/conflict/i)
  })

  it('rejects non-controller claim and respond', () => {
    const { hostActions } = boot()
    const row = hostActions.create({
      sessionId: 's1',
      controllerClientSessionId: 'c1',
      toolName: 'browser.tabs',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: { secret: true },
      replayPolicy: 'safe',
    })
    expect(() =>
      hostActions.claim({
        actionId: row.actionId,
        expectedVersion: row.version,
        controllerClientSessionId: 'other',
      }),
    ).toThrow(/controller|forbidden/i)

    const { claimToken } = hostActions.claim({
      actionId: row.actionId,
      expectedVersion: row.version,
      controllerClientSessionId: 'c1',
    })
    expect(() =>
      hostActions.respond({
        actionId: row.actionId,
        claimToken,
        controllerClientSessionId: 'other',
        outcome: 'succeeded',
        result: {},
      }),
    ).toThrow(/controller|forbidden/i)

    // Poll filters by controller — other sees nothing
    expect(hostActions.listOutstanding('other')).toHaveLength(0)
    expect(hostActions.listOutstanding('c1')).toHaveLength(1)
  })

  it('requeues expired safe claims; cancels expired unsafe claims', () => {
    const { hostActions } = boot()
    const safe = hostActions.create({
      sessionId: 's1',
      controllerClientSessionId: 'c1',
      toolName: 'browser.tabs',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: {},
      replayPolicy: 'safe',
      deadlineMs: 60_000,
    })
    const unsafe = hostActions.create({
      sessionId: 's1',
      controllerClientSessionId: 'c1',
      toolName: 'browser.click',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: {},
      replayPolicy: 'unsafe',
      deadlineMs: 60_000,
    })
    hostActions.claim({
      actionId: safe.actionId,
      expectedVersion: safe.version,
      controllerClientSessionId: 'c1',
      claimTtlMs: 1,
    })
    hostActions.claim({
      actionId: unsafe.actionId,
      expectedVersion: unsafe.version,
      controllerClientSessionId: 'c1',
      claimTtlMs: 1,
    })
    const now = Date.now() + 100
    hostActions.reconcileExpired(now)
    expect(hostActions.get(safe.actionId)!.state).toBe('pending')
    expect(hostActions.get(unsafe.actionId)!.state).toBe('cancelled')
  })

  it('rebindSessionController migrates pending and requeues claimed+safe', () => {
    const { hostActions } = boot()
    const pending = hostActions.create({
      sessionId: 's1',
      controllerClientSessionId: 'c-old',
      toolName: 'browser.tabs',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: { a: 1 },
      replayPolicy: 'safe',
    })
    const claimedSafe = hostActions.create({
      sessionId: 's1',
      controllerClientSessionId: 'c-old',
      toolName: 'browser.snapshot',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: { a: 2 },
      replayPolicy: 'safe',
    })
    hostActions.claim({
      actionId: claimedSafe.actionId,
      expectedVersion: claimedSafe.version,
      controllerClientSessionId: 'c-old',
    })
    const claimedUnsafe = hostActions.create({
      sessionId: 's1',
      controllerClientSessionId: 'c-old',
      toolName: 'browser.click',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserAct,
      args: { a: 3 },
      replayPolicy: 'unsafe',
    })
    hostActions.claim({
      actionId: claimedUnsafe.actionId,
      expectedVersion: claimedUnsafe.version,
      controllerClientSessionId: 'c-old',
    })

    const result = hostActions.rebindSessionController({
      sessionId: 's1',
      toControllerClientSessionId: 'c-new',
    })
    expect(result.migrated).toHaveLength(2)
    expect(result.cancelled).toHaveLength(1)

    expect(hostActions.listOutstanding('c-old')).toHaveLength(0)
    const forNew = hostActions.listOutstanding('c-new')
    expect(forNew.map((r) => r.actionId).sort()).toEqual(
      [pending.actionId, claimedSafe.actionId].sort(),
    )
    expect(forNew.every((r) => r.state === 'pending')).toBe(true)
    expect(hostActions.get(claimedUnsafe.actionId)!.state).toBe('cancelled')
  })
})

describe('SessionRuntime host actions', () => {
  it('binds controller at create and rejects different controller claim', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => {
      release = r
    })
    const runner: TurnRunner = async ({ signal }) => {
      await Promise.race([
        held,
        new Promise<void>((_, rej) => signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true })),
      ])
      return { finalText: 'done' }
    }
    const { runtime } = boot(runner)
    const session = createBoundSession(runtime, 'client-A')
    expect(session.controllerClientSessionId).toBe('client-A')
    expect(session.hostActionToolGroups).toContain(HOST_ACTION_TOOL_GROUPS.browserRead)
    expect(session.hostActionToolGroups).toContain(HOST_ACTION_TOOL_GROUPS.browserAct)
    expect(session.hostActionToolGroups).toContain(HOST_ACTION_TOOL_GROUPS.superone)
    expect(session.hostActionToolGroups).toContain(HOST_ACTION_TOOL_GROUPS.computer)
    expect(session.hostActionCapabilityVersion).toBe(1)

    await holdTurn(runtime, session.sessionId, { released: held }, 'client-A')

    const wait = runtime.requestHostAction({
      sessionId: session.sessionId,
      toolName: 'browser.tabs',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: { only: 'controller' },
      deadlineMs: 30_000,
    })

    // Let create land
    await new Promise((r) => setTimeout(r, 20))
    const snap = await runtime.pollHostActions({
      controllerClientSessionId: 'client-A',
    })
    expect(snap.outstanding?.length).toBe(1)
    const action = snap.outstanding![0]!

    // Other controller cannot poll args or claim
    const otherSnap = await runtime.pollHostActions({
      controllerClientSessionId: 'client-B',
    })
    expect(otherSnap.outstanding ?? []).toHaveLength(0)

    expect(() =>
      runtime.claimHostAction({
        actionId: action.actionId,
        expectedVersion: action.version,
        controllerClientSessionId: 'client-B',
      }),
    ).toThrow(/controller|forbidden/i)

    const claimed = runtime.claimHostAction({
      actionId: action.actionId,
      expectedVersion: action.version,
      controllerClientSessionId: 'client-A',
    })
    expect(claimed.args).toEqual({ only: 'controller' })

    runtime.respondHostAction({
      actionId: claimed.actionId,
      claimToken: claimed.claimToken,
      controllerClientSessionId: 'client-A',
      outcome: 'succeeded',
      result: { ok: true },
    })
    const terminal = await wait
    expect(terminal.state).toBe('succeeded')
    release()
  })

  /**
   * Regression: after client-session rotation (re-pair), control can move to a new
   * client while host_actions stay addressed to the revoked controller — desktop
   * polls empty and every SuperOne MCP times out with deadline_exceeded.
   * rebindHostActionController must retarget the session + outstanding HA rows.
   */
  it('rebinds controller so a new client can poll/claim pending host actions', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => {
      release = r
    })
    const runner: TurnRunner = async ({ signal }) => {
      await Promise.race([
        held,
        new Promise<void>((_, rej) =>
          signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true }),
        ),
      ])
      return { finalText: 'done' }
    }
    const { runtime, hostActions } = boot(runner)
    const session = createBoundSession(runtime, 'client-A')
    await holdTurn(runtime, session.sessionId, { released: held }, 'client-A')

    const wait = runtime.requestHostAction({
      sessionId: session.sessionId,
      toolName: 'browser.tabs',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: { after: 'rebind' },
      deadlineMs: 30_000,
    })
    await new Promise((r) => setTimeout(r, 20))

    // Pre-rebind: only A sees the action (bug surface without rebind).
    expect(
      (await runtime.pollHostActions({ controllerClientSessionId: 'client-A' })).outstanding,
    ).toHaveLength(1)
    expect(
      (await runtime.pollHostActions({ controllerClientSessionId: 'client-B' })).outstanding ?? [],
    ).toHaveLength(0)

    const rebound = runtime.rebindHostActionController(session.sessionId, 'client-B')
    expect(rebound.controllerClientSessionId).toBe('client-B')
    expect(runtime.get(session.sessionId)?.controllerClientSessionId).toBe('client-B')

    // Outstanding row retargeted; new mint also uses B.
    expect(hostActions.listOutstanding('client-A')).toHaveLength(0)
    const forB = hostActions.listOutstanding('client-B')
    expect(forB).toHaveLength(1)
    const action = forB[0]!

    const claimed = runtime.claimHostAction({
      actionId: action.actionId,
      expectedVersion: action.version,
      controllerClientSessionId: 'client-B',
    })
    expect(claimed.args).toEqual({ after: 'rebind' })

    runtime.respondHostAction({
      actionId: claimed.actionId,
      claimToken: claimed.claimToken,
      controllerClientSessionId: 'client-B',
      outcome: 'succeeded',
      result: { ok: true },
    })
    await expect(wait).resolves.toMatchObject({ state: 'succeeded' })

    // Fresh request after rebind is addressed to B only.
    const wait2 = runtime.requestHostAction({
      sessionId: session.sessionId,
      toolName: 'browser.tabs',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: { second: true },
      deadlineMs: 30_000,
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(hostActions.listOutstanding('client-A')).toHaveLength(0)
    const second = hostActions.listOutstanding('client-B')
    expect(second).toHaveLength(1)
    const claimed2 = runtime.claimHostAction({
      actionId: second[0]!.actionId,
      expectedVersion: second[0]!.version,
      controllerClientSessionId: 'client-B',
    })
    runtime.respondHostAction({
      actionId: claimed2.actionId,
      claimToken: claimed2.claimToken,
      controllerClientSessionId: 'client-B',
      outcome: 'succeeded',
      result: { ok: true },
    })
    await expect(wait2).resolves.toMatchObject({ state: 'succeeded' })
    release()
  })

  it('rebind is a no-op when controller id is unchanged', () => {
    const { runtime } = boot()
    const session = createBoundSession(runtime, 'client-A')
    const again = runtime.rebindHostActionController(session.sessionId, 'client-A')
    expect(again.controllerClientSessionId).toBe('client-A')
  })

  it('cancels pending host action on interrupt before claim', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => {
      release = r
    })
    const runner: TurnRunner = async ({ signal }) => {
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(new Error('aborted'))
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        held.then(() => resolve())
      })
      return { finalText: 'done' }
    }
    const { runtime } = boot(runner)
    const session = createBoundSession(runtime)
    await holdTurn(runtime, session.sessionId, { released: held })

    const wait = runtime.requestHostAction({
      sessionId: session.sessionId,
      toolName: 'browser.tabs',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: {},
      deadlineMs: 30_000,
    })
    await new Promise((r) => setTimeout(r, 20))

    runtime.interrupt(session.sessionId, { clientSessionId: 'client-A' }, 'L', 'G')
    const terminal = await wait
    expect(terminal.state).toBe('cancelled')
    release()
  })

  it('cancels claimed host action on interrupt during execution', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => {
      release = r
    })
    const runner: TurnRunner = async ({ signal }) => {
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(new Error('aborted'))
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        held.then(() => resolve())
      })
      return { finalText: 'done' }
    }
    const { runtime } = boot(runner)
    const session = createBoundSession(runtime)
    await holdTurn(runtime, session.sessionId, { released: held })

    const wait = runtime.requestHostAction({
      sessionId: session.sessionId,
      toolName: 'browser.tabs',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: {},
      deadlineMs: 30_000,
    })
    await new Promise((r) => setTimeout(r, 20))
    const snap = await runtime.pollHostActions({ controllerClientSessionId: 'client-A' })
    const action = snap.outstanding![0]!
    runtime.claimHostAction({
      actionId: action.actionId,
      expectedVersion: action.version,
      controllerClientSessionId: 'client-A',
    })

    runtime.interrupt(session.sessionId, { clientSessionId: 'client-A' }, 'L', 'G')
    const terminal = await wait
    expect(terminal.state).toBe('cancelled')
    // Late respond rejected
    expect(() =>
      runtime.respondHostAction({
        actionId: action.actionId,
        claimToken: 'x',
        controllerClientSessionId: 'client-A',
        outcome: 'succeeded',
        result: {},
      }),
    ).toThrow()
    release()
  })

  it('settles waiters on session close and deadline', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => {
      release = r
    })
    const runner: TurnRunner = async ({ signal }) => {
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(new Error('aborted'))
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        held.then(() => resolve())
      })
      return { finalText: 'done' }
    }
    const { runtime } = boot(runner)
    const session = createBoundSession(runtime)
    await holdTurn(runtime, session.sessionId, { released: held })

    const waitClose = runtime.requestHostAction({
      sessionId: session.sessionId,
      toolName: 'browser.tabs',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: {},
      deadlineMs: 30_000,
    })
    await new Promise((r) => setTimeout(r, 15))
    runtime.close(session.sessionId)
    expect((await waitClose).state).toBe('cancelled')

    // New session for deadline
    const session2 = createBoundSession(runtime, 'client-A')
    await holdTurn(runtime, session2.sessionId, { released: held })
    const waitDl = runtime.requestHostAction({
      sessionId: session2.sessionId,
      toolName: 'browser.tabs',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: {},
      deadlineMs: 50,
    })
    const t = await waitDl
    expect(t.state).toBe('cancelled')
    release()
  })

  it('withdraws the confirm card of a forwarded session_collab_request when its action ends', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const runner: TurnRunner = async ({ signal }) => {
      await new Promise<void>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        held.then(() => resolve())
      })
      return { finalText: 'done' }
    }
    const { runtime, hostActions } = boot(runner)
    const session = createBoundSession(runtime)
    await holdTurn(runtime, session.sessionId, { released: held })
    const forwarded = runtime.requestHostAction({
      sessionId: session.sessionId,
      toolName: 'session_collab_request',
      toolGroup: HOST_ACTION_TOOL_GROUPS.superone,
      args: { launches: [{ agentId: 'claude-base', environment: 'env-b' }] },
      replayPolicy: 'unsafe',
      deadlineMs: 150,
    })
    const actionId = hostActions.listOutstanding('client-A')[0]!.actionId
    const card = { sessionId: session.sessionId, actionId, launches: [{ launchId: 'l1' }], profiles: [] }

    // Only the controller the action was sent to opens its card, and only for that action.
    await expect(runtime.requestHostActionAgentsConfirm({ ...card, callerClientSessionId: 'client-B' }))
      .rejects.toMatchObject({ code: 'forbidden' })
    await expect(runtime.requestHostActionAgentsConfirm({ ...card, sessionId: 'other', callerClientSessionId: 'client-A' }))
      .rejects.toMatchObject({ code: 'forbidden' })

    const answer = runtime.requestHostActionAgentsConfirm({ ...card, callerClientSessionId: 'client-A' })
    await new Promise((r) => setTimeout(r, 10))
    expect(runtime.get(session.sessionId)?.pendingInteraction?.kind).toBe('session_agents_confirm')

    // The deadline passes with the card still open: the card goes, and its answer is a cancel.
    expect((await forwarded).state).toBe('cancelled')
    expect(await answer).toEqual({ action: 'cancel' })
    expect(runtime.get(session.sessionId)?.pendingInteraction ?? null).toBeNull()
    await expect(runtime.requestHostActionAgentsConfirm({ ...card, callerClientSessionId: 'client-A' }))
      .rejects.toMatchObject({ code: 'failed_precondition' })
    release()
  })

  it('node restart reconciliation cancels outstanding actions', async () => {
    const db = openDb()
    const events = new EventLog(db as never, 'env-ha')
    const leases: LeaseGuard = { assertValid: () => {} }
    const hostActions = createSqliteHostActionStore(db as never)
    const store = createSqliteSessionStore(db as never)

    let release!: () => void
    const held = new Promise<void>((r) => {
      release = r
    })
    const runner: TurnRunner = async ({ signal }) => {
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(new Error('aborted'))
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        held.then(() => resolve())
      })
      return { finalText: 'done' }
    }

    const rt1 = new SessionRuntime(store, events, leases, 'env-ha', runner, { hostActions })
    const session = rt1.create({
      projectId: 'p1',
      harnessId: 'codex',
      controllerClientSessionId: 'client-A',
    })
    // Mark streaming without full send to keep row durable across restart
    const live = (rt1 as unknown as { live: Map<string, NodeSessionRecord> }).live.get(
      session.sessionId,
    )!
    live.status = 'streaming'
    store.save(live)

    const row = hostActions.create({
      sessionId: session.sessionId,
      controllerClientSessionId: 'client-A',
      toolName: 'browser.tabs',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: {},
      replayPolicy: 'safe',
    })

    // Simulate node restart: new runtime hydrates and reconciles
    const rt2 = new SessionRuntime(store, events, leases, 'env-ha', runner, {
      hostActions: createSqliteHostActionStore(db as never),
    })
    expect(rt2.get(session.sessionId)?.status).toBe('interrupted')
    expect(hostActions.get(row.actionId)?.state).toBe('cancelled')
    release()
    await rt1.dispose(100)
    await rt2.dispose(100)
  })

  it('host_action_requested event never carries args', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => {
      release = r
    })
    const runner: TurnRunner = async ({ signal }) => {
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(new Error('aborted'))
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        held.then(() => resolve())
      })
      return { finalText: 'done' }
    }
    const { runtime, events } = boot(runner)
    const session = createBoundSession(runtime)
    await holdTurn(runtime, session.sessionId, { released: held })

    const secret = { password: 's3cret' }
    const wait = runtime.requestHostAction({
      sessionId: session.sessionId,
      toolName: 'browser.tabs',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: secret,
      deadlineMs: 5_000,
    })
    await new Promise((r) => setTimeout(r, 20))
    const log = events.listAfter('0')
    const ha = log.filter((e) => e.eventType === 'session.host_action_requested')
    expect(ha.length).toBeGreaterThanOrEqual(1)
    for (const e of ha) {
      const payload = e.payload as Record<string, unknown>
      expect(payload.actionId).toBeTruthy()
      expect(JSON.stringify(payload)).not.toContain('s3cret')
      expect(payload).not.toHaveProperty('args')
    }
    // settle
    const snap = await runtime.pollHostActions({ controllerClientSessionId: 'client-A' })
    const a = snap.outstanding![0]!
    const claimed = runtime.claimHostAction({
      actionId: a.actionId,
      expectedVersion: a.version,
      controllerClientSessionId: 'client-A',
    })
    runtime.respondHostAction({
      actionId: claimed.actionId,
      claimToken: claimed.claimToken,
      controllerClientSessionId: 'client-A',
      outcome: 'succeeded',
      result: {},
    })
    await wait
    release()
  })

  it('a provider confirmation is a session interaction the controller answers after the deadline', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const runner: TurnRunner = async ({ signal }) => {
      await Promise.race([
        held,
        new Promise<void>((_, rej) => signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true })),
      ])
      return { finalText: 'done' }
    }
    const { runtime, hostActions } = boot(runner, {
      sessionHostId: 'env-ha',
      resolve: () => ({ clientSessionId: 'exec-b', providerDirectory: 'browser/node-b', tag: 'node-b' }),
      members: () => [{ id: 'node-b', offers: ['browser'], grantsCaller: ['browser'] }],
    })
    const session = createBoundSession(runtime, 'desktop')
    await holdTurn(runtime, session.sessionId, { released: held }, 'desktop')
    const wait = runtime.requestHostAction({
      sessionId: session.sessionId,
      toolName: 'browser_snapshot',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: { environmentId: 'node-b' },
      deadlineMs: 1_000,
    })
    wait.catch(() => undefined)
    await new Promise((r) => setTimeout(r, 20))
    const action = hostActions.listOutstanding('exec-b')[0]
    expect(action).toBeTruthy()
    expect(hostActions.listOutstanding('desktop')).toHaveLength(0)
    const raised = runtime.raiseHostActionConfirmation({
      actionId: action!.actionId,
      callerClientSessionId: 'exec-b',
      question: 'Allow device control?',
    })
    let interaction = runtime.get(session.sessionId)?.pendingInteraction
    for (let i = 0; i < 20 && !interaction; i++) {
      await new Promise((r) => setTimeout(r, 10))
      interaction = runtime.get(session.sessionId)?.pendingInteraction
    }
    expect(interaction?.kind).toBe('permission')
    expect(interaction?.message).toBe('Allow device control?')
    hostActions.reconcileExpired(Date.now() + 60_000)
    expect(hostActions.get(action!.actionId)?.state).toBe('pending')
    expect(() => runtime.claimHostAction({
      actionId: action!.actionId,
      expectedVersion: hostActions.get(action!.actionId)!.version,
      controllerClientSessionId: 'exec-b',
    })).toThrow(/confirmation pending/)
    runtime.respondPermission({
      sessionId: session.sessionId,
      interactionId: interaction!.interactionId,
      decision: 'allow',
      client: { clientSessionId: 'desktop' },
      leaseId: 'L',
      generation: 'G',
    })
    await expect(raised).resolves.toEqual({ approved: true })
    expect(runtime.get(session.sessionId)?.pendingInteraction).toBeNull()
    const claimed = runtime.claimHostAction({
      actionId: action!.actionId,
      expectedVersion: hostActions.get(action!.actionId)!.version,
      controllerClientSessionId: 'exec-b',
    })
    runtime.respondHostAction({
      actionId: claimed.actionId,
      claimToken: claimed.claimToken,
      controllerClientSessionId: 'exec-b',
      outcome: 'succeeded',
      result: { ok: true },
    })
    await expect(wait).resolves.toMatchObject({ state: 'succeeded' })
    release()
  })

  describe('a claimed action that waits for its confirmation', () => {
    async function confirming(signal?: AbortSignal) {
      let release!: () => void
      const held = new Promise<void>((r) => { release = r })
      const runner: TurnRunner = async ({ signal: turn }) => {
        await Promise.race([held, new Promise<void>((_, rej) => turn.addEventListener('abort', () => rej(new Error('aborted')), { once: true }))])
        return { finalText: 'done' }
      }
      const booted = boot(runner, {
        sessionHostId: 'env-ha',
        resolve: () => ({ clientSessionId: 'exec-b', providerDirectory: 'browser/node-b', tag: 'node-b' }),
        members: () => [{ id: 'node-b', offers: ['agent'], grantsCaller: ['agent'] }],
      })
      const { runtime, hostActions } = booted
      const session = createBoundSession(runtime, 'desktop')
      await holdTurn(runtime, session.sessionId, { released: held }, 'desktop')
      const wait = runtime.requestHostAction({
        sessionId: session.sessionId,
        toolName: 'terminal_tabs',
        toolGroup: HOST_ACTION_TOOL_GROUPS.superone,
        args: { action: 'run', command: 'uname -s', environmentId: 'node-b' },
        deadlineMs: 1_000,
        ...(signal ? { signal } : {}),
      })
      wait.catch(() => undefined)
      await new Promise((r) => setTimeout(r, 20))
      const action = hostActions.listOutstanding('exec-b')[0]!
      const claimed = runtime.claimHostAction({ actionId: action.actionId, expectedVersion: action.version, controllerClientSessionId: 'exec-b' })
      const raised = runtime.raiseHostActionConfirmation({ actionId: action.actionId, callerClientSessionId: 'exec-b', question: 'Run uname -s?' })
      raised.catch(() => undefined)
      await vi.waitFor(() => expect(runtime.get(session.sessionId)?.pendingInteraction).toBeTruthy())
      return { ...booted, session, wait, claimed, raised, release }
    }

    it('keeps the claim alive past the deadline while the user has not answered', async () => {
      const { runtime, hostActions, session, wait, claimed, raised, release } = await confirming()
      // The member renews its claim while it waits; the deadline is paused, so the renewal is not refused.
      expect(() => hostActions.renewClaim({
        actionId: claimed.actionId, claimToken: claimed.claimToken, controllerClientSessionId: 'exec-b', now: Date.now() + 60_000,
      })).not.toThrow()
      runtime.respondPermission({
        sessionId: session.sessionId,
        interactionId: runtime.get(session.sessionId)!.pendingInteraction!.interactionId,
        decision: 'allow',
        client: { clientSessionId: 'desktop' },
        leaseId: 'L',
        generation: 'G',
      })
      await expect(raised).resolves.toEqual({ approved: true })
      runtime.respondHostAction({ actionId: claimed.actionId, claimToken: claimed.claimToken, controllerClientSessionId: 'exec-b', outcome: 'succeeded', result: { ok: true } })
      await expect(wait).resolves.toMatchObject({ state: 'succeeded' })
      release()
    })

    it('is withdrawn when the member that asked disconnects', async () => {
      const { runtime, session, raised, release } = await confirming()
      runtime.noteHostActionConsumer('exec-b', false)
      await expect(raised).resolves.toEqual({ approved: false })
      expect(runtime.get(session.sessionId)?.pendingInteraction).toBeNull()
      release()
    })

    it('is withdrawn when the action ends', async () => {
      const call = new AbortController()
      const { runtime, session, raised, wait, release } = await confirming(call.signal)
      call.abort()
      await expect(wait).resolves.toMatchObject({ state: 'cancelled' })
      await expect(raised).resolves.toEqual({ approved: false })
      expect(runtime.get(session.sessionId)?.pendingInteraction).toBeNull()
      release()
    })
  })

  it('tells the member that claims a terminal call which repository the session\'s project is', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const { runtime, hostActions } = boot(async ({ signal }) => {
      await Promise.race([held, new Promise<void>((_, rej) => signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true }))])
      return { finalText: 'done' }
    }, {
      sessionHostId: 'env-ha',
      resolve: () => ({ clientSessionId: 'exec-b', providerDirectory: 'browser/node-b', tag: 'node-b' }),
      members: () => [{ id: 'node-b', offers: ['agent', 'browser'], grantsCaller: ['agent', 'browser'] }],
    }, { projectRepoIdentity: (projectId) => (projectId === 'p1' ? 'git:https://github.com/o/r' : null) })
    const session = createBoundSession(runtime, 'desktop')
    await holdTurn(runtime, session.sessionId, { released: held }, 'desktop')
    const claims: Record<string, unknown> = {}
    for (const toolName of ['terminal_tabs', 'browser_snapshot']) {
      runtime.requestHostAction({ sessionId: session.sessionId, toolName, toolGroup: HOST_ACTION_TOOL_GROUPS.superone, args: { environmentId: 'node-b' }, deadlineMs: 1_000 }).catch(() => undefined)
      await new Promise((r) => setTimeout(r, 20))
      const action = hostActions.listOutstanding('exec-b').find((row) => !claims[row.actionId])!
      const claimed = runtime.claimHostAction({ actionId: action.actionId, expectedVersion: action.version, controllerClientSessionId: 'exec-b' })
      claims[action.actionId] = claimed
      claims[toolName] = claimed
    }
    expect(claims.terminal_tabs).toMatchObject({ sessionRepoIdentity: 'git:https://github.com/o/r' })
    expect(claims.browser_snapshot).not.toHaveProperty('sessionRepoIdentity')
    release()
  })

  it('keeps environmentId ordinary for a tool that no mesh member runs', async () => {
    const { runtime, hostActions } = boot(undefined, {
      sessionHostId: 'env-ha',
      resolve: () => ({ clientSessionId: 'exec-b', providerDirectory: 'browser/node-b', tag: 'node-b' }),
      members: () => [{ id: 'node-b', offers: ['browser'], grantsCaller: ['browser'] }],
    })
    const session = createBoundSession(runtime, 'desktop')
    for (const environmentId of ['localhost', 'node-b']) {
      const wait = runtime.requestHostAction({
        sessionId: session.sessionId,
        toolName: 'session_list',
        toolGroup: HOST_ACTION_TOOL_GROUPS.superone,
        args: { environmentId },
        deadlineMs: 1_000,
      })
      wait.catch(() => undefined)
    }
    // Both go to the controller, which resolves the archive selector itself.
    await new Promise((r) => setTimeout(r, 20))
    expect(hostActions.listOutstanding('desktop')).toHaveLength(2)
    expect(hostActions.listOutstanding('exec-b')).toHaveLength(0)
  })

  it('keeps environmentId ordinary while mesh targeting is switched off', async () => {
    const { runtime, hostActions } = boot(undefined, {
      sessionHostId: 'env-ha',
      enabled: () => false,
      resolve: () => ({ clientSessionId: 'exec-b', providerDirectory: 'browser/node-b', tag: 'node-b' }),
      members: () => [{ id: 'node-b', offers: ['browser'], grantsCaller: ['browser'] }],
    })
    const session = createBoundSession(runtime, 'desktop')
    const wait = runtime.requestHostAction({
      sessionId: session.sessionId,
      toolName: 'browser_snapshot',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: { environmentId: 'node-b' },
      deadlineMs: 1_000,
    })
    wait.catch(() => undefined)
    expect(hostActions.listOutstanding('desktop')).toHaveLength(1)
    expect(hostActions.listOutstanding('exec-b')).toHaveLength(0)
  })
})
