import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type {
  BotBehaviorMode,
  BotBehaviorRunLog,
  BotBehaviorTestResult,
  BotPipelineEventType,
} from '@superone/shared/bot-program'
import { botActionsDir, botBehaviorsDir, listTestFiles } from '@superone/runtime/bot'
import type { BotBehaviorsService } from '../bots/bot-behaviors-service'
import { canUseBotHomeTools } from './bot-tool-registration'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

export interface BotBehaviorToolInput {
  action: 'status' | 'logs' | 'test' | 'dry_run' | 'commit' | 'deploy' | 'rollback' | 'set_mode'
  scope?: 'behaviors' | 'actions' | 'pipeline' | 'all'
  target?: string
  eventType?: BotPipelineEventType
  event?: unknown
  state?: Record<string, unknown>
  kv?: Record<string, unknown>
  status?: BotBehaviorRunLog['status']
  limit?: number
  message?: string
  revision?: string
  mode?: BotBehaviorMode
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
  const { behaviors } = activeRuntime
  const { botId, homePath } = owner

  switch (args.action) {
    case 'status': {
      const view = await behaviors.getView(botId)
      return {
        action: 'status',
        botId,
        behaviorsDir: view.behaviorsDir,
        actionsDir: view.actionsDir,
        pipelinePath: view.pipelinePath,
        pipeline: view.pipeline,
        ...(view.pipelineError ? { pipelineError: view.pipelineError } : {}),
        ...(view.activeError ? { activeError: view.activeError } : {}),
        repo: view.repo
          ? {
              mode: view.repo.mode,
              dirty: view.repo.dirty,
              undeployedChanges: view.repo.undeployedChanges,
              mainCommit: view.repo.mainCommit,
              deployedCommit: view.repo.deployedCommit,
              hasUpstreamUpdate: view.repo.hasUpstreamUpdate,
              upstreamBehindCount: view.repo.upstreamBehindCount,
              revisions: view.repo.revisions.slice(0, 15).map((rev) => ({
                label: rev.label,
                shortHash: rev.shortHash,
                hash: rev.hash,
                message: rev.message,
                isDeployed: rev.isDeployed,
                isHead: rev.isHead,
                createdAt: rev.createdAt,
              })),
            }
          : null,
        behaviors: view.behaviors.map((item) => ({
          id: item.id,
          eventType: item.eventType,
          enabled: item.enabled,
          handlerFile: item.handlerFile ?? item.file,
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
          eventType: args.eventType ?? 'message',
          event: args.event,
          state: args.state,
          initialKv: args.kv,
        })
        return {
          action: 'dry_run',
          scope: 'pipeline',
          ...result,
        }
      }
      if (!args.target?.trim()) {
        throw Object.assign(
          new Error('target is required for single-file dry_run, or pass scope="pipeline" (with optional eventType) to dry-run the full pipeline.'),
          { code: 'invalid_argument' },
        )
      }
      const scope = args.scope === 'actions' ? 'actions' : 'behaviors'
      const file = scope === 'actions'
        ? resolveActionDryRunTarget(homePath, args.target)
        : args.target.trim().replace(/\\/g, '/')
      const event = args.event ?? (scope === 'behaviors' && args.eventType
        ? (args.eventType === 'message'
            ? { type: 'message', text: 'ping' }
            : { type: 'session_settled', role: 'work', sessionId: 'dry-run-session', status: 'completed' })
        : undefined)
      const result = await behaviors.dryRun(botId, {
        scope,
        file,
        event,
        state: args.state,
        initialKv: args.kv,
      })
      return {
        action: 'dry_run',
        ...result,
      }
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
      let view = await behaviors.deploy(botId, args.message, sessionId)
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
      let view = await behaviors.rollback(botId, target.hash, sessionId)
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
      return {
        action: 'set_mode',
        mode: view.repo?.mode ?? args.mode,
      }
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
