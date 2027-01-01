import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  BOT_BEHAVIOR_EVENT_BY_TYPE,
  type BotBehaviorDependencySpec,
  type BotBehaviorMode,
  type BotBehaviorReleaseLock,
  type BotBehaviorRunLog,
  type BotBehaviorTestResult,
  type BotPipelineBaseRef,
  type BotPipelineEventEdit,
  type BotPipelineEventType,
  type BotPipelineStep,
} from '@superone/shared/bot-program'
import { botActionsDir, botBehaviorsDir, listTestFiles } from '@superone/runtime/bot'
import type { BotBehaviorsService } from '../bots/bot-behaviors-service'
import { canUseBotHomeTools } from './bot-tool-registration'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

export interface BotBehaviorToolInput {
  action: 'status' | 'logs' | 'configure' | 'fork' | 'use_upstream' | 'test' | 'dry_run' | 'commit' | 'deploy' | 'rollback' | 'set_mode'
  scope?: 'behaviors' | 'actions' | 'pipeline' | 'all'
  target?: string
  eventType?: BotPipelineEventType
  event?: unknown
  state?: Record<string, unknown>
  kv?: Record<string, unknown>
  status?: BotBehaviorRunLog['status']
  limit?: number
  message?: string
  reason?: string
  revision?: string
  mode?: BotBehaviorMode
  version?: string
  base?: BotPipelineBaseRef | null
  dependencies?: Record<string, BotBehaviorDependencySpec | null>
  edits?: BotPipelineEventEdit[]
  replace?: BotPipelineStep[]
  clearEventOverride?: boolean
}

export interface BotBehaviorToolRuntime {
  behaviors: BotBehaviorsService
  resolveBotForSession: (sessionId: string) => { botId: string; homePath: string; role: string } | null
}

let runtime: BotBehaviorToolRuntime | null = null

export function setBotBehaviorToolRuntime(next: BotBehaviorToolRuntime | null): void {
  runtime = next
}

function resolveTestTargets(homePath: string, scope: 'behaviors' | 'actions', target?: string): string[] | undefined {
  const cleaned = target?.trim().replace(/\\/g, '/')
  if (!cleaned) return undefined
  const baseDir = scope === 'behaviors' ? botBehaviorsDir(homePath) : botActionsDir(homePath)
  const all = listTestFiles(baseDir, scope)
  if (all.includes(cleaned)) return [cleaned]
  if (scope === 'behaviors') {
    const prefix = cleaned.endsWith('/') ? cleaned : `${cleaned}/`
    const inDir = all.filter((item) => item.startsWith(prefix))
    if (inDir.length > 0) return inDir
    const direct = `${cleaned.replace(/\.(ts|mts|cts|js|mjs|cjs)$/i, '')}.test.ts`
    if (all.includes(direct)) return [direct]
  } else {
    const withTest = cleaned.endsWith('.test.ts')
      ? cleaned
      : `${cleaned.replace(/\.(ts|mts|cts|js|mjs|cjs)$/i, '')}.test.ts`
    if (all.includes(withTest)) return [withTest]
  }
  return [cleaned]
}

async function runScopedTests(
  behaviors: BotBehaviorsService,
  botId: string,
  homePath: string,
  scope: 'behaviors' | 'actions',
  target?: string,
): Promise<BotBehaviorTestResult> {
  const resolved = resolveTestTargets(homePath, scope, target)
  if (!resolved) return behaviors.runTests(botId, scope)
  if (resolved.length === 1) return behaviors.runTests(botId, scope, resolved[0])
  const files: BotBehaviorTestResult['files'] = []
  for (const file of resolved) {
    const part = await behaviors.runTests(botId, scope, file)
    files.push(...part.files)
  }
  return { scope, ok: files.every((item) => item.ok), files }
}

function resolveActionDryRunTarget(homePath: string, target: string): string {
  const cleaned = target.trim().replace(/\\/g, '/')
  if (/\.(ts|mts|cts|js|mjs|cjs)$/i.test(cleaned)) return cleaned
  const candidate = `${cleaned}.ts`
  if (existsSync(join(botActionsDir(homePath), candidate))) return candidate
  return cleaned
}

function resolveRollbackRevision(
  revisions: Array<{ hash: string; shortHash: string; label: string; isDeployed: boolean }>,
  requested?: string,
): { hash: string; label: string } {
  if (revisions.length === 0) {
    throw Object.assign(new Error('No committed behavior revisions found to roll back to.'), { code: 'failed_precondition' })
  }
  const query = requested?.trim()
  if (query) {
    const match = revisions.find(
      (rev) => rev.hash === query || rev.shortHash === query || rev.label.toLowerCase() === query.toLowerCase() || rev.hash.startsWith(query),
    )
    if (!match) {
      throw Object.assign(new Error(`Revision "${query}" not found. Call bot_behavior({ action: "status" }) to list available revisions.`), { code: 'not_found' })
    }
    return { hash: match.hash, label: match.label }
  }
  const deployedIndex = revisions.findIndex((rev) => rev.isDeployed)
  const fallback = deployedIndex >= 0 ? revisions[deployedIndex + 1] : revisions[1]
  if (!fallback) {
    throw Object.assign(new Error('Already on the earliest revision; no earlier revision to roll back to.'), { code: 'failed_precondition' })
  }
  return { hash: fallback.hash, label: fallback.label }
}

function summarizeLock(lock: BotBehaviorReleaseLock | null | undefined) {
  if (!lock) return null
  const dependencies: Record<string, { source: string; version?: string; selector?: string; provenance?: unknown }> = {}
  for (const [id, dep] of Object.entries(lock.dependencies)) {
    dependencies[id] = {
      source: dep.source,
      ...(dep.version ? { version: dep.version } : {}),
      ...(dep.selector ? { selector: dep.selector } : {}),
      ...(dep.provenance ? { provenance: dep.provenance } : {}),
    }
  }
  return {
    base: lock.base ? { id: lock.base.id, version: lock.base.version, selector: lock.base.selector } : null,
    dependencies,
    effectivePipelineDigest: lock.effectivePipelineDigest,
    ...(lock.origin ? { origin: lock.origin } : {}),
    ...(lock.reason ? { reason: lock.reason } : {}),
    ...(lock.blockedUpgrades?.length ? { blockedUpgrades: lock.blockedUpgrades } : {}),
  }
}

const ALLOWED_TOOL_KEYS = new Set([
  'action',
  'scope',
  'target',
  'eventType',
  'event',
  'state',
  'kv',
  'status',
  'limit',
  'message',
  'reason',
  'revision',
  'mode',
  'version',
  'base',
  'dependencies',
  'edits',
  'replace',
  'clearEventOverride',
])

export async function executeBotBehavior(
  args: BotBehaviorToolInput,
  sessionId: string,
  activeRuntime: BotBehaviorToolRuntime | null = runtime,
): Promise<Record<string, unknown>> {
  if (!activeRuntime) {
    throw Object.assign(new Error('Bot behavior runtime is not initialized.'), { code: 'failed_precondition' })
  }
  const owner = activeRuntime.resolveBotForSession(sessionId)
  if (!owner) {
    throw Object.assign(new Error('bot_behavior is only available to a bot session in its own home.'), { code: 'permission_denied' })
  }
  for (const key of Object.keys(args as unknown as Record<string, unknown>)) {
    if (!ALLOWED_TOOL_KEYS.has(key)) {
      throw Object.assign(new Error(`Unsupported or unauthorized parameter "${key}". User constraints cannot be overridden via bot_behavior.`), { code: 'permission_denied' })
    }
  }
  const { behaviors } = activeRuntime
  const { botId, homePath } = owner

  switch (args.action) {
    case 'status': {
      const view = await behaviors.getView(botId)
      const draftView = view.selectedRef?.kind === 'draft' ? view : await behaviors.getView(botId, { kind: 'draft' })
      const runningView =
        view.repo?.mode === 'default'
          ? await behaviors.getView(botId, { kind: 'default' })
          : view.repo?.deployedCommit
            ? await behaviors.getView(botId, { kind: 'revision', hash: view.repo.deployedCommit })
            : view
      return {
        action: 'status',
        botId,
        behaviorsDir: view.behaviorsDir,
        actionsDir: view.actionsDir,
        pipelinePath: view.pipelinePath,
        pipeline: view.pipeline,
        ...(view.pipelineError ? { pipelineError: view.pipelineError } : {}),
        ...(view.activeError ? { activeError: view.activeError } : {}),
        runningLock: summarizeLock(runningView.lock),
        draftPreview: {
          declaration: draftView.declaration ?? null,
          effectivePipeline: draftView.pipeline,
          ...(draftView.pipelineError ? { error: draftView.pipelineError } : {}),
          lock: summarizeLock(draftView.lock),
        },
        availableVersions: behaviors.getAvailableVersions(),
        constraints: behaviors.getActiveUserConstraints(botId),
        blockedUpgrades: runningView.lock?.blockedUpgrades ?? [],
        updateDiagnostic: behaviors.getUpdateDiagnostic(botId),
        repo: view.repo
          ? {
              mode: view.repo.mode,
              dirty: view.repo.dirty,
              undeployedChanges: view.repo.undeployedChanges,
              mainCommit: view.repo.mainCommit,
              deployedCommit: view.repo.deployedCommit,
              runningRevision: view.repo.runningRevision ?? null,
              hasUpstreamUpdate: view.repo.hasUpstreamUpdate,
              upstreamBehindCount: view.repo.upstreamBehindCount,
              revisions: view.repo.revisions.slice(0, 15).map((rev) => ({
                label: rev.label,
                shortHash: rev.shortHash,
                hash: rev.hash,
                message: rev.message,
                isDeployed: rev.isDeployed,
                isHead: rev.isHead,
                ...(rev.origin ? { origin: rev.origin } : {}),
                ...(rev.reason ? { reason: rev.reason } : {}),
                ...(rev.baseVersion !== undefined ? { baseVersion: rev.baseVersion } : {}),
                ...(rev.changedSummary ? { changedSummary: rev.changedSummary } : {}),
                createdAt: rev.createdAt,
              })),
            }
          : null,
        behaviors: view.behaviors.map((item) => ({
          id: item.id,
          eventType: item.eventType,
          enabled: item.enabled,
          handlerFile: item.handlerFile ?? item.file,
          ...(item.sourceKind ? { sourceKind: item.sourceKind } : {}),
          ...(item.version ? { version: item.version } : {}),
          ...(item.selector ? { selector: item.selector } : {}),
          ...(item.actionsRevision ? { actionsRevision: item.actionsRevision } : {}),
          ...(item.timeoutMs !== undefined ? { timeoutMs: item.timeoutMs } : {}),
          ...(item.testFile ? { testFile: item.testFile } : {}),
          ...(item.lastStatus ? { lastStatus: item.lastStatus } : {}),
          ...(item.lastDurationMs !== undefined ? { lastDurationMs: item.lastDurationMs } : {}),
          ...(item.lastError ? { lastError: item.lastError } : {}),
          ...(item.lastTestOk !== undefined ? { lastTestOk: item.lastTestOk } : {}),
          ...(item.lastTestError ? { lastTestError: item.lastTestError } : {}),
        })),
        actions: view.actions.map((item) => ({
          name: item.name,
          file: item.file,
          ...(item.testFile ? { testFile: item.testFile } : {}),
          ...(item.lastTestOk !== undefined ? { lastTestOk: item.lastTestOk } : {}),
          ...(item.lastTestError ? { lastTestError: item.lastTestError } : {}),
        })),
      }
    }

    case 'configure': {
      const result = await behaviors.configureDraft(botId, {
        ...(args.base !== undefined ? { base: args.base } : {}),
        ...(args.dependencies !== undefined ? { dependencies: args.dependencies } : {}),
        ...(args.eventType ? { eventType: args.eventType } : {}),
        ...(args.edits !== undefined ? { edits: args.edits } : {}),
        ...(args.replace !== undefined ? { replace: args.replace } : {}),
        ...(args.clearEventOverride !== undefined ? { clearEventOverride: args.clearEventOverride } : {}),
      })
      return {
        action: 'configure',
        ok: true,
        ...(args.reason ? { reason: args.reason } : {}),
        declaration: result.declaration,
        effectivePipeline: result.effectivePipeline,
        lock: summarizeLock(result.lock),
      }
    }

    case 'fork': {
      if (!args.target?.trim()) {
        throw Object.assign(new Error('target behavior id is required for action="fork".'), { code: 'invalid_argument' })
      }
      const res = await behaviors.forkBehavior(botId, args.target.trim())
      return {
        action: 'fork',
        ok: true,
        ...(args.reason ? { reason: args.reason } : {}),
        ...res,
      }
    }

    case 'use_upstream': {
      if (!args.target?.trim()) {
        throw Object.assign(new Error('target behavior id is required for action="use_upstream".'), { code: 'invalid_argument' })
      }
      const res = await behaviors.useUpstreamBehavior(botId, args.target.trim(), args.version?.trim() || 'latest')
      return {
        action: 'use_upstream',
        ok: true,
        ...(args.reason ? { reason: args.reason } : {}),
        declaration: res.declaration,
        lock: summarizeLock(res.lock),
        ...(res.backupPath ? { backupPath: res.backupPath } : {}),
      }
    }

    case 'logs': {
      const logs = behaviors.getLogs(botId, {
        ...(args.target ? { behavior: args.target } : {}),
        ...(args.eventType ? { eventType: args.eventType } : {}),
        ...(args.status ? { status: args.status } : {}),
        ...(args.limit ? { limit: args.limit } : {}),
      })
      return {
        action: 'logs',
        count: logs.length,
        logs: logs.map((log) => ({
          id: log.id,
          eventType: log.eventType,
          behaviorId: log.behaviorId,
          behaviorFile: log.behaviorFile,
          status: log.status,
          ...(log.action ? { action: log.action } : {}),
          durationMs: log.durationMs,
          ...(log.error ? { error: log.error } : {}),
          ...(log.trace ? { trace: log.trace } : {}),
          createdAt: log.createdAt,
        })),
      }
    }

    case 'test': {
      const scope = args.scope === 'actions' || args.scope === 'all' ? args.scope : 'behaviors'
      if (scope === 'all') {
        const behaviorRes = await runScopedTests(behaviors, botId, homePath, 'behaviors')
        const actionRes = await runScopedTests(behaviors, botId, homePath, 'actions')
        return {
          action: 'test',
          scope: 'all',
          ok: behaviorRes.ok && actionRes.ok,
          behaviors: behaviorRes,
          actions: actionRes,
        }
      }
      const res = await runScopedTests(behaviors, botId, homePath, scope, args.target)
      return {
        action: 'test',
        scope,
        ok: res.ok,
        files: res.files,
      }
    }

    case 'dry_run': {
      const wantsPipeline = args.scope === 'pipeline' || (!args.target && Boolean(args.eventType))
      if (wantsPipeline) {
        const result = await behaviors.dryRunPipeline(botId, {
          eventType: args.eventType ?? 'message_received',
          event: args.event,
          state: args.state,
          initialKv: args.kv,
        })
        return { action: 'dry_run', scope: 'pipeline', ...result }
      }
      if (!args.target?.trim()) {
        throw Object.assign(
          new Error('target is required for single-file dry_run, or pass scope="pipeline" (with optional eventType) to dry-run the full pipeline.'),
          { code: 'invalid_argument' },
        )
      }
      const scope = args.scope === 'actions' ? 'actions' : 'behaviors'
      const file = scope === 'actions' ? resolveActionDryRunTarget(homePath, args.target) : args.target.trim().replace(/\\/g, '/')
      const event = args.event ?? (scope === 'behaviors' && args.eventType ? BOT_BEHAVIOR_EVENT_BY_TYPE[args.eventType].examplePayload : undefined)
      const result = await behaviors.dryRun(botId, { scope, file, event, state: args.state, initialKv: args.kv })
      return { action: 'dry_run', ...result }
    }

    case 'commit': {
      const view = await behaviors.commit(botId, args.message)
      const head = view.repo?.revisions.find((rev) => rev.isHead) ?? view.repo?.revisions[0]
      return {
        action: 'commit',
        commitHash: view.repo?.mainCommit ?? null,
        label: head?.label ?? null,
        deployedCommit: view.repo?.deployedCommit ?? null,
        dirty: view.repo?.dirty ?? false,
        undeployedChanges: view.repo?.undeployedChanges ?? false,
      }
    }

    case 'deploy': {
      let view = await behaviors.deploy(botId, args.message, sessionId, {
        origin: 'agent',
        reason: args.reason ?? args.message,
      })
      if (view.repo?.mode === 'default') {
        view = await behaviors.setMode(botId, 'custom', sessionId)
      }
      const deployed = view.repo?.revisions.find((rev) => rev.isDeployed)
      return {
        action: 'deploy',
        ok: true,
        mode: view.repo?.mode ?? 'custom',
        deployedCommit: view.repo?.deployedCommit ?? null,
        label: deployed?.label ?? null,
        undeployedChanges: view.repo?.undeployedChanges ?? false,
      }
    }

    case 'rollback': {
      const currentView = await behaviors.getView(botId)
      const revisions = currentView.repo?.revisions ?? []
      const target = resolveRollbackRevision(revisions, args.revision)
      let view = await behaviors.rollback(botId, target.hash, sessionId, {
        reason: args.reason ?? `Rollback to ${target.label}`,
      })
      if (view.repo?.mode === 'default') {
        view = await behaviors.setMode(botId, 'custom', sessionId)
      }
      return {
        action: 'rollback',
        ok: true,
        mode: view.repo?.mode ?? 'custom',
        deployedCommit: view.repo?.deployedCommit ?? target.hash,
        label: target.label,
      }
    }

    case 'set_mode': {
      if (args.mode !== 'default' && args.mode !== 'custom') {
        throw Object.assign(new Error('mode must be "default" or "custom" for action="set_mode".'), { code: 'invalid_argument' })
      }
      const view = await behaviors.setMode(botId, args.mode, sessionId)
      return { action: 'set_mode', mode: view.repo?.mode ?? args.mode }
    }
  }
}

export async function botBehaviorHandler(
  args: Record<string, unknown>,
  deps: BuiltInSuperoneToolDeps,
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  const sessionProjectPath = deps.sessionHost?.getSession?.(deps.sessionId)?.projectPath
  if (!canUseBotHomeTools(deps.sessionId, sessionProjectPath)) {
    return {
      isError: true,
      content: [{ type: 'text', text: '[Error] bot_behavior is only available inside a bot session running in its own home.' }],
    }
  }
  try {
    const out = await executeBotBehavior(args as unknown as BotBehaviorToolInput, deps.sessionId)
    return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: `[Error] ${err instanceof Error ? err.message : String(err)}` }],
    }
  }
}
