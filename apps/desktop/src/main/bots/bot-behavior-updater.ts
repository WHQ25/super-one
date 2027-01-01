import { createHash, randomUUID } from 'node:crypto'
import type {
  BotBehaviorCatalog,
  BotBehaviorMode,
  BotBehaviorReleaseLock,
  BotBehaviorResolutionError,
  BotBehaviorTestFileResult,
  BotBehaviorUpdateDiagnostic,
  BotBehaviorUserConstraint,
} from '@superone/shared/bot-program'
import {
  activateBehaviorReleaseRefs,
  canonicalJson,
  checkLockConstraints,
  extractRetainedCatalogFromLock,
  getBehaviorRefCommit,
  migrateBotBehaviorRepo,
  readPipelineManifest,
  readSnapshotLock,
  resolveBehaviorRefDir,
  setVerifiedDefaultRef,
} from '@superone/runtime/bot'
import { computeCatalogSuppressionKey, computeLockFingerprint, detectSilentDowngrade } from './bot-behavior-ops'
import { buildReleaseCandidate, verifyRelease } from './bot-program-release'
import { redactText } from './bot-redaction'

export type AutomaticUpdateResult =
  | { status: 'updated'; revisionId: string; lock: BotBehaviorReleaseLock | null }
  | { status: 'up_to_date' | 'skipped'; reason?: string }
  | { status: 'blocked' | 'failed'; diagnostic: BotBehaviorUpdateDiagnostic }

export interface AutomaticUpdateContext {
  resolveBot: (botId: string) => { botId: string; homePath: string } | null
  checkActivation?: (botId: string) => void
  getCatalog: () => BotBehaviorCatalog
  ensureWorkspace: (botHomePath: string) => Promise<{ behaviorsDir: string }>
  isMigrated: (botId: string) => boolean
  markMigrated: (botId: string) => void
  getRawMode: (botId: string) => BotBehaviorMode | null
  getMode: (botId: string) => BotBehaviorMode
  getActiveUserConstraints: (botId: string) => BotBehaviorUserConstraint[]
  getUpdateDiagnostic: (botId: string) => BotBehaviorUpdateDiagnostic | null
  setUpdateDiagnostic: (botId: string, diagnostic: BotBehaviorUpdateDiagnostic | null) => void
  getSuppressedUpdates: (botId: string) => string[]
  recordTest: (botId: string, scope: 'behaviors' | 'actions', item: BotBehaviorTestFileResult) => void
  clearActiveError: (botId: string) => void
  onChanged?: (botId: string) => void
  serializeRelease: <T>(botId: string, work: () => Promise<T>) => Promise<T>
}

export function applyAutomaticBotBehaviorUpdate(
  ctx: AutomaticUpdateContext,
  botId: string,
  options?: { catalog?: BotBehaviorCatalog; force?: boolean; reason?: string },
): Promise<AutomaticUpdateResult> {
  return ctx.serializeRelease(botId, async () => {
    const bot = ctx.resolveBot(botId)
    if (!bot) return { status: 'skipped', reason: 'bot_not_found' }
    try {
      ctx.checkActivation?.(botId)
    } catch {
      return { status: 'skipped', reason: 'not_runnable' }
    }
    const catalog = options?.catalog ?? ctx.getCatalog()
    const { behaviorsDir } = await ctx.ensureWorkspace(bot.homePath)
    if (!ctx.isMigrated(botId)) {
      const migration = await migrateBotBehaviorRepo({
        botHomePath: bot.homePath,
        mode: ctx.getRawMode(botId),
        catalog,
        verifyBeforeActivate: async (migratedCommit) => {
          await verifyRelease(
            bot.homePath,
            migratedCommit,
            (scope, item) => ctx.recordTest(botId, scope, item),
            { constraints: ctx.getActiveUserConstraints(botId) },
          )
          ctx.checkActivation?.(botId)
        },
      })
      if (migration.status === 'migrated' || migration.status === 'already_migrated') {
        ctx.markMigrated(botId)
      } else {
        return { status: 'skipped', reason: `migration_${migration.status}` }
      }
    }
    const constraints = ctx.getActiveUserConstraints(botId)

    if (ctx.getMode(botId) === 'default') {
      const upstreamHash = await getBehaviorRefCommit(behaviorsDir, 'refs/heads/upstream')
      if (!upstreamHash) return { status: 'up_to_date', reason: 'default_mode' }
      const currentVerified = await getBehaviorRefCommit(behaviorsDir, 'refs/superone/default-verified')
      const defaultCandidateKey = createHash('sha256')
        .update(
          canonicalJson({
            mode: 'default',
            currentVerified: currentVerified ?? null,
            upstream: upstreamHash,
            constraints: constraints.map((c) => c.id),
          }),
        )
        .digest('hex')
      const existingDefaultDiag = ctx.getUpdateDiagnostic(botId)
      if (
        !options?.force &&
        existingDefaultDiag &&
        existingDefaultDiag.deployedRevision === (currentVerified ?? upstreamHash) &&
        existingDefaultDiag.candidateKey === defaultCandidateKey
      ) {
        return { status: 'skipped', reason: 'already_failed' }
      }
      try {
        await verifyRelease(
          bot.homePath,
          upstreamHash,
          (scope, item) => ctx.recordTest(botId, scope, item),
          { constraints },
        )
        ctx.checkActivation?.(botId)
        const liveConstraints = ctx.getActiveUserConstraints(botId)
        const dir = await resolveBehaviorRefDir(bot.homePath, { kind: 'revision', hash: upstreamHash })
        const manifest = readPipelineManifest(dir)
        if (manifest.ok) {
          const constraintErr = checkLockConstraints(manifest.value, readSnapshotLock(dir), liveConstraints)
          if (constraintErr) {
            throw Object.assign(new Error(constraintErr.message), { resolutionError: constraintErr })
          }
        }
        if (currentVerified === upstreamHash) {
          ctx.setUpdateDiagnostic(botId, null)
          return { status: 'up_to_date', reason: 'default_verified' }
        }
        await setVerifiedDefaultRef(behaviorsDir, upstreamHash)
        ctx.setUpdateDiagnostic(botId, null)
        ctx.onChanged?.(botId)
        return { status: 'updated', revisionId: upstreamHash, lock: readSnapshotLock(dir) }
      } catch (err) {
        const now = new Date().toISOString()
        const sameKey = existingDefaultDiag?.candidateKey === defaultCandidateKey
        const resErr = (err as { resolutionError?: BotBehaviorResolutionError })?.resolutionError
        const diag: BotBehaviorUpdateDiagnostic = {
          id: sameKey ? existingDefaultDiag.id : `bdiag_${randomUUID()}`,
          botId,
          deployedRevision: currentVerified ?? upstreamHash,
          candidateKey: defaultCandidateKey,
          code: resErr?.code ?? 'validation_failed',
          message: redactText(err instanceof Error ? err.message : String(err)),
          ...(resErr?.eventType ? { eventType: resErr.eventType } : {}),
          ...(resErr?.behaviorId ? { behaviorId: resErr.behaviorId } : {}),
          ...(resErr?.requirement ? { requirement: resErr.requirement } : {}),
          firstSeenAt: sameKey ? existingDefaultDiag.firstSeenAt : now,
          lastSeenAt: now,
          ...(sameKey && existingDefaultDiag.surfacedInReviewIds ? { surfacedInReviewIds: existingDefaultDiag.surfacedInReviewIds } : {}),
        }
        ctx.setUpdateDiagnostic(botId, diag)
        ctx.onChanged?.(botId)
        return { status: 'failed', diagnostic: diag }
      }
    }

    const expectedDeployed = await getBehaviorRefCommit(behaviorsDir, 'refs/heads/deployed')
    if (!expectedDeployed) return { status: 'skipped', reason: 'no_deployed_revision' }
    const rollbackSuppressionKey = computeCatalogSuppressionKey(expectedDeployed, catalog)
    if (!options?.force && ctx.getSuppressedUpdates(botId).includes(rollbackSuppressionKey)) {
      return { status: 'skipped', reason: 'suppressed_by_rollback' }
    }
    const deployedDir = await resolveBehaviorRefDir(bot.homePath, { kind: 'revision', hash: expectedDeployed })
    const previousLock = readSnapshotLock(deployedDir)
    const candidateKey = createHash('sha256')
      .update(
        canonicalJson({
          deployed: expectedDeployed,
          bases: catalog.bases.map((b) => `${b.id}@${b.version}:${b.digest}`),
          behaviors: catalog.behaviors.map((b) => `${b.id}@${b.version}:${b.digest}`),
          constraints: constraints.map((c) => c.id),
        }),
      )
      .digest('hex')

    const existingDiag = ctx.getUpdateDiagnostic(botId)
    if (!options?.force && existingDiag && existingDiag.deployedRevision === expectedDeployed && existingDiag.candidateKey === candidateKey) {
      return { status: 'skipped', reason: 'already_failed' }
    }

    const persistDiagnostic = (
      code: string,
      message: string,
      extra?: Partial<BotBehaviorUpdateDiagnostic>,
    ): BotBehaviorUpdateDiagnostic => {
      const now = new Date().toISOString()
      const sameKey = existingDiag?.candidateKey === candidateKey
      const diag: BotBehaviorUpdateDiagnostic = {
        id: sameKey ? existingDiag.id : `bdiag_${randomUUID()}`,
        botId,
        deployedRevision: extra?.deployedRevision ?? expectedDeployed,
        candidateKey,
        code,
        message: redactText(message),
        ...(extra?.eventType ? { eventType: extra.eventType } : {}),
        ...(extra?.behaviorId ? { behaviorId: extra.behaviorId } : {}),
        ...(extra?.requirement ? { requirement: extra.requirement } : {}),
        ...(extra?.blockedUpgrades?.length ? { blockedUpgrades: extra.blockedUpgrades } : {}),
        firstSeenAt: sameKey ? existingDiag.firstSeenAt : now,
        lastSeenAt: now,
        ...(sameKey && existingDiag.surfacedInReviewIds ? { surfacedInReviewIds: existingDiag.surfacedInReviewIds } : {}),
      }
      ctx.setUpdateDiagnostic(botId, diag)
      ctx.onChanged?.(botId)
      return diag
    }

    try {
      const built = await buildReleaseCandidate({
        homePath: bot.homePath,
        source: { kind: 'commit', commitHash: expectedDeployed, fromSnapshot: true, reuseActionsFromCommit: expectedDeployed },
        catalog,
        retainedCatalog: extractRetainedCatalogFromLock(previousLock),
        previousLock,
        constraints,
        origin: 'auto_update',
        reason: options?.reason ?? 'Catalog update',
        parents: [expectedDeployed],
      })

      const downgradeErr = detectSilentDowngrade(previousLock, built.lock)
      if (downgradeErr) {
        throw Object.assign(new Error(downgradeErr), {
          resolutionError: { code: 'unavailable_version', message: downgradeErr },
        })
      }

      const blockedUpgrades = built.lock?.blockedUpgrades ?? []
      const prevFp = computeLockFingerprint(previousLock)
      const nextFp = computeLockFingerprint(built.lock)
      if (prevFp && nextFp && prevFp === nextFp) {
        if (blockedUpgrades.length > 0) {
          const top = blockedUpgrades[0]!
          const diagnostic = persistDiagnostic(top.code, top.reason, {
            eventType: top.eventType,
            behaviorId: top.id,
            requirement: top.requirement,
            blockedUpgrades,
          })
          return { status: 'blocked', diagnostic }
        }
        ctx.setUpdateDiagnostic(botId, null)
        return { status: 'up_to_date' }
      }
      if (!options?.force && nextFp && ctx.getSuppressedUpdates(botId).includes(nextFp)) {
        return { status: 'skipped', reason: 'suppressed_by_rollback' }
      }

      await verifyRelease(
        bot.homePath,
        built.commitHash,
        (scope, item) => ctx.recordTest(botId, scope, item),
        { constraints },
      )

      await activateBehaviorReleaseRefs(behaviorsDir, {
        deployedCommit: built.commitHash,
        expectedDeployed,
        assertActive: () => {
          ctx.checkActivation?.(botId)
          const liveConstraints = ctx.getActiveUserConstraints(botId)
          const constraintErr = checkLockConstraints(built.effectivePipeline, built.lock, liveConstraints)
          if (constraintErr) {
            throw Object.assign(new Error(constraintErr.message), { resolutionError: constraintErr })
          }
        },
      })

      if (blockedUpgrades.length > 0) {
        const top = blockedUpgrades[0]!
        persistDiagnostic(top.code, top.reason, {
          deployedRevision: built.commitHash,
          eventType: top.eventType,
          behaviorId: top.id,
          requirement: top.requirement,
          blockedUpgrades,
        })
      } else {
        ctx.setUpdateDiagnostic(botId, null)
      }
      ctx.clearActiveError(botId)
      ctx.onChanged?.(botId)
      return { status: 'updated', revisionId: built.commitHash, lock: built.lock }
    } catch (err) {
      const resErr = (err as { resolutionError?: BotBehaviorResolutionError })?.resolutionError
      const diagnostic = persistDiagnostic(
        resErr?.code ?? 'validation_failed',
        err instanceof Error ? err.message : String(err),
        {
          eventType: resErr?.eventType,
          behaviorId: resErr?.behaviorId,
          requirement: resErr?.requirement,
        },
      )
      return { status: 'failed', diagnostic }
    }
  })
}

export interface BotBehaviorAutoUpdaterTarget {
  botId: string
  computerKind: string
  paused?: boolean
}

export interface BotBehaviorAutoUpdaterDeps {
  listBots: () => BotBehaviorAutoUpdaterTarget[]
  applyUpdate: (botId: string, options?: { catalog?: BotBehaviorCatalog; force?: boolean; reason?: string }) => Promise<AutomaticUpdateResult>
  maxConcurrency?: number
  enabled?: boolean
  onError?: (botId: string, error: unknown) => void
}

export class BotBehaviorAutoUpdater {
  private suspended: boolean
  private disposed = false
  private readonly maxConcurrency: number
  private readonly inFlight = new Set<string>()
  private pendingTimer: ReturnType<typeof setTimeout> | null = null
  private activeRun: Promise<Map<string, AutomaticUpdateResult>> | null = null
  private rerunRequested = false

  constructor(private readonly deps: BotBehaviorAutoUpdaterDeps) {
    this.suspended = deps.enabled === false || process.env.SUPERONE_DISABLE_BEHAVIOR_AUTO_UPDATE === '1'
    this.maxConcurrency = Math.max(1, deps.maxConcurrency ?? 2)
  }

  isSuspended(): boolean {
    return this.suspended
  }

  suspend(): void {
    this.suspended = true
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer)
      this.pendingTimer = null
    }
  }

  resume(reconcile = false): void {
    this.suspended = false
    if (reconcile && !this.disposed) this.scheduleReconcile(0)
  }

  scheduleReconcile(delayMs = 0): void {
    if (this.disposed || this.suspended) return
    if (this.pendingTimer) return
    const timer = setTimeout(() => {
      this.pendingTimer = null
      if (this.disposed || this.suspended) return
      void this.reconcileNow().catch(() => {})
    }, Math.max(0, delayMs))
    if (typeof timer.unref === 'function') timer.unref()
    this.pendingTimer = timer
  }

  async reconcileBot(
    botId: string,
    options?: { catalog?: BotBehaviorCatalog; force?: boolean; reason?: string },
  ): Promise<AutomaticUpdateResult> {
    if (this.disposed) return { status: 'skipped', reason: 'disposed' }
    if (this.suspended) return { status: 'skipped', reason: 'suspended' }
    const target = this.deps.listBots().find((b) => b.botId === botId)
    if (!target) return { status: 'skipped', reason: 'bot_not_found' }
    if (target.computerKind !== 'host') return { status: 'skipped', reason: 'unsupported_host' }
    if (target.paused) return { status: 'skipped', reason: 'paused' }
    if (this.inFlight.has(botId)) return { status: 'skipped', reason: 'in_flight' }
    this.inFlight.add(botId)
    try {
      return await this.deps.applyUpdate(botId, options)
    } catch (err) {
      this.deps.onError?.(botId, err)
      return { status: 'skipped', reason: 'unexpected_error' }
    } finally {
      this.inFlight.delete(botId)
    }
  }

  reconcileNow(options?: { catalog?: BotBehaviorCatalog; force?: boolean; reason?: string }): Promise<Map<string, AutomaticUpdateResult>> {
    if (this.disposed || this.suspended) return Promise.resolve(new Map())
    if (this.activeRun) {
      this.rerunRequested = true
      return this.activeRun
    }
    const run = (async () => {
      const results = new Map<string, AutomaticUpdateResult>()
      const eligible = this.deps
        .listBots()
        .filter((bot) => bot.computerKind === 'host' && !bot.paused)
      let cursor = 0
      const worker = async () => {
        while (!this.disposed && !this.suspended) {
          const idx = cursor
          cursor += 1
          if (idx >= eligible.length) return
          const target = eligible[idx]!
          const res = await this.reconcileBot(target.botId, options)
          results.set(target.botId, res)
        }
      }
      const count = Math.min(this.maxConcurrency, eligible.length)
      await Promise.all(Array.from({ length: count }, () => worker()))
      return results
    })().finally(() => {
      if (this.activeRun === run) this.activeRun = null
      if (this.rerunRequested && !this.disposed && !this.suspended) {
        this.rerunRequested = false
        this.scheduleReconcile(0)
      }
    })
    this.activeRun = run
    return run
  }

  dispose(): void {
    this.disposed = true
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer)
      this.pendingTimer = null
    }
  }
}
