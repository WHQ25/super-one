import { createHash, randomUUID } from 'node:crypto'
import { botHomeIdFor } from '@superone/shared/bot-home'
import type {
  BotDispatchHandle, BotDispatchInput, BotDispatchResult, BotDispatchTask, BotRouterEvent,
} from '@superone/shared/bot-program'
import { TaskBudgetController } from '@superone/runtime/bot'
import { mapInvocationRow, mapTaskRow } from '../db/db-bot-home'
import { resolveEffectiveRuntime, type BotHomeRouterDeps, type BotRouterBotMeta } from './bot-router-runtime'
import { redactText } from './bot-learning-context'

interface Branch {
  handle: BotDispatchHandle
  task: BotDispatchTask
  event: BotRouterEvent
}

export interface BranchOptions {
  budget: TaskBudgetController
  signal: AbortSignal
  privateResult: boolean
}

interface Parent {
  event: BotRouterEvent
  budget: TaskBudgetController
  track: (done: Promise<BotDispatchHandle[]>) => void
}

type Execute = (bot: BotRouterBotMeta, branch: Branch, options: BranchOptions) => Promise<{ text?: string }>

function validate(payload: BotDispatchInput, parent?: Parent) {
  if (!Array.isArray(payload?.tasks) || !payload.tasks.length || payload.tasks.length > 50) {
    throw new Error('Dispatch requires 1–50 tasks')
  }
  if (payload.event && (!parent || payload.event.requestId !== parent.event.requestId)) {
    throw new Error('Only the current message can be forwarded')
  }
  if (payload.mode !== undefined && !['serial', 'parallel'].includes(payload.mode)) throw new Error('Invalid dispatch mode')
  if (payload.key !== undefined && (typeof payload.key !== 'string' || !payload.key.trim())) throw new Error('Invalid dispatch key')
  const seen = new Set<string>()
  for (const task of payload.tasks) {
    const target = task?.target
    if (!target || !['existing', 'new', 'fork'].includes(target.kind)) throw new Error('Invalid dispatch target')
    if (target.kind !== 'new') {
      const id = target.kind === 'existing' ? target.sessionId : target.sourceSessionId
      if (typeof id !== 'string' || !id.trim() || seen.has(id)) throw new Error('Missing or duplicate session target')
      seen.add(id)
    }
    if (task.instruction !== undefined && typeof task.instruction !== 'string') throw new Error('Invalid instruction')
    if (!payload.event && !task.instruction?.trim()) throw new Error('Standalone tasks require an instruction')
    if (task.replyTo !== undefined && !['behavior', 'home'].includes(task.replyTo)) throw new Error('Invalid reply destination')
    if (task.tag !== undefined && typeof task.tag !== 'string') throw new Error('Invalid task tag')
    if (task.runtime !== undefined && typeof task.runtime !== 'string') throw new Error('Invalid runtime')
    if (task.contextIds !== undefined && (!Array.isArray(task.contextIds) || task.contextIds.some(id => typeof id !== 'string'))) {
      throw new Error('Invalid context IDs')
    }
  }
}

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

// Branches have a private request identity so ownership, tool effects and
// approvals keep their single-owner semantics without duplicating user entries.
export class BotDispatch {
  private readonly lifetime = new AbortController()
  private readonly controllers = new Map<string, AbortController>()

  constructor(private readonly deps: BotHomeRouterDeps, private readonly execute: Execute) {}

  cancel(taskId: string) {
    this.controllers.get(taskId)?.abort(new Error('Task cancelled'))
  }

  dispose() {
    this.lifetime.abort(new Error('Host stopped'))
  }

  access(botId: string) {
    const { home, db } = this.deps
    const inspect = (taskId: string) => {
      const task = home.getTask(taskId)
      if (!task || task.botId !== botId) return null
      const row = db().prepare('SELECT * FROM bot_home_invocations WHERE bot_id = ? AND task_id = ? ORDER BY created_at LIMIT 1')
        .get(botId, taskId) as Record<string, unknown> | undefined
      const inv = row && mapInvocationRow(row)
      return { ...task, invocationId: inv?.invocationId, result: inv?.result, error: inv?.error }
    }
    return {
      inspect,
      list: (options?: { limit?: number; parentInvocationId?: string; batchId?: string }) => {
        const limit = Math.min(100, Math.max(1, Math.trunc(options?.limit ?? 50) || 50))
        const rows = db().prepare(`
          SELECT * FROM bot_home_tasks WHERE bot_id = ?
          AND (? IS NULL OR json_extract(state_json, '$.dispatch.parentInvocationId') = ?)
          AND (? IS NULL OR json_extract(state_json, '$.dispatch.batchId') = ?)
          ORDER BY updated_at DESC, rowid DESC LIMIT ?
        `).all(botId, options?.parentInvocationId ?? null, options?.parentInvocationId ?? null,
          options?.batchId ?? null, options?.batchId ?? null, limit) as Record<string, unknown>[]
        return rows.map(mapTaskRow)
      },
      cancel: async (taskId: string) => {
        if (!taskId || typeof taskId !== 'string' || !inspect(taskId)?.dispatch) throw new Error('Unknown dispatch task')
        return home.cancelWork({ botId, taskId }, { kind: 'host', principalId: 'bot:' + botId })
      },
    }
  }

  private admit(bot: BotRouterBotMeta, payload: BotDispatchInput, key: string, parent?: Parent) {
    const { home } = this.deps
    const db = this.deps.db()
    const { botId } = bot
    const homeId = botHomeIdFor(botId)
    const forwarded = payload.event ? parent?.event : undefined
    const parentInvocationId = parent?.event.invocationId
    const batchId = 'batch_' + digest([botId, payload.key ?? key])
    const inputHash = digest([forwarded?.requestId, payload.tasks, payload.mode])
    const principal = { principalId: 'behavior:' + botId, kind: 'host' as const }
    const now = new Date().toISOString()
    const branches: Branch[] = []
    const tasks: BotDispatchHandle[] = []
    home.ensureHomeRow({ botId, projectPath: bot.homePath, environmentId: bot.environmentId })
    db.transaction(() => {
      const old = db.prepare(`
        SELECT * FROM bot_home_requests WHERE home_id = ? AND principal_id = ? AND client_message_id = ?
      `)
      for (const [index, task] of payload.tasks.entries()) {
        const clientMessageId = batchId + ':' + index
        const row = old.get(homeId, principal.principalId, clientMessageId) as Record<string, string> | undefined
        if (row) {
          if (row.input_hash !== inputHash) throw new Error('Dispatch key already used with different tasks')
          tasks.push({
            requestId: row.request_id, invocationId: row.invocation_id, taskId: row.task_id, tag: task.tag,
            ...(row.assigned_session_id ? { sessionRef: { sessionId: row.assigned_session_id, environmentId: bot.environmentId } } : {}),
          })
          continue
        }
        const requestId = 'req_' + randomUUID()
        const taskId = 'task_' + randomUUID()
        const text = [forwarded?.text, task.instruction].filter(Boolean).join('\n\n')
        const dispatch = { batchId, parentInvocationId, tag: task.tag, replyTo: task.replyTo ?? 'home' }
        const state = { dispatch, messageEntryIds: forwarded ? [forwarded.entryId] : [] }
        db.prepare(`
          INSERT INTO bot_home_tasks (task_id, home_id, bot_id, origin_request_id, goal, status, state_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?)
        `).run(taskId, homeId, botId, requestId, task.instruction || text, JSON.stringify(state), now, now)
        const { invocationId } = home.createChildInvocation({ botId, homeId, taskId, parentInvocationId, kind: 'session' })
        db.prepare(`
          INSERT INTO bot_home_requests (request_id, home_id, bot_id, principal_id, client_message_id, input_hash, text,
            invocation_id, task_id, state, source, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'dispatched', 'routine', ?, ?)
        `).run(requestId, homeId, botId, principal.principalId, clientMessageId, inputHash, text, invocationId, taskId, now, now)
        // Never replay a possibly started model turn after a crash.
        db.prepare("UPDATE bot_home_invocations SET boot_id = ?, dispatch_phase = 'effect_uncertain' WHERE invocation_id = ?")
          .run(home.bootId, invocationId)
        const handle: BotDispatchHandle = { requestId, invocationId, taskId, tag: task.tag }
        const event: BotRouterEvent = {
          botId, homeId, principal, requestId, taskId, invocationId, clientMessageId, text,
          receivedAt: now, source: 'routine', entryId: forwarded?.entryId ?? '',
          attachments: forwarded?.attachments, replyToEntryId: forwarded?.replyToEntryId, quoteText: forwarded?.quoteText,
        }
        tasks.push(handle)
        branches.push({ handle, task, event })
      }
      if (parentInvocationId) home.markInvocationEffectUncertain(parentInvocationId)
    })()
    return { result: { batchId, tasks, deduplicated: !branches.length }, branches }
  }

  async dispatch(botId: string, payload: BotDispatchInput, key: string, signal?: AbortSignal, parent?: Parent): Promise<BotDispatchResult> {
    this.lifetime.signal.throwIfAborted()
    validate(payload, parent)
    signal?.throwIfAborted()
    const bot = this.deps.resolveBot(botId)
    if (!bot || bot.environmentId !== 'local' || (!parent && bot.paused)) throw new Error('Bot dispatch unavailable')
    parent?.budget.assertActive()
    const { result, branches } = this.admit(bot, payload, key, parent)
    if (!branches.length) {
      for (const handle of result.tasks) handle.status = this.deps.home.getInvocationStatus(handle.invocationId)
      return result
    }
    const budget = parent?.budget ?? new TaskBudgetController(bot.spec.budget)
    const ready = branches.map(() => Promise.withResolvers<void>())
    const processBranch = async (branch: Branch, index: number) => {
      const { task, handle, event } = branch
      const { home } = this.deps
      const ctrl = new AbortController()
      this.controllers.set(event.taskId, ctrl)
      const branchSignal = AbortSignal.any([ctrl.signal, budget.signal, this.lifetime.signal])
      const assertActive = () => {
        branchSignal.throwIfAborted()
        if (home.getInvocationStatus(event.invocationId) !== 'running') throw new Error('Task cancelled')
      }
      try {
        assertActive()
        const runtime = resolveEffectiveRuntime(bot, task.runtime)
        if (!runtime.permittedDestinations.includes(bot.environmentId) || !this.deps.resolveSessionTarget) {
          throw new Error('Runtime cannot dispatch to this destination')
        }
        const { sessionRef, forkFallbackUsed } = await this.deps.resolveSessionTarget({ bot, runtime, target: task.target, reason: 'dispatch' })
        assertActive()
        home.assignRequestSession(event.requestId, sessionRef)
        handle.sessionRef = sessionRef
        if (forkFallbackUsed) handle.forkFallbackUsed = true
        ready[index].resolve()
        const out = await this.execute(bot, branch, { budget, signal: branchSignal, privateResult: task.replyTo === 'behavior' })
        assertActive()
        const posts = this.deps.db().prepare(`
          SELECT entry_id AS entryId, text FROM bot_home_entries
          WHERE home_id = ? AND request_id = ? AND author_kind != 'user' ORDER BY position
        `).all(event.homeId, event.requestId) as { entryId: string; text: string }[]
        home.completeInvocation(event.invocationId, 'completed', {
          sessionRef, result: { text: posts.map(p => p.text).join('\n') || out.text || '', entryIds: posts.map(p => p.entryId) },
        })
      } catch (error) {
        home.completeInvocation(event.invocationId, 'failed', { error: redactText(error instanceof Error ? error.message : String(error)) })
      } finally {
        ready[index].resolve()
        this.controllers.delete(event.taskId)
      }
    }
    let next = 0
    const worker = async () => {
      while (next < branches.length) {
        const i = next++
        await processBranch(branches[i], i)
      }
    }
    const count = payload.mode === 'serial' ? 1 : Math.min(branches.length, Math.max(1, bot.spec.budget?.maxConcurrency ?? branches.length))
    const done = Promise.all(Array.from({ length: count }, worker)).then(() => result.tasks)
    if (parent) parent.track(done)
    else void done.catch(err => console.warn('[bots] Task settlement failed', err)).finally(() => budget.dispose())
    // Queued branches get a task handle immediately. Resolution happens when
    // their worker is available and can be observed through tasks.inspect.
    await Promise.all(ready.slice(0, count).map(r => r.promise))
    return {
      ...result,
      tasks: result.tasks.map(handle => ({ ...handle, status: this.deps.home.getInvocationStatus(handle.invocationId) })),
    }
  }
}
