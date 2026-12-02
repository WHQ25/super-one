/**
 * A node bot's routines live and run on its node (docs/features/bots.md §On a
 * paired node), whose scheduler knows neither the bot's definition nor a
 * pause. This desktop writes both into each routine there: the run settings
 * of the bot, and `enabled` switched off for as long as the bot is paused.
 *
 * `syncNodeBotRoutines` compares what the node holds with what the bot asks
 * for and writes the differences, so it can run again after any failure:
 * on a pause, a resume, an edit, and each time the node connects.
 *
 * Every change runs in the bot's queue (`queueNodeRoutineChange`) and reads
 * the bot's row once it is its turn: a sync that waited behind a pause must
 * write the pause, not the state it was asked in.
 */

import type { AgentRunConfig, AutomationRunTarget, AutomationSchedule, CreateAutomationRequest } from '@superone/shared/agent-types'
import { botPermissionCeiling, type BotRuntime } from '@superone/shared/bot'
import type { AutomationUpdateRequest, NodeAutomation } from '@superone/shared/environment/automation-rpc'
import { botNodeRoutineHolds, getBotRow, holdBotNodeRoutine, listBotRows, releaseBotNodeRoutine, setBotSandboxSchedule, type BotRow } from '../db/db-bots'
import log from '../logger'
import { botNodeId, prepareNodeLaunch, resolveBotNode, setNodeBotPaused, syncNodeBotSecrets } from './bot-node'

type RunConfigFields = { model?: string; effort?: string; reasoningEffort?: string; permissionMode?: string; permissionPreset?: string; sandboxMode?: string; acpAgentId?: string; apiProviderId?: string | null }

/** The run-config type of each harness a node can start a routine's own session on. */
const RUN_CONFIG_TYPE: Partial<Record<BotRuntime['harnessId'], AgentRunConfig['type']>> = {
  claude: 'claude',
  codex: 'codex',
  opencode: 'opencode',
  'acp-grok': 'acp',
}

function failed(message: string): Error {
  return Object.assign(new Error(message), { code: 'failed_precondition' })
}

/**
 * What a routine's own session runs with on the node: the bot's harness,
 * permission mode and sandbox mode, as its sessions there start with
 * (`ensureBotNodeSession`). The mode is always named: a routine without one
 * runs with every permission on a node. Model and effort stay the routine's
 * own when it already runs on the bot's harness and they are not `inherited`
 * (the bot's settings before an edit), and follow the bot otherwise.
 *
 * Null when the node has no run config for the bot's harness.
 */
export function nodeRoutineRunConfig(runtime: BotRuntime, own?: AgentRunConfig, inherited?: BotRuntime): AgentRunConfig | null {
  const type = RUN_CONFIG_TYPE[runtime.harnessId]
  if (!type) return null
  const kept = own?.type === type ? own as RunConfigFields : {}
  const pick = (mine: string | undefined, before: string | undefined, bots: string | undefined) => (mine && mine !== before ? mine : bots)
  const model = pick(kept.model, inherited?.model, runtime.model)
  const effort = pick(kept.effort ?? kept.reasoningEffort, inherited?.effort, runtime.effort)
  return {
    type,
    ...(type === 'acp' && runtime.acpAgentId ? { acpAgentId: runtime.acpAgentId } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    permissionMode: botPermissionCeiling(runtime),
    ...(type === 'claude' && runtime.sandboxMode ? { sandboxMode: runtime.sandboxMode } : {}),
  } as AgentRunConfig
}

/** Whether the node would run both configs the same way. */
function sameRunConfig(a: AgentRunConfig, b: AgentRunConfig): boolean {
  const key = (config: AgentRunConfig) => {
    const c = config as RunConfigFields
    return JSON.stringify([config.type, c.acpAgentId ?? null, c.model ?? null, c.effort ?? c.reasoningEffort ?? null, c.permissionMode ?? c.permissionPreset ?? null, c.sandboxMode ?? null, c.apiProviderId ?? null])
  }
  return key(a) === key(b)
}

function notRunnable(bot: BotRow): Error {
  return failed(`${bot.name} runs on ${bot.spec!.runtime.harnessId}, which a routine's own session cannot start on another computer yet. Use a Home Thread routine (runTarget "home") instead.`)
}

/** A Home Thread routine runs in the bot's thread, whatever its run config says. */
function runnable(routine: Pick<NodeAutomation, 'runTarget'>, config: AgentRunConfig | null): boolean {
  return config !== null || routine.runTarget === 'home'
}

const queues = new Map<string, Promise<unknown>>()

/**
 * One change at a time per bot: a pause, an edit and a reconnect each read
 * the node's list before writing to it. What a change records on this desktop
 * belongs in the same task as its writes to the node.
 */
export function queueNodeRoutineChange<T>(botId: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(botId) ?? Promise.resolve()).then(task)
  const tail = run.catch(() => {})
  queues.set(botId, tail)
  void tail.then(() => { if (queues.get(botId) === tail) queues.delete(botId) })
  return run
}

type Node = Awaited<ReturnType<typeof resolveBotNode>>

async function routinesOn(node: Node, bot: BotRow): Promise<NodeAutomation[]> {
  const listed = await node.p.callAutomation(node.env.connectionId, 'automation.list', { projectId: node.home.projectId })
  return listed.automations.filter((automation) => automation.botId === bot.id)
}

function write(node: Node, automationId: string, patch: Omit<AutomationUpdateRequest, 'automationId' | 'projectId'>): Promise<{ automation: NodeAutomation }> {
  return node.p.callAutomation(node.env.connectionId, 'automation.update', { automationId, projectId: node.home.projectId, ...patch })
}

/**
 * A stopped sandbox cannot be asked for its routines, so what its node last
 * said is kept with the sandbox: whether a routine of the bot is switched on
 * there, or comes back on at the resume. The app starts such a sandbox at
 * launch (`SandboxManager.startScheduled`). Written only from a list the node
 * answered with, as it is after the writes that followed it.
 *
 * A list read outside the bot's queue (`seen`) may be older than a change
 * that finished meanwhile, so it only ever records a routine, never the lack
 * of one: a sandbox started for nothing is put right when its node connects,
 * one left stopped would run nothing.
 */
function noteSandboxSchedule(bot: BotRow, routines: ReadonlyArray<Pick<NodeAutomation, 'id' | 'enabled'>>, seen = false): void {
  if (bot.spec?.computer.kind !== 'sandbox') return
  const held = new Set(botNodeRoutineHolds(bot.id))
  const scheduled = routines.some((routine) => routine.enabled || held.has(routine.id))
  if (scheduled || !seen) setBotSandboxSchedule(bot.spec.computer.environmentId, scheduled)
}

export interface NodeRoutineSyncOptions {
  /** The pause state to write, when the bot's row does not say it yet. */
  paused?: boolean
  /** The bot's runtime before the edit being saved: a routine still on those settings follows the bot. */
  previous?: BotRuntime
  /** The bot's node, known to be up: a sandbox is not started to reach it. */
  environmentId?: string
}

/**
 * Make the bot's routines on its node match the bot: each runs with the bot's
 * settings, and none is enabled while the bot is paused. A routine this
 * switches off for a pause is remembered and switched back on by the sync
 * after the resume; one the user or the node switched off stays off. Returns
 * how many routines were changed. Throws when the node cannot be reached.
 *
 * Runs inside `queueNodeRoutineChange`, with the row read there.
 */
export async function syncNodeBotRoutines(bot: BotRow, options: NodeRoutineSyncOptions = {}): Promise<number> {
  if (!bot.spec) return 0
  const paused = options.paused ?? !!bot.pausedAt
  const node = await resolveBotNode(bot, options.environmentId)
  const routines = await routinesOn(node, bot)
  const held = new Set(botNodeRoutineHolds(bot.id))
  let changed = 0
  const after: Array<Pick<NodeAutomation, 'id' | 'enabled'>> = []
  for (const routine of routines) {
    const config = nodeRoutineRunConfig(bot.spec.runtime, routine.agentConfig, options.previous)
    const patch: { enabled?: boolean; agentConfig?: AgentRunConfig } = {}
    if (config && !sameRunConfig(config, routine.agentConfig)) patch.agentConfig = config
    const canRun = runnable(routine, config)
    if (!canRun) {
      if (routine.enabled) {
        patch.enabled = false
        log.warn('[bots] routine %s of %s switched off on its node: no run config for %s', routine.id, bot.id, bot.spec.runtime.harnessId)
      }
    } else if (paused) {
      if (routine.enabled) {
        // Remembered before it is switched off, so a failure in between is finished by the next sync.
        holdBotNodeRoutine(bot.id, routine.id)
        patch.enabled = false
      }
    } else if (held.has(routine.id) && !routine.enabled) {
      patch.enabled = true
    }
    if (patch.enabled !== undefined || patch.agentConfig) {
      await write(node, routine.id, patch)
      changed++
    }
    if (held.has(routine.id) && (!paused || !canRun)) releaseBotNodeRoutine(bot.id, routine.id)
    after.push({ id: routine.id, enabled: patch.enabled ?? routine.enabled })
  }
  for (const id of held) {
    if (!routines.some((routine) => routine.id === id)) releaseBotNodeRoutine(bot.id, id)
  }
  noteSandboxSchedule(bot, after)
  return changed
}

/** The bot as it is now that the queue reached this change. */
function current(botId: string): BotRow & { spec: NonNullable<BotRow['spec']> } {
  const bot = getBotRow(botId)
  if (!bot?.spec) throw failed(`Bot not found: ${botId}`)
  return bot as BotRow & { spec: NonNullable<BotRow['spec']> }
}

/**
 * Create the routine on the bot's node, where its scheduler runs it while
 * this desktop sleeps (`packages/runtime/src/automations/service.ts`). It
 * carries the bot's run prompt as of now and the bot's run settings, and
 * waits for the resume when the bot is paused.
 */
export function createNodeBotRoutine(botId: string, data: CreateAutomationRequest & { runTarget: AutomationRunTarget }, opts: { superoneHome: string; enabled: boolean }): Promise<NodeAutomation> {
  return queueNodeRoutineChange(botId, async () => {
    const bot = current(botId)
    const { botId: _botId, runTarget, ...rest } = data
    const config = nodeRoutineRunConfig(bot.spec.runtime, data.agentConfig)
    if (!runnable({ runTarget }, config)) throw notRunnable(bot)
    const launch = await prepareNodeLaunch(bot, 'run', opts.superoneHome)
    const { connectionId } = launch.env
    const created = await launch.p.callAutomation(connectionId, 'automation.create', {
      ...rest,
      agentConfig: config ?? data.agentConfig,
      projectId: launch.home.projectId,
      bot: { botId: bot.id, runTarget, promptAppend: launch.systemPromptAppend },
    })
    // One that is on, or held for the resume, is reason enough: the other routines are not listed for it.
    const noted = <T>(automation: T): T => {
      if (opts.enabled && bot.spec.computer.kind === 'sandbox') setBotSandboxSchedule(bot.spec.computer.environmentId, true)
      return automation
    }
    if (opts.enabled && !bot.pausedAt) return noted(created.automation)
    try {
      if (opts.enabled) holdBotNodeRoutine(bot.id, created.automation.id)
      const disabled = await launch.p.callAutomation(connectionId, 'automation.update', { automationId: created.automation.id, enabled: false })
      return noted({ ...disabled.automation, enabled: opts.enabled })
    } catch (err) {
      releaseBotNodeRoutine(bot.id, created.automation.id)
      // Left enabled it would run when it should not: better no routine than that one.
      await launch.p.callAutomation(connectionId, 'automation.delete', { automationId: created.automation.id, projectId: launch.home.projectId }).catch((cleanup: unknown) => {
        log.warn('[bots] routine %s of %s could not be removed after a failed create: %s', created.automation.id, bot.id, String(cleanup))
      })
      throw err
    }
  })
}

/** The bot's routines on its node, each with the on/off choice it returns to when the bot is resumed. */
export async function listNodeBotRoutines(bot: BotRow): Promise<NodeAutomation[]> {
  const routines = await routinesOn(await resolveBotNode(bot), bot)
  noteSandboxSchedule(bot, routines, true)
  const held = new Set(botNodeRoutineHolds(bot.id))
  return routines.map((routine) => (held.has(routine.id) ? { ...routine, enabled: true } : routine))
}

/**
 * Whether a routine of the bot is switched on on the node at `environmentId`.
 * Asks that node as it is: a sandbox is not started for the question.
 */
export async function nodeBotHasEnabledRoutine(bot: BotRow, environmentId: string): Promise<boolean> {
  const routines = await routinesOn(await resolveBotNode(bot, environmentId), bot)
  noteSandboxSchedule(bot, routines, true)
  return routines.some((routine) => routine.enabled)
}

/** What a change to one routine may set. Whatever is left out stays as it is. */
export interface NodeRoutineChange {
  name?: string
  prompt?: string
  schedule?: AutomationSchedule
  enabled?: boolean
  /** Asked for; what is written is the bot's own settings with this routine's model and effort (`nodeRoutineRunConfig`). */
  agentConfig?: AgentRunConfig
  runTarget?: AutomationRunTarget
}

/**
 * Change one of the bot's routines on its node. The routine is read again
 * once it is this change's turn, so one that is gone by then, or no longer
 * the bot's, is refused. Its run settings stay the bot's own whatever the
 * change asks for. While the bot is paused nothing is switched on: the on/off
 * choice is kept for the resume. Returns the routine as the user sees it.
 * Throws when the node cannot be reached.
 */
export function updateNodeBotRoutine(botId: string, automationId: string, change: NodeRoutineChange): Promise<NodeAutomation> {
  return queueNodeRoutineChange(botId, async () => {
    const bot = current(botId)
    const node = await resolveBotNode(bot)
    const routines = await routinesOn(node, bot)
    const routine = routines.find((item) => item.id === automationId)
    if (!routine) throw failed(`Not a routine of ${bot.name}: ${automationId}`)
    const wasHeld = botNodeRoutineHolds(bot.id).includes(automationId)
    // A held routine counts as on: that is the choice it returns to at the resume.
    const enabled = change.enabled ?? (routine.enabled || wasHeld)
    const runTarget = change.runTarget ?? routine.runTarget ?? 'isolated'
    const config = nodeRoutineRunConfig(bot.spec.runtime, change.agentConfig ?? routine.agentConfig)
    if (enabled && (change.enabled === true || change.runTarget !== undefined) && !runnable({ runTarget }, config)) throw notRunnable(bot)
    const onNode = enabled && !bot.pausedAt
    const patch: Omit<AutomationUpdateRequest, 'automationId' | 'projectId'> = {
      ...(change.name !== undefined ? { name: change.name } : {}),
      ...(change.prompt !== undefined ? { prompt: change.prompt } : {}),
      ...(change.schedule !== undefined ? { schedule: change.schedule } : {}),
      ...(config && !sameRunConfig(config, routine.agentConfig) ? { agentConfig: config } : {}),
      ...(runTarget !== (routine.runTarget ?? 'isolated') ? { bot: { runTarget } } : {}),
      // Always said with a schedule: a node switches a rescheduled routine on unless it is told otherwise.
      ...(onNode !== routine.enabled || change.schedule !== undefined ? { enabled: onNode } : {}),
    }
    // Recorded before the write, so a routine switched off for a pause is never left without its hold; put back when the write fails.
    const hold = (on: boolean) => (on ? holdBotNodeRoutine(bot.id, automationId) : releaseBotNodeRoutine(bot.id, automationId))
    hold(enabled && !!bot.pausedAt)
    let written = routine
    if (Object.keys(patch).length > 0) {
      try {
        written = (await write(node, automationId, patch)).automation
      } catch (err) {
        hold(wasHeld)
        throw err
      }
    }
    noteSandboxSchedule(bot, routines.map((item) => (item.id === automationId ? { ...item, enabled } : item)))
    return { ...written, enabled }
  })
}

/** The user's on/off choice for one routine: written to the node, or kept for the resume while the bot is paused. */
export function setNodeBotRoutineEnabled(botId: string, automationId: string, enabled: boolean): Promise<void> {
  return updateNodeBotRoutine(botId, automationId, { enabled }).then(() => {})
}

/**
 * Remove some of the bot's routines on its node. Each id is looked up among
 * the bot's routines there once it is this change's turn: one that is not
 * among them is reported as missing and nothing of anyone else's is touched.
 * Throws when the node cannot be reached.
 */
export function removeNodeBotRoutines(botId: string, ids: readonly string[]): Promise<{ deleted: NodeAutomation[]; missing: string[]; failed: Array<{ id: string; name: string; error: string }> }> {
  return queueNodeRoutineChange(botId, async () => {
    const bot = current(botId)
    const node = await resolveBotNode(bot)
    const routines = await routinesOn(node, bot)
    const deleted: NodeAutomation[] = []
    const missing: string[] = []
    const failures: Array<{ id: string; name: string; error: string }> = []
    for (const id of ids) {
      const routine = routines.find((item) => item.id === id)
      if (!routine) {
        missing.push(id)
        continue
      }
      try {
        await node.p.callAutomation(node.env.connectionId, 'automation.delete', { automationId: id, projectId: node.home.projectId })
        releaseBotNodeRoutine(bot.id, id)
        deleted.push(routine)
      } catch (err) {
        failures.push({ id, name: routine.name, error: err instanceof Error ? err.message : String(err) })
      }
    }
    if (deleted.length > 0) noteSandboxSchedule(bot, routines.filter((item) => !deleted.includes(item)))
    return { deleted, missing, failed: failures }
  })
}

/**
 * The bot leaves its node (deleted, or moved to another computer): remove its
 * routines there so they stop firing. Runs inside `queueNodeRoutineChange`.
 */
export async function deleteNodeBotRoutines(bot: BotRow): Promise<number> {
  const node = await resolveBotNode(bot)
  const routines = await routinesOn(node, bot)
  for (const routine of routines) await node.p.callAutomation(node.env.connectionId, 'automation.delete', { automationId: routine.id, projectId: node.home.projectId })
  releaseBotNodeRoutine(bot.id)
  noteSandboxSchedule(bot, [])
  return routines.length
}

/**
 * A node connected (a sandbox that was started connects too): bring the
 * routines of its bots in line, and tell it which of them are paused. This is
 * what applies an edit saved while the node was away, and what moves routines
 * created before the bot's settings were written into them.
 */
export async function syncNodeBotsOn(environmentId: string): Promise<void> {
  for (const { id } of listBotRows().filter((row) => botNodeId(row) === environmentId)) {
    try {
      const changed = await queueNodeRoutineChange(id, async () => {
        // A pause or an edit may have been saved while this waited, or the bot moved away.
        const bot = getBotRow(id)
        if (!bot || botNodeId(bot) !== environmentId) return 0
        await syncNodeBotSecrets(bot, environmentId).catch((err: unknown) => log.warn('[bots] secrets of %s on its node were not synced: %s', id, String(err)))
        const synced = await syncNodeBotRoutines(bot, { environmentId })
        // A node that was reset, or that the bot was moved to while paused, hears the pause again; a repeat stops nothing.
        await setNodeBotPaused(bot, !!bot.pausedAt, environmentId)
        return synced
      })
      if (changed) log.info('[bots] %s: %d routine(s) on its node brought in line', id, changed)
    } catch (err) {
      log.warn('[bots] routines of %s on its node were not synced: %s', id, String(err))
    }
  }
}

/** Calls `syncNodeBotsOn` once each time a connection comes up, not on every health tick of a live one. */
export function nodeConnectionSync(sync: (environmentId: string) => Promise<void> = syncNodeBotsOn): (snapshot: { connectionId: string; environmentId: string; state: string }) => void {
  const up = new Set<string>()
  return (snapshot) => {
    if (snapshot.state !== 'connected') {
      up.delete(snapshot.connectionId)
      return
    }
    if (up.has(snapshot.connectionId)) return
    up.add(snapshot.connectionId)
    void sync(snapshot.environmentId).catch((err: unknown) => log.warn('[bots] routine sync on %s failed: %s', snapshot.environmentId, String(err)))
  }
}
