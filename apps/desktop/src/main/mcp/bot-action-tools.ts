import { isReservedHostBotKvKey } from '../bots/bot-behavior-ops'
import { releasedActions, resolveActionPath } from '../bots/bot-program-release'
import { canUseBotHomeTools } from './bot-tool-registration'
import type Database from 'better-sqlite3'
import {
  ensureBehaviorRepo,
  executeBotScript,
  listScriptEntries,
  resolveBehaviorRuntimeDir,
  snapshotRevision,
} from '@superone/runtime/bot'
import { deleteBotKv, getBotKv, listBotKv, setBotKv } from '../db/db-bot-home'
import { getBotService } from '../bots/bot-service'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

export interface BotActionToolInput {
  action: 'list' | 'call'
  name?: string
  input?: unknown
}

export interface BotActionToolOutput {
  action: 'list' | 'call'
  actions?: string[]
  name?: string
  result?: unknown
}

export interface BotActionToolRuntime {
  db: () => Database.Database
  resolveBotForSession: (
    sessionId: string,
  ) => { botId: string; homePath: string; role: string; signal?: AbortSignal } | null
}

let runtime: BotActionToolRuntime | null = null

export function setBotActionToolRuntime(next: BotActionToolRuntime | null): void {
  runtime = next
}

export async function executeBotAction(
  args: BotActionToolInput,
  sessionId: string,
  activeRuntime: BotActionToolRuntime | null = runtime,
  signal?: AbortSignal,
): Promise<BotActionToolOutput> {
  if (!activeRuntime) {
    throw Object.assign(new Error('Bot action runtime is not initialized'), { code: 'failed_precondition' })
  }
  const owner = activeRuntime.resolveBotForSession(sessionId)
  if (!owner) {
    throw Object.assign(new Error('bot_action is only available to a bot session'), { code: 'permission_denied' })
  }
  const parent = owner.signal && signal ? AbortSignal.any([owner.signal, signal]) : (owner.signal ?? signal)
  parent?.throwIfAborted()
  await ensureBehaviorRepo(owner.homePath)
  const mode = getBotKv(activeRuntime.db(), owner.botId, 'behaviors.mode') === 'default' ? 'default' : 'custom'
  const dir = await resolveBehaviorRuntimeDir(owner.homePath, mode)
  parent?.throwIfAborted()
  snapshotRevision(dir)
  const actionsDir = releasedActions(dir)
  const listNames = () =>
    listScriptEntries(actionsDir).map((entry) => entry.file.replace(/\.(ts|mts|cts|js|mjs|cjs)$/i, ''))

  if (args.action === 'list') {
    return { action: 'list', actions: listNames() }
  }
  if (!args.name || !args.name.trim()) {
    throw Object.assign(new Error('name is required for action="call"'), { code: 'invalid_argument' })
  }
  const { actionName, absPath } = resolveActionPath(actionsDir, args.name)
  const db = activeRuntime.db()
  const run = (file: string, event: unknown, parent?: AbortSignal): Promise<unknown> =>
    executeBotScript({
      file,
      event,
      cwd: owner.homePath,
      signal: parent,
      context: (_, lifetime) => ({
        bot: { info: async () => ({ botId: owner.botId }) },
        kv: {
          get: async (key: string) => (isReservedHostBotKvKey(key) ? undefined : getBotKv(db, owner.botId, key)),
          set: async (key: string, value: unknown) => {
            lifetime.throwIfAborted()
            if (isReservedHostBotKvKey(key)) {
              throw new Error(`Reserved host control key "${key}" cannot be modified by scripts.`)
            }
            setBotKv(db, owner.botId, key, value)
          },
          delete: async (key: string) => {
            lifetime.throwIfAborted()
            if (isReservedHostBotKvKey(key)) {
              throw new Error(`Reserved host control key "${key}" cannot be deleted by scripts.`)
            }
            deleteBotKv(db, owner.botId, key)
          },
          list: async (prefix?: string) => {
            const entries = listBotKv(db, owner.botId, prefix)
            const filtered: Record<string, unknown> = {}
            for (const [k, v] of Object.entries(entries)) {
              if (!isReservedHostBotKvKey(k)) filtered[k] = v
            }
            return filtered
          },
        },
        actions: {
          list: async () => listNames(),
          call: (name: string, input?: unknown) => run(resolveActionPath(actionsDir, name).absPath, input, lifetime),
        },
      }),
    })
  const result = await run(absPath, args.input, parent)
  return { action: 'call', name: actionName, result }
}

export async function botActionHandler(
  args: Record<string, unknown>,
  deps: BuiltInSuperoneToolDeps,
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  const bots = getBotService()
  if (
    !bots?.sessionBot(deps.sessionId) ||
    !canUseBotHomeTools(deps.sessionId, deps.sessionHost?.getSession?.(deps.sessionId)?.projectPath)
  ) {
    return { isError: true, content: [{ type: 'text', text: 'bot_action is only available inside a bot session.' }] }
  }
  try {
    const out = await executeBotAction(args as unknown as BotActionToolInput, deps.sessionId, runtime, deps.signal)
    return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
    }
  }
}
