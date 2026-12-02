import type { AgentEvent, HarnessId, McpServerConfig, McpServerInfo } from '@superone/shared/agent-types'
import { buildBotNoticeMessage } from '@superone/shared/bot'
import { HARNESS_CAPABILITIES, type ToolReloadMode } from '@superone/shared/harness/harness-capabilities'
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
  resourceProviderFor,
  type BotToolInventory,
} from './bot-tools-scope'

export type BotToolsReloadScope = 'all' | 'mcp' | 'skill' | 'miniapp'

export interface BotServerProbeResult {
  name: string
  status: McpServerInfo['status'] | 'missing-secret' | 'disabled'
  error?: string
  tools?: string[]
  missingSecrets?: string[]
}

export interface BotToolsReloadResult {
  ok: boolean
  status: 'reloaded' | 'pending_reload' | 'no_changes' | 'failed'
  mode: ToolReloadMode
  added: string[]
  removed: string[]
  changedApps?: string[]
  servers: BotServerProbeResult[]
  skills: string[]
  apps: string[]
  cliTools: string[]
  hint?: string
  error?: string
}

interface ToolsFingerprint {
  servers: string
  skills: string
  apps: string
}

interface Loaded {
  botId: string
  home: string
  harnessId: HarnessId
  loadedGeneration: number
  fingerprint: ToolsFingerprint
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
  authorizeClaudeMcp?: (botHome: string, serverNames: string[]) => void
  resolveServerSecrets?: (botId: string, configs: McpServerConfig[]) => { missingSecretsByServer: Map<string, string[]> }
}

function entries(inventory: BotToolInventory): Set<string> {
  return new Set([
    ...inventory.servers.filter((server) => !server.disabled).map((server) => `server:${server.name}`),
    ...inventory.skills.map((skill) => `skill:${skill}`),
    ...inventory.apps.map((app) => `app:${app}`),
  ])
}

function formatServerSummary(servers: readonly BotServerProbeResult[]): string[] {
  return servers.map((server) => {
    const tools = server.tools?.length ? ` (${server.tools.length} tools: ${server.tools.slice(0, 8).join(', ')})` : ''
    const detail = server.error ? ` — ${server.error}` : ''
    const missing = server.missingSecrets?.length ? ` [missing secret: ${server.missingSecrets.join(', ')}]` : ''
    return `- ${server.name}: ${server.status}${tools}${missing}${detail}`
  })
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
  const list = (items: Iterable<string>) => [...items].join(', ') || 'none'
  const lines = [
    '<superone-tools-reloaded>',
    `Your own tools changed and were reloaded for your next turn. Added: ${list(added)}. Removed: ${list(removed)}.`,
    `Now available from your home: ${list(available)}.`,
  ]
  if (opts?.servers && opts.servers.length > 0) {
    lines.push('Verified MCP server status:')
    lines.push(...formatServerSummary(opts.servers))
  }
  if (opts?.error) {
    lines.push(`Reload warning: ${opts.error}`)
  }
  if (opts?.continueWith?.trim()) {
    lines.push('<continue-with>')
    lines.push(opts.continueWith.trim())
    lines.push('</continue-with>')
  }
  lines.push('</superone-tools-reloaded>')
  return lines.join('\n')
}

function combinedReloadMode(
  harnessId: HarnessId,
  serversChanged: boolean,
  skillsChanged: boolean,
): ToolReloadMode {
  const caps = HARNESS_CAPABILITIES[harnessId]?.botToolReload ?? { mcp: 'rebuild', skill: 'rebuild', miniapp: 'instant' }
  const modes: ToolReloadMode[] = []
  if (serversChanged && caps.mcp !== 'unsupported') modes.push(caps.mcp)
  if (skillsChanged && caps.skill !== 'unsupported') modes.push(caps.skill)
  if (modes.includes('rebuild')) return 'rebuild'
  if (modes.includes('next-turn')) return 'next-turn'
  if (modes.includes('live')) return 'live'
  return 'instant'
}

export class BotToolsReloader {
  private readonly loaded = new Map<string, Loaded>()
  private readonly botGenerations = new Map<string, number>()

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
    const botId = owner?.bot.id ?? home
    this.loaded.set(sessionId, {
      botId,
      home,
      harnessId,
      loadedGeneration: this.botGenerations.get(botId) ?? 0,
      fingerprint: botToolsFingerprints(home, harnessId),
      entries: entries(botToolInventory(home, harnessId)),
      appHashes: botAppHashes(home),
      failedAttempts: 0,
    })
  }

  forget(sessionId: string): void {
    this.loaded.delete(sessionId)
  }

  hasPendingReload(botId: string): boolean {
    for (const item of this.loaded.values()) {
      if (item.botId === botId && item.pendingReload) return true
    }
    return false
  }

  private botSessionIds(botId: string): string[] {
    const ids = new Set<string>()
    for (const [sid, item] of this.loaded) {
      if (item.botId === botId) ids.add(sid)
    }
    this.deps.sessions.forEachSession?.((session) => {
      const owner = this.deps.bots.sessionBot(session.id)
      if (owner && !owner.review && owner.bot.id === botId) ids.add(session.id)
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
    let liveStatuses: McpServerInfo[] = []
    if (session) {
      try {
        liveStatuses = (await session.getMcpServerStatus?.()) ?? []
      } catch {
        liveStatuses = []
      }
    }
    const statusMap = new Map(liveStatuses.map((s) => [s.name, s]))
    return inventory.servers.map((server) => {
      const missing = missingSecretsByServer?.get(server.name)
      if (server.disabled) {
        return { name: server.name, status: 'disabled' }
      }
      if (missing && missing.length > 0) {
        return {
          name: server.name,
          status: 'missing-secret',
          missingSecrets: missing,
          error: `Missing secret(s): ${missing.join(', ')}. Call bot_request_secret to collect them.`,
        }
      }
      const live = statusMap.get(server.name)
      if (!live) {
        return { name: server.name, status: 'pending' }
      }
      return {
        name: server.name,
        status: live.status,
        ...(live.error ? { error: live.error } : {}),
        ...(live.tools ? { tools: live.tools.map((t) => t.name) } : {}),
      }
    })
  }

  private async propagateToSiblings(
    botId: string,
    sourceSessionId: string,
    nextGen: number,
    fp: ToolsFingerprint,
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
        loadedGeneration: nextGen,
        fingerprint: fp,
        entries: new Set(nowEntries),
        appHashes: new Map(appHashes),
        pendingReload: undefined,
      })
    }
  }

  async reloadForSession(
    sessionId: string,
    opts: { scope?: BotToolsReloadScope; continueWith?: string; midTurn: boolean; force?: boolean },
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
        loadedGeneration: 0,
        fingerprint: { servers: '', skills: '', apps: '' },
        entries: new Set(),
        appHashes: new Map(),
        failedAttempts: 0,
      }
      this.loaded.set(sessionId, before)
    }

    const fp = botToolsFingerprints(home, harnessId)
    const inventory = botToolInventory(home, harnessId)
    const nowEntries = entries(inventory)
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
      const enabledNames = inventory.servers.filter((s) => !s.disabled).map((s) => s.name)
      try {
        this.deps.authorizeClaudeMcp?.(home, enabledNames)
      } catch (err) {
        log.warn('[bots] authorizing Claude project MCP in %s failed: %s', home, String(err))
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

    const attemptKey = `${fp.servers}:${fp.skills}`
    if (actualMode === 'rebuild') {
      if (!opts.midTurn && before.lastFailedKey === attemptKey && before.failedAttempts >= 2) {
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

    const nextGen = (this.botGenerations.get(owner.bot.id) ?? 0) + 1
    this.botGenerations.set(owner.bot.id, nextGen)
    const continueWith = before.pendingReload?.continueWith ?? opts.continueWith
    const keepUnsealedForRetry = !opts.midTurn && Boolean(reloadError) && nextFailedAttempts <= 2
    this.loaded.set(sessionId, {
      botId: owner.bot.id,
      home,
      harnessId,
      loadedGeneration: nextGen,
      fingerprint: keepUnsealedForRetry ? before.fingerprint : fp,
      entries: keepUnsealedForRetry ? before.entries : nowEntries,
      appHashes: keepUnsealedForRetry ? before.appHashes : appHashes,
      pendingReload: undefined,
      lastFailedKey: hadError ? attemptKey : undefined,
      failedAttempts: nextFailedAttempts,
    })

    await this.propagateToSiblings(
      owner.bot.id,
      sessionId,
      nextGen,
      fp,
      nowEntries,
      appHashes,
      serversChanged,
      skillsChanged,
    )

    const noticeMode = actualMode === 'unsupported' ? undefined : actualMode
    const noticeMeta = {
      kind: 'tools' as const,
      botId: owner.bot.id,
      added,
      removed,
      ...(noticeMode ? { reloadedMode: noticeMode } : {}),
      ...(failed.length ? { failed } : {}),
    }

    if (!opts.midTurn) {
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
      await this.reloadForSession(sid, { scope: 'all', midTurn: false, force: true })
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
    if (!owner || owner.review || !owner.bot.spec || !owner.bot.homePath) return
    const home = owner.bot.homePath
    const harnessId = owner.bot.spec.runtime.harnessId
    const fingerprint = botToolsFingerprints(home, harnessId)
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
