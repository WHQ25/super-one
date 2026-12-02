/**
 * Reloading a bot's own tools (docs/features/bots.md §A bot's own tools). Tracks
 * 3-part fingerprints (`servers`, `skills`, `apps`): mini-apps sync in place
 * with zero runtime restart; harnesses with `live` / `next-turn` capability
 * hot-reload MCP/skills natively and probe live server statuses; harnesses or
 * changes requiring `rebuild` queue `pending_reload` mid-turn and rebuild +
 * resume with `continueWith` once idle (also acting as a turn-end fallback if
 * `bot_tools_reload` was omitted).
 */

import type { AgentEvent, HarnessId, McpServerConfig, McpServerInfo } from '@superone/shared/agent-types'
import { buildBotNoticeMessage } from '@superone/shared/bot'
import { HARNESS_CAPABILITIES, type ToolReloadMode } from '@superone/shared/harness/harness-capabilities'
import {
  botToolEntriesSet,
  buildBotServerProbeResults,
  combinedReloadMode,
  MAX_BOT_RELOAD_FAILED_ATTEMPTS,
  reloadTurnTextCore,
  resolveBotRetryFingerprint,
  resourceProviderFor,
  unsupportedBotSecretArgRefs,
  type BotServerProbeResult,
  type BotToolsFingerprint,
  type BotToolsReloadResult,
  type BotToolsReloadScope,
} from '@superone/runtime/fs/bot-tools'
import log from '../logger'
import { runHostReaction } from '../session/control-context'
import type { Session, SessionManager } from '../session/types'
import type { BotService } from './bot-service'
import {
  botAppHashes,
  botCliTools,
  botMcpServers,
  botToolInventory,
  botToolsFingerprints,
  type BotToolInventory,
} from './bot-tools-scope'

export type { BotServerProbeResult, BotToolsReloadResult, BotToolsReloadScope }

interface Loaded {
  botId: string
  home: string
  harnessId: HarnessId
  fingerprint: BotToolsFingerprint
  entries: Set<string>
  appHashes: Map<string, string>
  pendingReload?: {
    continueWith?: string
    changedKinds: Set<'mcp' | 'skill'>
  }
  lastFailedKey?: string
  failedAttempts: number
}

type ReloadableSession = Pick<
  Session,
  'id' | 'markNeedsRebuild' | 'reloadMcpServers' | 'appendTranscriptMessage' | 'admitTaskNotification'
> &
  Partial<Pick<Session, 'reloadSkills' | 'getMcpServerStatus' | 'rebuildNow' | 'isStreaming'>> & {
    projectPath?: string
    cwd?: string
  }

export interface BotToolsReloaderDeps {
  bots: BotService
  sessions: Pick<SessionManager, 'getSession'> &
    Partial<Pick<SessionManager, 'forEachSession' | 'invalidateProjectResources'>>
  syncMiniApps?: (input: {
    botHome: string
    added: string[]
    removed: string[]
    changed: string[]
    sessionIds: string[]
  }) => Promise<void> | void
  disableClaudeMcp?: (botHome: string, serverNames: string[]) => void
  resolveServerSecrets?: (botId: string, configs: McpServerConfig[]) => { missingSecretsByServer: Map<string, string[]> }
}

export function reloadTurnText(
  added: string[],
  removed: string[],
  available: Set<string>,
  opts?: {
    servers?: readonly BotServerProbeResult[]
    continueWith?: string
    error?: string
  },
): string {
  return reloadTurnTextCore(added, removed, available, opts)
}

export class BotToolsReloader {
  private readonly loaded = new Map<string, Loaded>()
  private readonly inFlight = new Map<string, Promise<BotToolsReloadResult>>()

  constructor(private readonly deps: BotToolsReloaderDeps) {}

  private static instance: BotToolsReloader | null = null

  static setInstance(reloader: BotToolsReloader | null): void {
    BotToolsReloader.instance = reloader
  }

  static getInstance(): BotToolsReloader | null {
    return BotToolsReloader.instance
  }

  recordLaunch(sessionId: string, home: string, harnessId: HarnessId): void {
    const owner = this.deps.bots.sessionBot(sessionId)
    if (!owner || owner.review || owner.role === 'work') return
    const botId = owner.bot.id
    const inventory = botToolInventory(home, harnessId)
    if (resourceProviderFor(harnessId) === 'claude') {
      try {
        this.deps.disableClaudeMcp?.(home, inventory.servers.map((s) => s.name))
      } catch (err) {
        log.warn('[bots] disabling auto project MCP in %s failed: %s', home, String(err))
      }
    }
    this.loaded.set(sessionId, {
      botId,
      home,
      harnessId,
      fingerprint: botToolsFingerprints(home, harnessId, botId),
      entries: botToolEntriesSet(inventory),
      appHashes: botAppHashes(home),
      failedAttempts: 0,
    })
  }

  forget(sessionId: string): void {
    this.loaded.delete(sessionId)
    this.inFlight.delete(sessionId)
  }

  private botSessionIds(botId: string): string[] {
    const ids = new Set<string>()
    for (const [sid, item] of this.loaded) {
      if (item.botId === botId) ids.add(sid)
    }
    this.deps.sessions.forEachSession?.((session) => {
      const owner = this.deps.bots.sessionBot(session.id)
      if (owner && !owner.review && owner.role !== 'work' && owner.bot.id === botId) ids.add(session.id)
    })
    return [...ids]
  }

  private invalidateBotSkillCaches(botId: string, home: string): void {
    this.deps.sessions.invalidateProjectResources?.(home)
    for (const sid of this.botSessionIds(botId)) {
      const s = this.deps.sessions.getSession(sid) as ReloadableSession | null
      if (s?.projectPath) this.deps.sessions.invalidateProjectResources?.(s.projectPath)
      if (s?.cwd && s.cwd !== s.projectPath) this.deps.sessions.invalidateProjectResources?.(s.cwd)
    }
  }

  private async probeServers(
    session: ReloadableSession | null,
    botId: string,
    home: string,
    harnessId: HarnessId,
    inventory: BotToolInventory,
  ): Promise<BotServerProbeResult[]> {
    const configs = botMcpServers(home, harnessId)
    const missingSecretsByServer = this.deps.resolveServerSecrets?.(botId, configs).missingSecretsByServer
    const unsupportedArgRefsByServer = unsupportedBotSecretArgRefs(configs)
    let liveStatuses: McpServerInfo[] = []
    if (session) {
      try {
        liveStatuses = (await session.getMcpServerStatus?.()) ?? []
      } catch {
        liveStatuses = []
      }
    }
    return buildBotServerProbeResults(inventory, missingSecretsByServer, liveStatuses, unsupportedArgRefsByServer)
  }

  private async propagateToSiblings(
    botId: string,
    sourceSessionId: string,
    fp: BotToolsFingerprint,
    nowEntries: Set<string>,
    appHashes: Map<string, string>,
    serversChanged: boolean,
    skillsChanged: boolean,
  ): Promise<void> {
    for (const sid of this.botSessionIds(botId)) {
      if (sid === sourceSessionId) continue
      const sibling = this.deps.sessions.getSession(sid) as ReloadableSession | null
      const state = this.loaded.get(sid)
      if (!sibling || !state) continue
      if (sibling.isStreaming?.()) continue
      const mode = combinedReloadMode(state.harnessId, serversChanged, skillsChanged)
      let synced = false
      if (mode === 'live' || mode === 'next-turn') {
        try {
          if (serversChanged) await runHostReaction(() => sibling.reloadMcpServers())
          if (skillsChanged) await runHostReaction(() => sibling.reloadSkills?.())
          synced = true
        } catch {
          synced = false
        }
      } else if (mode === 'instant') {
        synced = true
      }
      if (!synced) sibling.markNeedsRebuild()
      this.loaded.set(sid, {
        ...state,
        fingerprint: fp,
        entries: new Set(nowEntries),
        appHashes: new Map(appHashes),
        pendingReload: undefined,
      })
    }
  }

  reloadForSession(
    sessionId: string,
    opts: { scope?: BotToolsReloadScope; continueWith?: string; midTurn: boolean; force?: boolean; wake?: boolean; skipPropagate?: boolean },
  ): Promise<BotToolsReloadResult> {
    const running = this.inFlight.get(sessionId)
    if (running) {
      return running.then((prev) => {
        if (opts.midTurn || prev.status !== 'reloaded') return prev
        const owner = this.deps.bots.sessionBot(sessionId)
        const state = this.loaded.get(sessionId)
        if (!owner?.bot.homePath || !owner.bot.spec || !state) return prev
        const fp = botToolsFingerprints(owner.bot.homePath, owner.bot.spec.runtime.harnessId, owner.bot.id)
        const drifted =
          fp.servers !== state.fingerprint.servers ||
          fp.skills !== state.fingerprint.skills ||
          fp.apps !== state.fingerprint.apps
        return drifted || opts.force ? this.reloadForSession(sessionId, opts) : prev
      })
    }
    const task = this.executeReloadForSession(sessionId, opts).finally(() => {
      if (this.inFlight.get(sessionId) === task) {
        this.inFlight.delete(sessionId)
      }
    })
    this.inFlight.set(sessionId, task)
    return task
  }

  private async executeReloadForSession(
    sessionId: string,
    opts: { scope?: BotToolsReloadScope; continueWith?: string; midTurn: boolean; force?: boolean; wake?: boolean; skipPropagate?: boolean },
  ): Promise<BotToolsReloadResult> {
    const owner = this.deps.bots.sessionBot(sessionId)
    if (!owner || owner.review || owner.role === 'work' || !owner.bot.spec || !owner.bot.homePath) {
      return {
        ok: false,
        status: 'failed',
        mode: 'unsupported',
        added: [],
        removed: [],
        servers: [],
        skills: [],
        apps: [],
        cliTools: [],
        error: 'bot_tools_reload is only available in a bot\'s own sessions.',
      }
    }
    const session = this.deps.sessions.getSession(sessionId) as ReloadableSession | null
    if (!session) {
      return {
        ok: false,
        status: 'failed',
        mode: 'unsupported',
        added: [],
        removed: [],
        servers: [],
        skills: [],
        apps: [],
        cliTools: [],
        error: 'Active session not found.',
      }
    }
    const home = owner.bot.homePath
    const harnessId = owner.bot.spec.runtime.harnessId
    const scope = opts.scope ?? 'all'
    let before = this.loaded.get(sessionId)
    if (!before) {
      before = {
        botId: owner.bot.id,
        home,
        harnessId,
        fingerprint: { servers: '', skills: '', apps: '' },
        entries: new Set(),
        appHashes: new Map(),
        failedAttempts: 0,
      }
      this.loaded.set(sessionId, before)
    }

    const fp = botToolsFingerprints(home, harnessId, owner.bot.id)
    const inventory = botToolInventory(home, harnessId)
    const nowEntries = botToolEntriesSet(inventory)
    const appHashes = botAppHashes(home)
    const cliTools = botCliTools(home)

    const serversChangedRaw = fp.servers !== before.fingerprint.servers || before.pendingReload?.changedKinds.has('mcp') === true
    const skillsChangedRaw = fp.skills !== before.fingerprint.skills || before.pendingReload?.changedKinds.has('skill') === true
    const appsChangedRaw = fp.apps !== before.fingerprint.apps

    const serversChanged = (scope === 'all' || scope === 'mcp') && serversChangedRaw
    const skillsChanged = (scope === 'all' || scope === 'skill') && skillsChangedRaw
    const appsChanged = (scope === 'all' || scope === 'miniapp') && appsChangedRaw

    const added = [...nowEntries].filter((entry) => !before.entries.has(entry))
    const removed = [...before.entries].filter((entry) => !nowEntries.has(entry))
    const addedApps = inventory.apps.filter((app) => !before.appHashes.has(app))
    const removedApps = [...before.appHashes.keys()].filter((app) => !appHashes.has(app))
    const changedApps = inventory.apps.filter((app) => {
      const prev = before.appHashes.get(app)
      return prev !== undefined && prev !== appHashes.get(app)
    })

    if (appsChanged) {
      await this.deps.syncMiniApps?.({
        botHome: home,
        added: addedApps,
        removed: removedApps,
        changed: changedApps,
        sessionIds: this.botSessionIds(owner.bot.id),
      })
    }

    if (skillsChanged) {
      this.invalidateBotSkillCaches(owner.bot.id, home)
    }

    if (serversChanged && resourceProviderFor(harnessId) === 'claude') {
      const allServerNames = inventory.servers.map((s) => s.name)
      try {
        this.deps.disableClaudeMcp?.(home, allServerNames)
      } catch (err) {
        log.warn('[bots] disabling auto project MCP in %s failed: %s', home, String(err))
      }
    }

    if (!serversChanged && !skillsChanged && !appsChanged) {
      if (opts.force) {
        try {
          await runHostReaction(() => session.reloadMcpServers())
          await runHostReaction(() => session.reloadSkills?.())
        } catch (err) {
          return {
            ok: false,
            status: 'failed',
            mode: 'live',
            added: [],
            removed: [],
            servers: await this.probeServers(session, owner.bot.id, home, harnessId, inventory),
            skills: inventory.skills,
            apps: inventory.apps,
            cliTools,
            error: err instanceof Error ? err.message : String(err),
          }
        }
      }
      const servers = await this.probeServers(session, owner.bot.id, home, harnessId, inventory)
      return {
        ok: true,
        status: opts.force ? 'reloaded' : 'no_changes',
        mode: opts.force ? 'live' : 'instant',
        added: [],
        removed: [],
        servers,
        skills: inventory.skills,
        apps: inventory.apps,
        cliTools,
      }
    }

    const mode = combinedReloadMode(harnessId, serversChanged, skillsChanged)
    if (opts.midTurn && (mode === 'next-turn' || mode === 'rebuild')) {
      if (appsChanged) {
        before.fingerprint = { ...before.fingerprint, apps: fp.apps }
        before.appHashes = appHashes
      }
      const changedKinds = new Set<'mcp' | 'skill'>(before.pendingReload?.changedKinds ?? [])
      const caps = HARNESS_CAPABILITIES[harnessId]?.botToolReload
      if (serversChanged && caps?.mcp !== 'unsupported') changedKinds.add('mcp')
      if (skillsChanged && caps?.skill !== 'unsupported') changedKinds.add('skill')
      before.pendingReload = {
        ...(opts.continueWith ? { continueWith: opts.continueWith } : {}),
        changedKinds,
      }
      return {
        ok: true,
        status: 'pending_reload',
        mode,
        added,
        removed,
        ...(changedApps.length > 0 ? { changedApps } : {}),
        servers: [],
        skills: inventory.skills,
        apps: inventory.apps,
        cliTools,
        hint: 'Finish this turn now so the host can reload/resume your session and wake you to continue.',
      }
    }

    let actualMode: ToolReloadMode = mode
    let reloadError: string | undefined
    if (mode === 'live' || mode === 'next-turn') {
      try {
        if (serversChanged) await runHostReaction(() => session.reloadMcpServers())
        if (skillsChanged) await runHostReaction(() => session.reloadSkills?.())
      } catch (err) {
        reloadError = err instanceof Error ? err.message : String(err)
        log.warn('[bots] live tool reload of %s failed; rebuilding: %s', sessionId, reloadError)
        actualMode = 'rebuild'
      }
    }

    if (opts.midTurn && actualMode === 'rebuild') {
      if (appsChanged) {
        before.fingerprint = { ...before.fingerprint, apps: fp.apps }
        before.appHashes = appHashes
      }
      const changedKinds = new Set<'mcp' | 'skill'>(before.pendingReload?.changedKinds ?? [])
      const caps = HARNESS_CAPABILITIES[harnessId]?.botToolReload
      if (serversChanged && caps?.mcp !== 'unsupported') changedKinds.add('mcp')
      if (skillsChanged && caps?.skill !== 'unsupported') changedKinds.add('skill')
      before.pendingReload = {
        ...(opts.continueWith ? { continueWith: opts.continueWith } : {}),
        changedKinds,
      }
      return {
        ok: true,
        status: 'pending_reload',
        mode: 'rebuild',
        added,
        removed,
        ...(changedApps.length > 0 ? { changedApps } : {}),
        servers: [],
        skills: inventory.skills,
        apps: inventory.apps,
        cliTools,
        hint: 'Live reload failed; finish this turn now so the host can rebuild/resume your session and wake you to continue.',
      }
    }

    const attemptKey = `${fp.servers}:${fp.skills}`
    if (actualMode === 'rebuild') {
      if (!opts.midTurn && before.lastFailedKey === attemptKey && before.failedAttempts >= MAX_BOT_RELOAD_FAILED_ATTEMPTS) {
        this.loaded.set(sessionId, {
          ...before,
          fingerprint: fp,
          entries: nowEntries,
          appHashes,
          pendingReload: undefined,
        })
        const servers = await this.probeServers(session, owner.bot.id, home, harnessId, inventory)
        const failed = servers
          .filter((s) => s.status === 'failed' || s.status === 'needs-auth' || s.status === 'missing-secret')
          .map((s) => ({ name: s.name, error: s.error ?? s.status }))
        session.appendTranscriptMessage(
          buildBotNoticeMessage(
            { kind: 'tools', botId: owner.bot.id, added, removed, reloadedMode: 'rebuild', ...(failed.length ? { failed } : {}) },
            'Tools reload failed after repeated attempts',
          ),
        )
        return {
          ok: false,
          status: 'failed',
          mode: 'rebuild',
          added,
          removed,
          servers,
          skills: inventory.skills,
          apps: inventory.apps,
          cliTools,
          error: 'Reload failed repeatedly for the same configuration; stopped auto-rebuilding.',
        }
      }
      session.markNeedsRebuild()
      if (session.rebuildNow) {
        try {
          await runHostReaction(() => session.rebuildNow!())
        } catch (err) {
          reloadError = err instanceof Error ? err.message : String(err)
        }
      }
    }

    const servers = await this.probeServers(session, owner.bot.id, home, harnessId, inventory)
    const failed = servers
      .filter((s) => s.status === 'failed' || s.status === 'needs-auth' || s.status === 'missing-secret')
      .map((s) => ({ name: s.name, error: s.error ?? s.status }))
    const hadError = Boolean(reloadError) || failed.length > 0
    const nextFailedAttempts = hadError
      ? (before.lastFailedKey === attemptKey ? before.failedAttempts + 1 : 1)
      : 0

    const continueWith = before.pendingReload?.continueWith ?? opts.continueWith
    const keepUnsealedForRetry = !opts.midTurn && Boolean(reloadError) && nextFailedAttempts <= MAX_BOT_RELOAD_FAILED_ATTEMPTS
    this.loaded.set(sessionId, {
      botId: owner.bot.id,
      home,
      harnessId,
      fingerprint: resolveBotRetryFingerprint(before.fingerprint, fp, keepUnsealedForRetry),
      entries: keepUnsealedForRetry ? before.entries : nowEntries,
      appHashes,
      pendingReload: undefined,
      lastFailedKey: hadError ? attemptKey : undefined,
      failedAttempts: nextFailedAttempts,
    })

    if (!opts.skipPropagate) {
      await this.propagateToSiblings(
        owner.bot.id,
        sessionId,
        fp,
        nowEntries,
        appHashes,
        serversChanged,
        skillsChanged,
      )
    }

    const noticeMode = actualMode === 'unsupported' ? undefined : actualMode
    const noticeMeta = {
      kind: 'tools' as const,
      botId: owner.bot.id,
      added,
      removed,
      ...(noticeMode ? { reloadedMode: noticeMode } : {}),
      ...(failed.length ? { failed } : {}),
    }

    if (!opts.midTurn && opts.wake !== false) {
      log.info('[bots] tools of %s changed (+%d −%d); %s reload of %s', owner.bot.id, added.length, removed.length, actualMode, sessionId)
      session.appendTranscriptMessage(buildBotNoticeMessage(noticeMeta, 'Tools reloaded'))
      await runHostReaction(() =>
        session.admitTaskNotification(
          reloadTurnText(added, removed, nowEntries, {
            servers,
            continueWith,
            error: reloadError,
          }),
          { clientMessageId: `bot-tools-${sessionId}-${Date.now()}` },
        ),
      )
    } else if (added.length > 0 || removed.length > 0 || changedApps.length > 0 || failed.length > 0) {
      session.appendTranscriptMessage(buildBotNoticeMessage(noticeMeta, 'Tools reloaded'))
    }

    return {
      ok: !reloadError,
      status: 'reloaded',
      mode: actualMode,
      added,
      removed,
      ...(changedApps.length > 0 ? { changedApps } : {}),
      servers,
      skills: inventory.skills,
      apps: inventory.apps,
      cliTools,
      ...(reloadError ? { error: reloadError } : {}),
    }
  }

  async reloadBot(botId: string): Promise<{ reloadedSessions: number }> {
    let reloadedSessions = 0
    for (const sid of this.botSessionIds(botId)) {
      const session = this.deps.sessions.getSession(sid) as ReloadableSession | null
      if (!session || session.isStreaming?.()) continue
      await this.reloadForSession(sid, { scope: 'all', midTurn: false, force: true, wake: false, skipPropagate: true })
      reloadedSessions += 1
    }
    return { reloadedSessions }
  }

  async probeBotServers(botId: string, home: string, harnessId: HarnessId): Promise<BotServerProbeResult[]> {
    const inventory = botToolInventory(home, harnessId)
    let target: ReloadableSession | null = null
    for (const sid of this.botSessionIds(botId)) {
      const session = this.deps.sessions.getSession(sid) as ReloadableSession | null
      if (session) {
        target = session
        if (!session.isStreaming?.()) break
      }
    }
    return this.probeServers(target, botId, home, harnessId, inventory)
  }

  observe(sessionId: string, event: AgentEvent): void {
    if (event.type !== 'status_change' || event.status !== 'idle') return
    const before = this.loaded.get(sessionId)
    if (!before) return
    const owner = this.deps.bots.sessionBot(sessionId)
    if (!owner || owner.review || owner.role === 'work' || !owner.bot.spec || !owner.bot.homePath) return
    const home = owner.bot.homePath
    const harnessId = owner.bot.spec.runtime.harnessId
    const fingerprint = botToolsFingerprints(home, harnessId, owner.bot.id)
    const drifted =
      fingerprint.servers !== before.fingerprint.servers ||
      fingerprint.skills !== before.fingerprint.skills ||
      fingerprint.apps !== before.fingerprint.apps
    if (!before.pendingReload && !drifted) return
    void this.reloadForSession(sessionId, { scope: 'all', midTurn: false }).catch((err) =>
      log.warn('[bots] tools reload turn for %s failed: %s', sessionId, String(err)),
    )
  }
}
