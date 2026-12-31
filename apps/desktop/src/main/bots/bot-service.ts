/**
 * Bots on this desktop (docs/features/bots.md): the main bot, a bot's
 * definition and home folder, its Home Thread and the state its sidebar row
 * shows. Every spec write reaching here was confirmed by the user (the bot
 * tools' card or the Bots page).
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  BOT_SPEC_VERSION,
  botBrowserProfileId,
  botPermissionMode,
  botSlug,
  uniqueSlug,
  type BotRuntime,
  type BotSessionListEntry,
  type BotSpec,
  type BotState,
  type BotSummary,
  type DeletedBotSummary,
} from '@superone/shared/bot'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { ensureBotBehaviorsWorkspace } from '@superone/runtime/bot'
import { botHomePath, createBotHome, removeBotHome, writeBotJson } from '@superone/runtime/fs/bot-home'
import { getDb } from '../db/database'
import { listBotSessionRoles } from '../db/db-bot-home'
import type { BotImportExclusions } from '@superone/shared/bot-management'
import { newSandboxName } from '@superone/shared/bot-sandbox'
import { clearAwayOnlyAccess, clearHostOnlyAccess } from './bot-access'
import { installBotImport } from './bot-import'
import {
  archiveBotRow,
  botWorkSessionIds,
  deleteBotRoutineRows,
  deletedBotSessionIds,
  getBotRow,
  getBotSessionControl,
  getDeletedBotRow,
  getMainBotRow,
  botHomeSummaries,
  type BotHomeSummary,
  homeThreadUnread,
  insertBotRow,
  listBotRows,
  listDeletedBotRows,
  listBotHomeSessions,
  listBotWorkSessions,
  type BotListedSession,
  newestBotNodeSession,
  newestBotSessionId,
  purgeDeletedBotRow,
  releaseBotNodeRoutine,
  resetBotNodeUnread,
  restoreBotRow,
  setBotPaused,
  setBotReviewEnabled,
  setBotSlug,
  updateBotRow,
  type BotRow,
} from '../db/db-bots'
import { botNodeId, ensureBotNodeSession, isBotNodePaired, setNodeBotPaused } from './bot-node'
import { deleteNodeBotRoutines, queueNodeRoutineChange, syncNodeBotRoutines } from './bot-node-routines'
import { getSandboxManager } from '../environment/managed-sandbox/sandbox-manager'
import { getRoomFloor } from './bot-rooms'
import { notifyBotList, notifySessionList, notifySessionsDeleted } from '../session/session-list-watch'
import log from '../logger'

import {
  BotSessionService,
  type BotServiceDeps,
  type BotLeftComputer,
  type BotHomeThread,
  type BotHomeForwardResult,
} from './bot-session-service'
export type { BotServiceDeps, BotLeftComputer, BotHomeThread, BotHomeForwardResult, BotLifecycleListener } from './bot-session-service'

export const BOTS_DISABLED_MESSAGE = 'Bots are experimental. Enable them in Settings → General → Experimental to use them.'

export const MAIN_BOT_SOUL = `# SuperBot

You are the user's main bot in SuperOne. You help directly, and you are the
one who creates, changes and removes the user's other bots (bot_list,
bot_apply, bot_delete). Each of those raises a confirm card; when the user
declines, do not retry on your own.

When the user asks for a new bot, draft a focused one: a clear name, one
sentence on what it is for, the harness that suits the job, the repositories
it needs and nothing more, and a short soul that states its role and how it
reports back.

Keep replies short. Say when you change this file.
`

const SECRET_KEY_RE = /(secret|token|password|apikey|api_key|credential|cookie|auth)/i

function sanitizeForDiff(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeForDiff)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) {
      if (SECRET_KEY_RE.test(k)) continue
      out[k] = sanitizeForDiff(v)
    }
    return out
  }
  return value
}

export function computeBotConfigRevision(spec: BotSpec): string {
  return `rev_${createHash('sha256').update(JSON.stringify(sanitizeForDiff(spec))).digest('hex').slice(0, 12)}`
}

export function diffBotSpecFields(before: BotSpec, after: BotSpec): string[] {
  const changed = new Set<string>()
  const walk = (a: unknown, b: unknown, prefix: string) => {
    if (Object.is(a, b)) return
    if (
      a && b
      && typeof a === 'object' && typeof b === 'object'
      && !Array.isArray(a) && !Array.isArray(b)
    ) {
      const keys = new Set([...Object.keys(a as Record<string, unknown>), ...Object.keys(b as Record<string, unknown>)])
      for (const key of keys) {
        if (SECRET_KEY_RE.test(key)) continue
        const path = prefix ? `${prefix}.${key}` : key
        walk((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], path)
      }
      return
    }
    if (JSON.stringify(sanitizeForDiff(a)) !== JSON.stringify(sanitizeForDiff(b))) {
      if (prefix) changed.add(prefix)
    }
  }
  walk(before, after, '')
  return [...changed].sort()
}

export class BotService extends BotSessionService {
  isEnabled(): boolean {
    return this.deps.isEnabled()
  }

  assertEnabled(): void {
    if (!this.isEnabled()) throw Object.assign(new Error(BOTS_DISABLED_MESSAGE), { code: 'failed_precondition' })
  }

  /** Seeded the first time the feature is on; never deleted afterwards. */
  ensureMainBot(): BotRow | null {
    if (!this.isEnabled()) return null
    this.repairDuplicateSlugs()
    const existing = getMainBotRow()
    if (existing) {
      let current = existing
      if (current.spec?.projects?.length) {
        const { projects: _projects, ...withoutProjects } = current.spec
        current = this.update(current.id, withoutProjects).row
      }
      // Seeded before any harness was enabled and never opened: nothing of the user's to keep, so it
      // follows the default. Any other main bot stays as it is, disabled with its harness (`harnessDisabled`).
      const seededUnused = current.spec && Object.keys(current.spec.runtime).length === 1 && !newestBotSessionId(current.id, 'home')
      if (seededUnused && this.harnessDisabled(current)) {
        const harnessId = this.deps.defaultHarness()
        if (harnessId !== current.spec!.runtime.harnessId && !this.deps.isHarnessDisabled?.(harnessId)) {
          const { row } = this.update(current.id, { ...current.spec!, runtime: { harnessId } })
          try { this.deps.onCreated?.(row) } catch (err) { log.warn('[bots] onCreated hook failed: %s', String(err)) }
          return row
        }
      }
      return current
    }
    const spec: BotSpec = {
      version: BOT_SPEC_VERSION,
      name: 'SuperBot',
      description: 'Your main bot. Ask it to create and manage your other bots.',
      avatar: { preset: 'visor', color: '#6366f1' },
      runtime: { harnessId: this.deps.defaultHarness() },
      computer: { kind: 'host' },
    }
    const row = this.create({ spec, soul: MAIN_BOT_SOUL, isMain: true })
    log.info('[bots] seeded main bot id=%s harness=%s', row.id, spec.runtime.harnessId)
    return row
  }

  /**
   * Bots made before slugs were kept unique may share one (every name without
   * ASCII words was `bot`). The main bot, then the oldest, keeps its slug.
   */
  private repairDuplicateSlugs(): void {
    const taken = new Set<string>()
    for (const row of listBotRows()) {
      const slug = uniqueSlug(row.slug.toLowerCase(), (candidate) => taken.has(candidate))
      taken.add(slug)
      if (slug === row.slug.toLowerCase()) continue
      setBotSlug(row.id, slug)
      log.info('[bots] slug of %s changed from %s to %s: another bot had it', row.id, row.slug, slug)
    }
  }

  list(): BotSummary[] {
    const rows = listBotRows()
    const unread = homeThreadUnread()
    const summaries = botHomeSummaries()
    return rows.flatMap((row) => {
      const summary = this.summarize(row, unread.get(row.id), summaries.get(row.id))
      return summary ? [summary] : []
    })
  }

  get(id: string): BotSummary | null {
    const row = getBotRow(id)
    if (!row) return null
    const localHome = homeThreadUnread().get(id)
    return this.summarize(row, localHome, botHomeSummaries(id).get(id))
  }

  private summarize(
    row: BotRow,
    localHome: { sessionId: string; unread: number } | undefined,
    published: BotHomeSummary | undefined,
  ): BotSummary | null {
    if (!row.spec) {
      log.warn('[bots] bot %s has an unreadable definition; hidden', row.id)
      return null
    }
    const nodeId = botNodeId(row)
    const nodeHome = nodeId ? newestBotNodeSession(row.id, 'home', nodeId, row.spec.runtime.harnessId) : null
    const home = nodeId ? (nodeHome ? { sessionId: nodeHome.sessionId, unread: nodeHome.unread } : undefined) : localHome
    const lastReplyPreview = published?.preview
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.spec.description,
      ...(row.spec.avatar ? { avatar: row.spec.avatar } : {}),
      isMain: row.isMain,
      harnessId: row.spec.runtime.harnessId,
      ...(row.spec.runtime.acpAgentId ? { acpAgentId: row.spec.runtime.acpAgentId } : {}),
      homePath: row.homePath ?? this.homePath(row.id),
      homeId: botHomeIdFor(row.id),
      ...(home ? { homeSessionId: home.sessionId } : {}),
      state: this.state(row, home?.sessionId),
      unread: published?.unread ?? home?.unread ?? 0,
      ...(lastReplyPreview ? { lastReplyPreview } : {}),
      reviewEnabled: row.reviewEnabled,
      ...this.homeSessions(row.id),
      ...this.workSessions(row.id),
      ...this.sandbox(row),
      ...(row.pausedAt ? { pausedAt: row.pausedAt } : {}),
      ...(this.harnessDisabled(row) ? { harnessDisabled: true as const } : {}),
      spec: row.spec,
    }
  }

  private sandbox(row: BotRow): { sandbox?: BotSummary['sandbox'] } {
    if (row.spec?.computer.kind !== 'sandbox') return {}
    return { sandbox: getSandboxManager()?.view(row) ?? { state: 'stopped' } }
  }

  private sessionEntries(sessions: BotListedSession[]): BotSessionListEntry[] {
    return sessions
      .filter((session) => !session.settled)
      .map(({ sessionId, title, projectPath, parentSessionId }) => ({
        sessionId,
        title,
        ...(projectPath ? { projectPath } : {}),
        ...(parentSessionId ? { parentSessionId } : {}),
      }))
  }

  private homeSessions(botId: string): { homeSessions?: BotSummary['homeSessions'] } {
    const sessions = this.sessionEntries(listBotHomeSessions(botId))
    return sessions.length ? { homeSessions: sessions } : {}
  }

  private workSessions(botId: string): { workSessions?: BotSummary['workSessions'] } {
    const sessions = this.sessionEntries(listBotWorkSessions(botId))
    return sessions.length ? { workSessions: sessions } : {}
  }

  private state(row: BotRow, homeSessionId: string | undefined): BotState {
    if (row.pausedAt) return 'paused'
    const candidateIds = new Set<string>()
    if (homeSessionId) candidateIds.add(homeSessionId)
    try {
      for (const role of listBotSessionRoles(getDb(), row.id, 'home')) {
        if (!role.settledAt) candidateIds.add(role.sessionId)
      }
    } catch { /* Fall back to the active Home thread while storage is unavailable. */ }
    let working = false
    for (const sid of candidateIds) {
      const live = this.deps.getSession(sid)
      if (!live) continue
      if (live.getPendingInteractions().length > 0) return 'waiting'
      if (live.isStreaming()) working = true
    }
    return working ? 'working' : 'idle'
  }

  /**
   * The bot's harness is switched off on this machine. A bot on a node or in
   * a sandbox runs on that computer's harness, which the node answers for.
   */
  harnessDisabled(row: BotRow): boolean {
    return row.spec?.computer.kind === 'host' && this.deps.isHarnessDisabled?.(row.spec.runtime.harnessId) === true
  }

  /** May start a turn of its own: not paused and its harness switched on. */
  canRun(row: BotRow): boolean {
    return !row.pausedAt && !this.harnessDisabled(row)
  }

  homePath(botId: string): string {
    if (!getBotRow(botId)) throw new Error(`Bot not found: ${botId}`)
    return botHomePath(this.deps.superoneHome(), botId)
  }

  superoneHome(): string {
    return this.deps.superoneHome()
  }

  create(input: { spec: BotSpec; soul?: string; isMain?: boolean; skipGreeting?: boolean; announce?: boolean }): BotRow {
    const id = randomUUID()
    const homePath = createBotHome(this.deps.superoneHome(), id, { definition: input.spec, soul: input.soul })
    // Git initialization waits for first access so archive imports finish copying drafts first.
    if (input.spec.computer.kind === 'host') ensureBotBehaviorsWorkspace(homePath)
    // A slug names the bot's branches and its `@` mention: no two bots share one.
    const taken = new Set(listBotRows().map((row) => row.slug.toLowerCase()))
    const slug = uniqueSlug(botSlug(input.spec.name), (candidate) => taken.has(candidate))
    const row = insertBotRow({ id, slug, name: input.spec.name, isMain: input.isMain === true, spec: input.spec, homePath })
    if (input.announce === false) return row
    notifyBotList()
    try { this.lifecycleListener?.onBotCreated?.({ bot: row, configRevision: computeBotConfigRevision(input.spec) }) } catch (err) { log.warn('[bots] onBotCreated listener failed: %s', String(err)) }
    if (!input.skipGreeting) {
      try { this.deps.onCreated?.(row) } catch (err) { log.warn('[bots] onCreated hook failed: %s', String(err)) }
    }
    return row
  }

  /**
   * Create a bot. A sandbox bot's image is built first, and the bot is shown
   * only after its sandbox is running. A sandbox that does not come up is
   * removed with the bot, so nothing is left that cannot be opened.
   * The container mounts the bot's home, so the row exists for that moment
   * and is not announced until the sandbox is up.
   */
  async createReady(input: { spec: BotSpec; soul?: string; isMain?: boolean; skipGreeting?: boolean }): Promise<BotRow> {
    if (input.spec.computer.kind !== 'sandbox') return this.create(input)
    const sandboxes = getSandboxManager()
    if (!sandboxes) throw Object.assign(new Error('Sandboxes are not ready yet.'), { code: 'failed_precondition' })
    await sandboxes.ensureImage(input.spec.computer)
    const row = this.create({ ...input, announce: false })
    try {
      await sandboxes.ensureRunning(row)
    } catch (err) {
      await this.delete(row.id, { deleteData: true }).catch((cleanup: unknown) => {
        log.warn('[bots] removing %s after its sandbox failed to start: %s', row.id, errorText(cleanup))
      })
      throw err
    }
    notifyBotList()
    try { this.lifecycleListener?.onBotCreated?.({ bot: row, configRevision: computeBotConfigRevision(input.spec) }) } catch (err) { log.warn('[bots] onBotCreated listener failed: %s', String(err)) }
    if (!input.skipGreeting) {
      try { this.deps.onCreated?.(row) } catch (err) { log.warn('[bots] onCreated hook failed: %s', String(err)) }
    }
    return row
  }

  /**
   * Write a confirmed definition. A harness change starts a new Home Thread;
   * everything else is kept. Fails, writing nothing, when the row changed since
   * the user reviewed it.
   */
  update(id: string, spec: BotSpec, expectedUpdatedAt?: string): { row: BotRow; rotatedHome?: BotHomeThread } {
    const before = this.updatable(id, spec, expectedUpdatedAt)
    if (!updateBotRow(id, { name: spec.name, spec, expectedUpdatedAt })) throw changedUnderReview()
    const row = getBotRow(id)!
    if (row.homePath) writeBotJson(row.homePath, spec)
    const harnessChanged = before.spec.runtime.harnessId !== spec.runtime.harnessId
      || before.spec.runtime.acpAgentId !== spec.runtime.acpAgentId
    if (harnessChanged && row.homePath && before.spec.runtime.harnessId !== spec.runtime.harnessId) {
      try { this.deps.onHarnessChange?.(row.homePath, before.spec.runtime.harnessId, spec.runtime.harnessId) } catch (err) { log.warn('[bots] copying tools to the new harness failed: %s', String(err)) }
    }
    const rotatedHome = harnessChanged && !botNodeId(row) ? this.rotateHome(id) : undefined
    notifyBotList()
    const changedFields = diffBotSpecFields(before.spec, spec)
    if (changedFields.length > 0) {
      try {
        this.lifecycleListener?.onBotUpdated?.({
          bot: row,
          changedFields,
          configRevision: computeBotConfigRevision(spec),
        })
      } catch (err) {
        log.warn('[bots] onBotUpdated listener failed: %s', String(err))
      }
    }
    return { row, ...(rotatedHome ? { rotatedHome } : {}) }
  }

  private updatable(id: string, spec: BotSpec, expectedUpdatedAt?: string): BotRow & { spec: BotSpec } {
    const before = getBotRow(id)
    if (!before?.spec) throw new Error(`Bot not found: ${id}`)
    // Its tools manage the other bots on this desktop, and it already covers every project here.
    if (before.isMain && spec.computer.kind !== 'host') throw Object.assign(new Error('The main bot runs on this machine.'), { code: 'invalid_argument' })
    if (before.isMain && spec.projects?.length) throw Object.assign(new Error('The main bot already has access to all projects on this machine.'), { code: 'invalid_argument' })
    if (expectedUpdatedAt && before.updatedAt !== expectedUpdatedAt) throw changedUnderReview()
    return before as BotRow & { spec: BotSpec }
  }

  /**
   * `update` for an edit the user made, with what has to happen on the bot's
   * computer before it is saved: its routines run there whatever this desktop
   * records.
   *
   * - A move to another computer removes its routines on the old one; a
   *   sandbox it leaves is stopped, so the routines in it never run again.
   * - A change of its run settings (harness, permission mode, sandbox mode,
   *   model, effort) is written into its routines on its node.
   *
   * Both are refused, saving nothing, when that computer cannot be reached; a
   * machine that was unpaired has nothing left to reach.
   */
  async applyUpdate(id: string, spec: BotSpec, expectedUpdatedAt?: string): Promise<{ row: BotRow; rotatedHome?: BotHomeThread; left?: BotLeftComputer }> {
    const change = async (): Promise<{ row: BotRow; rotatedHome?: BotHomeThread; left?: BotLeftComputer }> => {
      const before = this.updatable(id, spec, expectedUpdatedAt)
      const from = before.spec.computer
      const moved = from.kind !== spec.computer.kind || ('environmentId' in from && 'environmentId' in spec.computer && from.environmentId !== spec.computer.environmentId)
      let left: BotLeftComputer | undefined
      if (moved && from.kind === 'sandbox') {
        try {
          await getSandboxManager()?.stop(before)
        } catch (err) {
          throw refused(before, 'saved', `its sandbox could not be stopped (${errorText(err)})`)
        }
        left = { computer: 'sandbox' }
      } else if (moved && from.kind === 'remote') {
        const routines = await this.onItsMachine(before, 'saved', () => deleteNodeBotRoutines(before))
        left = { computer: 'remote', ...(routines === null ? {} : { routines }) }
      } else if (!moved && botNodeId(before) && runSettingsDiffer(before.spec.runtime, spec.runtime)) {
        await this.onItsMachine(
          before,
          'saved',
          () => syncNodeBotRoutines({ ...before, spec }, { previous: before.spec.runtime }),
          () => syncNodeBotRoutines(before, { previous: spec.runtime, environmentId: botNodeId(before)! }),
        )
      }
      const saved = this.update(id, spec, expectedUpdatedAt)
      // A machine that is already connected fires no connect: a paused bot that moves to it is told of now. One that is away hears it when it connects, and a sandbox when it is started.
      if (moved && saved.row.pausedAt && spec.computer.kind === 'remote') {
        await setNodeBotPaused(saved.row, true, spec.computer.environmentId).catch((err: unknown) => log.info('[bots] %s: its new machine hears of the pause when it connects (%s)', id, errorText(err)))
      }
      if (moved) {
        releaseBotNodeRoutine(id)
        // Reading the user's other machines and generating on this one were given to the bot where it ran: not carried to another computer.
        clearAwayOnlyAccess(id)
        // Routines stored here are never started for a bot on another computer, and what the user let it reach on this machine alone goes with the move.
        if (from.kind === 'host') {
          left = { computer: 'host', routines: deleteBotRoutineRows(id) }
          clearHostOnlyAccess(id)
        }
      }
      return { ...saved, ...(left ? { left } : {}) }
    }
    return botNodeId(this.updatable(id, spec, expectedUpdatedAt)) ? queueNodeRoutineChange(id, change) : change()
  }

  /**
   * A change to the bot's routines on its node that has to land before this
   * desktop records anything: refused when the node cannot be reached. Null,
   * doing nothing, for a machine that was unpaired. Runs in the bot's queue
   * (`queueNodeRoutineChange`) together with what is recorded afterwards.
   *
   * A change that failed halfway is put back by `undo`: by default a sync to
   * what this desktop still records.
   */
  private async onItsMachine<T>(
    row: BotRow,
    outcome: string,
    change: () => Promise<T>,
    undo: () => Promise<unknown> = () => syncNodeBotRoutines(row, { environmentId: botNodeId(row)! }),
  ): Promise<T | null> {
    const remote = row.spec?.computer.kind === 'remote'
    if (remote && !(await isBotNodePaired(row))) return null
    try {
      return await change()
    } catch (err) {
      // Failing that too, the node's next connect does it (`syncNodeBotsOn`).
      await undo().catch((again: unknown) => log.warn('[bots] %s: its routines on its node stay as the failed change left them: %s', row.id, String(again)))
      throw refused(row, outcome, remote
        ? `its routines on its machine could not be reached (${errorText(err)}). Connect that machine and try again, or unpair it if it is gone`
        : `its routines in its sandbox could not be reached (${errorText(err)})`)
    }
  }

  /**
   * A bot moved from another machine: a new bot from the definition the user
   * confirmed, with the archive's soul, memory and tools copied into its home,
   * without the skills and MCP servers in `exclude`, and with the archive's
   * other files only when `copyRest` asks for them (`installBotImport`). A
   * name already taken gets a suffix, and a sandbox bot a sandbox of its own:
   * the name in the archive is the one the exported bot still runs in.
   *
   * When the copy fails, or an excluded server cannot be taken out, the new
   * bot is removed again: no bot is left half imported.
   */
  importBot(spec: BotSpec, unpackedHome: string, exclude: BotImportExclusions = {}, copyRest = false, includePrograms = false): BotRow {
    const taken = new Set(listBotRows().map((row) => row.name.toLowerCase()))
    let name = spec.name
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${spec.name} (${n})`
    const computer = spec.computer.kind === 'sandbox' ? { ...spec.computer, environmentId: newSandboxName(randomUUID()) } : spec.computer
    const row = this.create({ spec: { ...spec, name, computer }, skipGreeting: true })
    try {
      installBotImport(
        unpackedHome,
        row.homePath!,
        { servers: exclude.servers ?? [], skills: exclude.skills ?? [], programs: exclude.programs ?? [] },
        copyRest,
        includePrograms,
      )
    } catch (err) {
      try {
        archiveBotRow(row.id)
        removeBotHome(this.deps.superoneHome(), row.id)
        purgeDeletedBotRow(row.id)
      } catch (cleanup) {
        log.warn('[bots] removing the half-imported %s failed: %s', row.id, String(cleanup))
      }
      notifyBotList()
      throw err
    }
    notifyBotList()
    return row
  }

  /**
   * Never the main bot. The bot leaves the list, its routines and live
   * sessions stop, and its home is archived with its definition so it can be
   * restored (`restore`); with `deleteData` it is purged at once (`purge`).
   *
   * What lives outside this desktop goes first, and the bot stays, untouched,
   * when that fails: a sandbox left running or routines left firing on a node
   * would be orphans nothing lists any more.
   */
  async delete(id: string, options: { deleteData?: boolean } = {}): Promise<void> {
    const row = getBotRow(id)
    if (!row) return
    if (row.isMain) throw new Error('The main bot cannot be deleted.')
    try {
      await getSandboxManager()?.remove(row)
    } catch (err) {
      throw refused(row, 'deleted', `its sandbox could not be removed (${errorText(err)})`)
    }
    // Its routines live on the node and would keep firing there.
    if (row.spec?.computer.kind === 'remote') await queueNodeRoutineChange(id, () => this.onItsMachine(row, 'deleted', () => deleteNodeBotRoutines(row)))
    try {
      await this.deps.detachWorkSessions?.(botWorkSessionIds(id))
    } catch (err) {
      log.warn('[bots] detaching the work sessions of %s failed: %s', id, String(err))
    }
    const { sessionIds, keptProjectPaths, roomIds } = archiveBotRow(id)
    const archivedAt = new Date().toISOString()
    try { this.lifecycleListener?.onBotArchived?.({ bot: row, archivedAt }) } catch (err) { log.warn('[bots] onBotArchived listener failed: %s', String(err)) }
    // A room left with one bot goes with it; an open view of any other shows the member gone.
    const floor = getRoomFloor()
    await floor?.closeUnderfilled(roomIds).catch((err: unknown) => log.warn('[bots] closing the rooms %s left behind failed: %s', id, String(err)))
    for (const roomId of roomIds) floor?.notify(roomId)
    for (const sessionId of sessionIds) {
      try { await this.deps.disposeSession(sessionId) } catch (err) { log.warn('[bots] dispose %s failed: %s', sessionId, String(err)) }
    }
    for (const projectPath of keptProjectPaths) notifySessionList(projectPath)
    notifyBotList()
    if (options.deleteData) await this.purge(id)
  }

  /** Deleted bots that can still be restored or purged, newest deletion first. */
  listDeleted(): DeletedBotSummary[] {
    // A definition that no longer parses still lists, so its data can be deleted.
    return listDeletedBotRows().map((row) => ({
      id: row.id,
      name: row.name,
      description: row.spec?.description ?? '',
      ...(row.spec?.avatar ? { avatar: row.spec.avatar } : {}),
      computer: row.spec?.computer.kind ?? 'host',
      deletedAt: row.deletedAt,
      restorable: !!row.spec && !!row.homePath && existsSync(row.homePath),
    }))
  }

  /**
   * Bring a deleted bot back: the definition kept at deletion (not the
   * `bot.json` in its home, which the bot could have written), its soul,
   * memory and tools as they were, and a new Home Thread. Its routines and
   * its seats in Bot Groups are not restored; a sandbox is made again the
   * first time the bot is opened.
   */
  restore(id: string): BotRow {
    this.assertEnabled()
    const deleted = getDeletedBotRow(id)
    if (!deleted?.spec) throw Object.assign(new Error(`Deleted bot not found: ${id}`), { code: 'not_found' })
    if (!deleted.homePath || !existsSync(deleted.homePath)) {
      throw Object.assign(new Error(`${deleted.name} cannot be restored: its home folder is gone.`), { code: 'failed_precondition' })
    }
    const rows = listBotRows()
    const names = new Set(rows.map((row) => row.name.toLowerCase()))
    let name = deleted.spec.name
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${deleted.spec.name} (${n})`
    const slugs = new Set(rows.map((row) => row.slug.toLowerCase()))
    const spec = { ...deleted.spec, name }
    // The file first: once the row is back the bot is restored, whatever else happens.
    writeBotJson(deleted.homePath, spec)
    const row = restoreBotRow(id, { slug: uniqueSlug(botSlug(name), (candidate) => slugs.has(candidate)), spec })
    if (!row?.homePath) throw Object.assign(new Error(`Deleted bot not found: ${id}`), { code: 'not_found' })
    if (!botNodeId(row)) this.createHomeSession(row.id, { reason: 'restore' })
    const restoredAt = new Date().toISOString()
    const archivedAt = deleted.deletedAt || restoredAt
    const archiveDurationMs = Math.max(0, Date.parse(restoredAt) - Date.parse(archivedAt) || 0)
    log.info('[bots] restored %s (%s)', row.id, row.name)
    notifyBotList()
    try {
      this.lifecycleListener?.onBotRestored?.({
        bot: row,
        archivedAt,
        restoredAt,
        archiveDurationMs,
        configRevision: computeBotConfigRevision(spec),
      })
    } catch (err) {
      log.warn('[bots] onBotRestored listener failed: %s', String(err))
    }
    return row
  }

  /**
   * Delete a deleted bot's data for good: its home folder with the checkouts
   * in it, and every session that ran there. The folder goes first, so a
   * removal that fails leaves the bot listed to try again.
   */
  async purge(id: string): Promise<void> {
    const deleted = getDeletedBotRow(id)
    if (!deleted) return
    // A work session the user kept may still run in a checkout in that home.
    for (const sessionId of deletedBotSessionIds(id)) {
      try { await this.deps.disposeSession(sessionId) } catch (err) { log.warn('[bots] dispose %s failed: %s', sessionId, String(err)) }
    }
    removeBotHome(this.deps.superoneHome(), id)
    if (deleted.spec) this.deps.onHomeRemoved?.(deleted.spec)
    // Cookies are sign-ins: they go with the bot's data. Archived, they stay for a restore.
    await this.deps.clearBrowserProfile?.(botBrowserProfileId(id)).catch((err: unknown) => log.warn('[bots] clearing the browser profile of %s failed: %s', id, String(err)))
    const { deletedSessionIds, projectPaths } = purgeDeletedBotRow(id)
    try { this.lifecycleListener?.onBotPurged?.({ botId: id }) } catch (err) { log.warn('[bots] onBotPurged listener failed: %s', String(err)) }
    if (deletedSessionIds.length) notifySessionsDeleted(deletedSessionIds)
    for (const projectPath of projectPaths) notifySessionList(projectPath)
    log.info('[bots] purged %s (%s)', id, deleted.name)
    notifyBotList()
  }

  /**
   * Pausing stops everything the bot does on its own: no routine, group turn,
   * review or work-session request starts while it is paused, and the work
   * sessions it still controls are interrupted (one the user took over keeps
   * running). What was queued for its sessions waits for the resume.
   *
   * A bot on a node has its routines switched off there first, and back on
   * by the resume, and the node is told of the pause (`setNodeBotPaused`): it
   * holds the turns of the bot's sessions there and stops the work sessions
   * that run. The pause is refused when the node cannot be reached. A node
   * that predates this only has the routines switched off.
   */
  async setPaused(id: string, paused: boolean): Promise<{ stoppedWorkSessions: number }> {
    return botNodeId(this.requireBot(id)) ? queueNodeRoutineChange(id, () => this.pause(id, paused)) : this.pause(id, paused)
  }

  private async pause(id: string, paused: boolean): Promise<{ stoppedWorkSessions: number }> {
    const row = this.requireBot(id)
    if (!!row.pausedAt === paused) return { stoppedWorkSessions: 0 }
    let stoppedOnNode = 0
    if (botNodeId(row)) {
      await this.onItsMachine(row, paused ? 'paused' : 'resumed', async () => {
        await syncNodeBotRoutines(row, { paused })
        // Last: it stops sessions, which nothing brings back when a later step fails.
        stoppedOnNode = await setNodeBotPaused(row, paused)
      }, async () => {
        // The node goes back to what this desktop still records, the pause it may have heard of included.
        const environmentId = botNodeId(row)!
        await setNodeBotPaused(row, !!row.pausedAt, environmentId).catch((err: unknown) => log.warn('[bots] %s: its node may hold a pause state this desktop does not record: %s', row.id, String(err)))
        await syncNodeBotRoutines(row, { environmentId })
      })
    }
    const now = new Date().toISOString()
    const previousPausedAt = row.pausedAt
    setBotPaused(id, paused ? now : null)
    notifyBotList()
    const controlled = botWorkSessionIds(id).filter((sessionId) => getBotSessionControl(sessionId) === 'bot')
    if (!paused) {
      const pausedAt = previousPausedAt || now
      const pauseDurationMs = Math.max(0, Date.parse(now) - Date.parse(pausedAt) || 0)
      try {
        this.lifecycleListener?.onBotResumed?.({
          bot: { ...row, pausedAt: null },
          pausedAt,
          resumedAt: now,
          pauseDurationMs,
        })
      } catch (err) {
        log.warn('[bots] onBotResumed listener failed: %s', String(err))
      }
      try { this.deps.onResumed?.(id, controlled) } catch (err) { log.warn('[bots] resuming %s: %s', id, String(err)) }
      return { stoppedWorkSessions: 0 }
    }
    try {
      this.lifecycleListener?.onBotPaused?.({
        bot: { ...row, pausedAt: now },
        pausedAt: now,
      })
    } catch (err) {
      log.warn('[bots] onBotPaused listener failed: %s', String(err))
    }
    if (stoppedOnNode) log.info('[bots] paused %s: its node stopped %d work session(s)', id, stoppedOnNode)
    const stopped: string[] = []
    for (const sessionId of controlled) {
      const session = this.deps.getSession(sessionId)
      if (!session?.isStreaming() || !session.interrupt) continue
      try {
        // `false`: there was no turn to stop after all.
        if (await session.interrupt() !== false) stopped.push(sessionId)
      } catch (err) {
        log.warn('[bots] could not stop work session %s of paused %s: %s', sessionId, id, String(err))
      }
    }
    if (stopped.length) {
      log.info('[bots] paused %s: stopped %d work session(s)', id, stopped.length)
      // An interrupted run wakes nobody on its own: say it, for the bot to read once it is resumed.
      try { this.deps.onWorkSessionsStopped?.(row, stopped) } catch (err) { log.warn('[bots] noting the stopped work sessions of %s: %s', id, String(err)) }
    }
    return { stoppedWorkSessions: stopped.length + stoppedOnNode }
  }

  /**
   * Whether `sessionId` is a session of a bot that may not run now (paused, or
   * its harness switched off) and that the bot drives itself: its Home Thread,
   * a run, a group seat, or a work session it still controls. Nothing the host
   * queues for such a session is delivered until the bot may run again.
   */
  holdsTurns(sessionId: string): boolean {
    if (!this.isEnabled()) return false
    const owner = this.sessionBot(sessionId)
    if (!owner || this.canRun(owner.bot)) return false
    return owner.role !== 'work' || getBotSessionControl(sessionId) === 'bot'
  }

  setReviewEnabled(id: string, enabled: boolean): void {
    setBotReviewEnabled(id, enabled)
    notifyBotList()
  }

  /** The Home Thread the user opens: on this machine, or on the bot's node (created there when it has none). */
  async openHome(botId: string): Promise<BotHomeThread> {
    const row = this.requireBot(botId)
    if (!botNodeId(row)) return this.ensureHomeThread(botId)
    const thread = await ensureBotNodeSession(row, 'home', { superoneHome: this.deps.superoneHome() })
    resetBotNodeUnread(thread.environmentId, thread.sessionId)
    notifyBotList()
    return { botId, sessionId: thread.sessionId, projectPath: thread.projectPath }
  }

  async forwardToBot(botId: string, content: string, opts?: { sessionId?: string }): Promise<BotHomeForwardResult> {
    const row = this.requireBot(botId)
    if (this.harnessDisabled(row)) {
      throw Object.assign(new Error(`${row.name} is disabled: its harness (${row.spec!.runtime.harnessId}) is switched off. Enable it in Settings → Harnesses or switch the bot to another harness.`), { code: 'failed_precondition' })
    }
    const targetSessionId = opts?.sessionId
    if (targetSessionId) {
      const owner = this.sessionBot(targetSessionId)
      if (!owner || owner.bot.id !== botId || owner.review) {
        throw Object.assign(new Error(`Session ${targetSessionId} is not an authorized session of bot ${botId}.`), { code: 'foreign_reference' })
      }
      if (!botNodeId(row) && this.deps.sendToSession) {
        await this.deps.sendToSession(targetSessionId, content, randomUUID())
        return { botId, sessionId: targetSessionId, projectPath: row.homePath! }
      }
    }
    if (this.lifecycleListener?.forwardHome) {
      const forwarded = await this.lifecycleListener.forwardHome({ botId, content })
      return {
        botId,
        sessionId: forwarded.sessionId,
        projectPath: row.homePath!,
        entryId: forwarded.entryId,
        requestId: forwarded.requestId,
      }
    }
    const thread = await this.openHome(botId)
    const nodeId = botNodeId(row)
    if (nodeId) {
      const { getEnvironmentHost } = await import('../environment/environment-host')
      const { connectedEnvironment } = await import('../session/collaboration-remote')
      const { connectionId } = await connectedEnvironment(nodeId)
      await getEnvironmentHost().sendSessionMessage(connectionId, {
        sessionId: thread.sessionId,
        text: content,
        echoUserMessage: true,
        clientMessageId: randomUUID(),
        projectPath: thread.projectPath,
      })
    } else {
      if (!this.deps.sendToSession) throw new Error('Session sender is not configured.')
      await this.deps.sendToSession(thread.sessionId, content, randomUUID())
    }
    return thread
  }

  /** `/new` from the Bots page: a fresh Home Thread wherever the bot runs. */
  async newHome(botId: string): Promise<BotHomeThread> {
    const row = this.requireBot(botId)
    const nodeId = botNodeId(row)
    if (!nodeId) return this.rotateHome(botId)
    // The old thread is reviewed before it leaves the bot's context, as on this machine.
    const previous = row.spec ? newestBotNodeSession(row.id, 'home', nodeId, row.spec.runtime.harnessId)?.sessionId ?? null : null
    if (previous) {
      try { this.deps.beforeRotate?.(botId, previous) } catch (err) { log.warn('[bots] review before rotation failed: %s', String(err)) }
    }
    const thread = await ensureBotNodeSession(row, 'home', { superoneHome: this.deps.superoneHome(), fresh: true })
    notifyBotList()
    return { botId, sessionId: thread.sessionId, projectPath: thread.projectPath }
  }

  markSessionSeen(sessionId: string): void {
    this.deps.getSession(sessionId)?.markSeen?.()
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** `outcome` is what did not happen: deleted, saved, paused, resumed. */
function refused(row: BotRow, outcome: string, why: string): Error {
  return Object.assign(new Error(`${row.name} was not ${outcome}: ${why}.`), { code: 'failed_precondition' })
}

/** Whether a routine on the bot's node would run differently. */
function runSettingsDiffer(a: BotRuntime, b: BotRuntime): boolean {
  return a.harnessId !== b.harnessId || a.acpAgentId !== b.acpAgentId || botPermissionMode(a) !== botPermissionMode(b)
    || a.sandboxMode !== b.sandboxMode || a.model !== b.model || a.effort !== b.effort
}

function changedUnderReview(): Error {
  return Object.assign(new Error('The bot changed while it was under review.'), { code: 'aborted' })
}

let service: BotService | null = null

export function configureBotService(deps: BotServiceDeps): BotService {
  service = new BotService(deps)
  return service
}

export function getBotService(): BotService | null {
  return service
}

export function _resetBotServiceForTests(): void {
  service = null
}
