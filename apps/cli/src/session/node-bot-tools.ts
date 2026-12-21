import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import type { HarnessId, McpServerInfo } from '@superone/shared/agent-types'
import { buildBotNoticeMessage } from '@superone/shared/bot'
import type { BotToolKind, BotToolServerView, BotToolsView } from '@superone/shared/bot-management'
import type { EnvironmentEventEnvelope } from '@superone/shared/environment'
import type { ToolReloadMode } from '@superone/shared/harness/harness-capabilities'
import { deleteMcpConfig, toggleMcpConfig } from '@superone/runtime/fs/mcp-config'
import { botSkillsDir, botToolsBinDir } from '@superone/runtime/fs/bot-home'
import {
  assertBotToolName,
  botAppHashesCore,
  botCliTools,
  botMcpServersFromHome,
  botToolEntriesSet,
  botToolInventoryCore,
  botToolsFingerprintsCore,
  buildBotServerProbeResults,
  combinedReloadMode,
  defaultBotAppsDir,
  MAX_BOT_RELOAD_FAILED_ATTEMPTS,
  nodeBotHomeDir,
  referencedBotSecretNames,
  reloadTurnTextCore,
  resolveBotRetryFingerprint,
  resourceProviderFor,
  safeBotToolChildPath,
  substituteBotMcpSecrets,
  unsupportedBotSecretArgRefs,
  type BotServerProbeResult,
  type BotToolInventoryCore,
  type BotToolsFingerprint,
  type BotToolsReloadResult,
  type BotToolsReloadScope,
} from '@superone/runtime/fs/bot-tools'
import type { NodeSessionRecord } from '@superone/runtime/session'
import type { MiniAppRuntime } from '@superone/runtime/miniapp'
import { syncCliBotMiniApps } from './node-bot-miniapps'

export type { BotToolsReloadScope }
export type NodeBotServerProbeResult = BotServerProbeResult
export type NodeBotToolsReloadResult = BotToolsReloadResult

export interface NodeBotScope {
  botId: string
  botHome: string
  secrets: (name: string) => string | null
}

export interface NodeBotReloaderSessionPort {
  get(sessionId: string): NodeSessionRecord | null
  list(projectId?: string): NodeSessionRecord[]
  publishHarnessEvent?(sessionId: string, event: import('@superone/shared/agent-types').AgentEvent): void
  sendWithoutLease(input: {
    sessionId: string
    text: string
    source: 'task-notification'
    requestId?: string
  }): Promise<unknown>
}

export interface NodeBotReloaderRunnerPort {
  canLiveReload?(sessionId: string, kind: 'mcp' | 'skill'): boolean
  reloadMcpServers?(sessionId: string): Promise<McpServerInfo[] | 'unsupported' | void> | McpServerInfo[] | 'unsupported' | void
  reloadSkills?(sessionId: string): Promise<boolean | void> | boolean | void
  getMcpServerStatus?(sessionId: string): Promise<McpServerInfo[] | undefined> | McpServerInfo[] | undefined
  disposeSession?(sessionId: string): Promise<void> | void
}

interface LoadedSessionState {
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

export class NodeBotToolsReloader {
  private readonly loaded = new Map<string, LoadedSessionState>()
  private readonly inFlight = new Map<string, Promise<NodeBotToolsReloadResult>>()
  private readonly secretsByBot = new Map<string, Record<string, string>>()
  private readonly secretDigestsByBot = new Map<string, Map<string, string>>()
  private readonly syncedSecretBots = new Set<string>()

  constructor(
    private readonly deps: {
      sessions: NodeBotReloaderSessionPort
      runner: NodeBotReloaderRunnerPort
      homeDir?: string
      miniApps?: MiniAppRuntime
    },
  ) {}

  botHome(botId: string): string {
    return nodeBotHomeDir(botId, this.deps.homeDir)
  }

  setSecrets(botId: string, secrets: Record<string, string>): void {
    const clean: Record<string, string> = {}
    const digests = new Map<string, string>()
    for (const [k, v] of Object.entries(secrets)) {
      if (typeof v === 'string' && v.length > 0) {
        clean[k] = v
        digests.set(k, createHash('sha256').update(v).digest('hex'))
      }
    }
    this.secretsByBot.set(botId, clean)
    this.secretDigestsByBot.set(botId, digests)
    this.syncedSecretBots.add(botId)
  }

  getSecretLookup(botId: string): (name: string) => string | null {
    return (name: string) => this.secretsByBot.get(botId)?.[name] ?? null
  }

  private secretVersionFor(botId: string): (names: string[]) => string {
    return (names) => {
      if (names.length === 0) return ''
      const digests = this.secretDigestsByBot.get(botId)
      return [...new Set(names)].sort().map((n) => `${n}=${digests?.get(n) ?? 'missing'}`).join('|')
    }
  }

  private fingerprintsFor(botId: string, home: string, harnessId: HarnessId): BotToolsFingerprint {
    return botToolsFingerprintsCore(home, harnessId, {
      secretVersion: this.secretVersionFor(botId),
    })
  }

  private canLive(sessionId: string): { mcp: boolean; skill: boolean } {
    if (this.deps.runner.canLiveReload) {
      return {
        mcp: this.deps.runner.canLiveReload(sessionId, 'mcp'),
        skill: this.deps.runner.canLiveReload(sessionId, 'skill'),
      }
    }
    return {
      mcp: typeof this.deps.runner.reloadMcpServers === 'function',
      skill: typeof this.deps.runner.reloadSkills === 'function',
    }
  }

  resolveBotToolsForSession(sessionId: string): NodeBotScope | null {
    const session = this.deps.sessions.get(sessionId)
    const botId = session?.botOwner?.botId
    if (!botId) return null
    return {
      botId,
      botHome: this.botHome(botId),
      secrets: this.getSecretLookup(botId),
    }
  }

  recordLaunch(sessionId: string): void {
    const session = this.deps.sessions.get(sessionId)
    const botId = session?.botOwner?.botId
    if (!session || !botId || session.botOwner?.role === 'work') return
    const home = this.botHome(botId)
    const harnessId = session.harnessId as HarnessId
    this.loaded.set(sessionId, {
      botId,
      home,
      harnessId,
      fingerprint: this.fingerprintsFor(botId, home, harnessId),
      entries: botToolEntriesSet(botToolInventoryCore(home, harnessId)),
      appHashes: botAppHashesCore(home),
      failedAttempts: 0,
    })
  }

  private async probeServers(
    sessionId: string | null,
    botId: string,
    home: string,
    harnessId: HarnessId,
    inventory: BotToolInventoryCore,
  ): Promise<NodeBotServerProbeResult[]> {
    const configs = botMcpServersFromHome(home, harnessId)
    const { missingSecretsByServer } = substituteBotMcpSecrets(configs, this.getSecretLookup(botId))
    const unsupportedArgRefsByServer = unsupportedBotSecretArgRefs(configs)
    let liveStatuses: McpServerInfo[] = []
    if (sessionId && this.deps.runner.getMcpServerStatus) {
      try {
        liveStatuses = (await this.deps.runner.getMcpServerStatus(sessionId)) ?? []
      } catch {
        liveStatuses = []
      }
    }
    const unsynced = referencedBotSecretNames(configs).length > 0 && !this.syncedSecretBots.has(botId)
    return buildBotServerProbeResults(inventory, missingSecretsByServer, liveStatuses, unsupportedArgRefsByServer).map((entry) => {
      if (unsynced && entry.status === 'missing-secret') {
        return {
          ...entry,
          error: `Secrets not yet synced from desktop (${entry.missingSecrets?.join(', ') ?? 'missing'}). Open desktop or click Reload tools to sync.`,
        }
      }
      return entry
    })
  }

  private botOwnSessions(botId: string): NodeSessionRecord[] {
    return this.deps.sessions
      .list()
      .filter((s) => s.botOwner?.botId === botId && s.botOwner.role !== 'work' && !s.closed)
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
    const changedKinds = new Set<'mcp' | 'skill'>()
    if (serversChanged) changedKinds.add('mcp')
    if (skillsChanged) changedKinds.add('skill')
    for (const s of this.botOwnSessions(botId)) {
      if (s.sessionId === sourceSessionId) continue
      if (s.status === 'streaming') {
        const prev = this.loaded.get(s.sessionId)
        if (prev) {
          const merged = new Set(prev.pendingReload?.changedKinds ?? [])
          for (const k of changedKinds) merged.add(k)
          prev.pendingReload = { changedKinds: merged }
        }
        continue
      }
      const prev = this.loaded.get(s.sessionId)
      const harnessId = s.harnessId as HarnessId
      const mode = combinedReloadMode(harnessId, serversChanged, skillsChanged, this.canLive(s.sessionId))
      let synced = false
      if (mode === 'rebuild' || mode === 'next-turn') {
        await this.deps.runner.disposeSession?.(s.sessionId)
        synced = true
      } else if (mode === 'live') {
        try {
          let fellBack = false
          if (serversChanged) {
            const res = await this.deps.runner.reloadMcpServers?.(s.sessionId)
            if (res === 'unsupported') fellBack = true
          }
          if (!fellBack && skillsChanged) {
            const res = await this.deps.runner.reloadSkills?.(s.sessionId)
            if (res === false) fellBack = true
          }
          if (fellBack) {
            await this.deps.runner.disposeSession?.(s.sessionId)
          }
          synced = true
        } catch {
          await this.deps.runner.disposeSession?.(s.sessionId)
          synced = false
        }
      } else {
        synced = true
      }
      this.loaded.set(s.sessionId, {
        botId,
        home: this.botHome(botId),
        harnessId,
        fingerprint: synced ? fp : (prev?.fingerprint ?? fp),
        entries: new Set(nowEntries),
        appHashes: new Map(appHashes),
        failedAttempts: prev?.failedAttempts ?? 0,
      })
    }
  }

  reloadForSession(
    sessionId: string,
    opts: { scope?: BotToolsReloadScope; continueWith?: string; midTurn?: boolean; force?: boolean; wake?: boolean; skipPropagate?: boolean } = {},
  ): Promise<NodeBotToolsReloadResult> {
    const running = this.inFlight.get(sessionId)
    if (running) {
      return running.then((prev) => {
        if (opts.midTurn || prev.status !== 'reloaded') return prev
        const session = this.deps.sessions.get(sessionId)
        const botId = session?.botOwner?.botId
        const state = this.loaded.get(sessionId)
        if (!session || !botId || !state) return prev
        const fp = this.fingerprintsFor(botId, this.botHome(botId), session.harnessId as HarnessId)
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
    opts: { scope?: BotToolsReloadScope; continueWith?: string; midTurn?: boolean; force?: boolean; wake?: boolean; skipPropagate?: boolean } = {},
  ): Promise<NodeBotToolsReloadResult> {
    const session = this.deps.sessions.get(sessionId)
    const botId = session?.botOwner?.botId
    if (!session || !botId || session.botOwner?.role === 'work') {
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
        error: 'Session is not owned by a bot.',
      }
    }
    const home = this.botHome(botId)
    const harnessId = session.harnessId as HarnessId
    const scope = opts.scope ?? 'all'
    let before = this.loaded.get(sessionId)
    if (!before) {
      before = {
        botId,
        home,
        harnessId,
        fingerprint: { servers: '', skills: '', apps: '' },
        entries: new Set(),
        appHashes: new Map(),
        failedAttempts: 0,
      }
      this.loaded.set(sessionId, before)
    }

    const fp = this.fingerprintsFor(botId, home, harnessId)
    const inventory = botToolInventoryCore(home, harnessId)
    const nowEntries = botToolEntriesSet(inventory)
    const appHashes = botAppHashesCore(home)
    const cliTools = botCliTools(home)

    const serversChanged = (scope === 'all' || scope === 'mcp') &&
      (fp.servers !== before.fingerprint.servers || before.pendingReload?.changedKinds.has('mcp') === true)
    const skillsChanged = (scope === 'all' || scope === 'skill') &&
      (fp.skills !== before.fingerprint.skills || before.pendingReload?.changedKinds.has('skill') === true)
    const appsChanged = (scope === 'all' || scope === 'miniapp') && fp.apps !== before.fingerprint.apps

    const added = [...nowEntries].filter((entry) => !before.entries.has(entry))
    const removed = [...before.entries].filter((entry) => !nowEntries.has(entry))
    const changedApps = inventory.apps.filter((app) => {
      const prev = before.appHashes.get(app)
      return prev !== undefined && prev !== appHashes.get(app)
    })
    const addedApps = inventory.apps.filter((app) => !before.appHashes.has(app))
    const removedApps = [...before.appHashes.keys()].filter((app) => !appHashes.has(app))

    if (!serversChanged && !skillsChanged && !appsChanged) {
      if (opts.force) {
        await this.deps.runner.reloadMcpServers?.(sessionId)
        await this.deps.runner.reloadSkills?.(sessionId)
      }
      return {
        ok: true,
        status: opts.force ? 'reloaded' : 'no_changes',
        mode: opts.force ? 'live' : 'instant',
        added: [],
        removed: [],
        servers: await this.probeServers(sessionId, botId, home, harnessId, inventory),
        skills: inventory.skills,
        apps: inventory.apps,
        cliTools,
      }
    }

    const requestedMode = combinedReloadMode(harnessId, serversChanged, skillsChanged, this.canLive(sessionId))

    if (opts.midTurn && (requestedMode === 'next-turn' || requestedMode === 'rebuild')) {
      if (appsChanged) {
        before.fingerprint = { ...before.fingerprint, apps: fp.apps }
        before.appHashes = appHashes
      }
      const changedKinds = new Set(before.pendingReload?.changedKinds ?? [])
      if (serversChanged) changedKinds.add('mcp')
      if (skillsChanged) changedKinds.add('skill')
      before.pendingReload = {
        ...(opts.continueWith ? { continueWith: opts.continueWith } : {}),
        changedKinds,
      }
      return {
        ok: true,
        status: 'pending_reload',
        mode: requestedMode,
        added,
        removed,
        ...(changedApps.length ? { changedApps } : {}),
        servers: await this.probeServers(sessionId, botId, home, harnessId, inventory),
        skills: inventory.skills,
        apps: inventory.apps,
        cliTools,
        hint: `Harness "${harnessId}" applies this change cleanly after your turn ends. End your current turn now and the host will automatically reload and wake you to continue.`,
      }
    }

    let reloadError: string | undefined
    let actualMode: ToolReloadMode = requestedMode

    if (requestedMode === 'live') {
      if (serversChanged) {
        try {
          if (this.deps.runner.reloadMcpServers) {
            const res = await this.deps.runner.reloadMcpServers(sessionId)
            if (res === 'unsupported') actualMode = 'rebuild'
          } else {
            actualMode = 'rebuild'
          }
        } catch (err) {
          reloadError = err instanceof Error ? err.message : String(err)
          actualMode = 'rebuild'
        }
      }
      if (skillsChanged && actualMode !== 'rebuild' && !reloadError) {
        try {
          if (this.deps.runner.reloadSkills) {
            const res = await this.deps.runner.reloadSkills(sessionId)
            if (res === false) actualMode = 'rebuild'
          } else {
            actualMode = 'rebuild'
          }
        } catch (err) {
          reloadError = err instanceof Error ? err.message : String(err)
          actualMode = 'rebuild'
        }
      }
    }

    if (opts.midTurn && actualMode === 'rebuild') {
      if (appsChanged) {
        before.fingerprint = { ...before.fingerprint, apps: fp.apps }
        before.appHashes = appHashes
      }
      const changedKinds = new Set(before.pendingReload?.changedKinds ?? [])
      if (serversChanged) changedKinds.add('mcp')
      if (skillsChanged) changedKinds.add('skill')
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
        ...(changedApps.length ? { changedApps } : {}),
        servers: await this.probeServers(sessionId, botId, home, harnessId, inventory),
        skills: inventory.skills,
        apps: inventory.apps,
        cliTools,
        hint: `Live reload fell back to rebuild. End your current turn now and the host will automatically rebuild and wake you to continue.`,
      }
    }

    if (appsChanged && this.deps.miniApps) {
      await syncCliBotMiniApps(this.deps.miniApps, home, addedApps, removedApps, changedApps).catch(() => {})
    }
    const attemptKey = `${fp.servers}:${fp.skills}`
    if (!opts.midTurn && (actualMode === 'rebuild' || actualMode === 'next-turn')) {
      if (before.lastFailedKey === attemptKey && before.failedAttempts >= MAX_BOT_RELOAD_FAILED_ATTEMPTS) {
        this.loaded.set(sessionId, {
          ...before,
          fingerprint: fp,
          entries: nowEntries,
          appHashes,
          pendingReload: undefined,
        })
        const servers = await this.probeServers(sessionId, botId, home, harnessId, inventory)
        const failed = servers
          .filter((s) => s.status === 'failed' || s.status === 'needs-auth' || s.status === 'missing-secret')
          .map((s) => ({ name: s.name, error: s.error ?? s.status }))
        const notice = buildBotNoticeMessage(
          { kind: 'tools', botId, added, removed, reloadedMode: 'rebuild', ...(failed.length ? { failed } : {}) },
          'Tools reload failed after repeated attempts',
        )
        this.deps.sessions.publishHarnessEvent?.(sessionId, { type: 'user_message_appended', message: notice })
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
      try {
        await this.deps.runner.disposeSession?.(sessionId)
      } catch (err) {
        reloadError = err instanceof Error ? err.message : String(err)
      }
    }

    const servers = await this.probeServers(sessionId, botId, home, harnessId, inventory)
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
      botId,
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
      await this.propagateToSiblings(botId, sessionId, fp, nowEntries, appHashes, serversChanged, skillsChanged)
    }

    const noticeMode = actualMode === 'unsupported' ? undefined : actualMode
    const notice = buildBotNoticeMessage(
      {
        kind: 'tools',
        botId,
        added,
        removed,
        ...(noticeMode ? { reloadedMode: noticeMode } : {}),
        ...(failed.length ? { failed } : {}),
      },
      'Tools reloaded',
    )

    if (!opts.midTurn && opts.wake !== false) {
      this.deps.sessions.publishHarnessEvent?.(sessionId, { type: 'user_message_appended', message: notice })
      await this.deps.sessions.sendWithoutLease({
        sessionId,
        text: reloadTurnTextCore(added, removed, nowEntries, { servers, continueWith, error: reloadError }),
        source: 'task-notification',
        requestId: `bot-tools-${sessionId}-${Date.now()}`,
      })
    } else if (added.length > 0 || removed.length > 0 || changedApps.length > 0 || failed.length > 0) {
      this.deps.sessions.publishHarnessEvent?.(sessionId, { type: 'user_message_appended', message: notice })
    }

    return {
      ok: !reloadError,
      status: 'reloaded',
      mode: actualMode,
      added,
      removed,
      ...(changedApps.length ? { changedApps } : {}),
      servers,
      skills: inventory.skills,
      apps: inventory.apps,
      cliTools,
      ...(reloadError ? { error: reloadError } : {}),
    }
  }

  async reloadBot(botId: string): Promise<{ reloadedSessions: number }> {
    let reloadedSessions = 0
    for (const s of this.botOwnSessions(botId)) {
      if (s.status === 'streaming') continue
      await this.reloadForSession(s.sessionId, { scope: 'all', midTurn: false, force: true, wake: false, skipPropagate: true })
      reloadedSessions += 1
    }
    return { reloadedSessions }
  }

  async botToolsView(botId: string, harnessId: HarnessId): Promise<BotToolsView> {
    const home = this.botHome(botId)
    const inventory = botToolInventoryCore(home, harnessId)
    const cliTools = botCliTools(home)
    const sessions = this.botOwnSessions(botId)
    const probeTarget = sessions.find((s) => s.status !== 'streaming')?.sessionId ?? sessions[0]?.sessionId ?? null
    const probed = await this.probeServers(probeTarget, botId, home, harnessId, inventory)
    const probeMap = new Map(probed.map((entry) => [entry.name, entry]))
    const servers: BotToolServerView[] = inventory.servers.map((server) => {
      const probe = probeMap.get(server.name)
      if (!probe) return server
      return {
        ...server,
        status: probe.status,
        ...(probe.error ? { error: probe.error } : {}),
        ...(probe.tools ? { tools: probe.tools } : {}),
        ...(probe.missingSecrets ? { missingSecrets: probe.missingSecrets } : {}),
      }
    })
    return {
      support: inventory.support,
      servers,
      skills: inventory.skills,
      apps: inventory.apps,
      cliTools,
    }
  }

  async toggleMcpServer(botId: string, harnessId: HarnessId, name: string, disabled: boolean): Promise<BotToolsView> {
    const cleanName = assertBotToolName(name)
    const home = this.botHome(botId)
    toggleMcpConfig(resourceProviderFor(harnessId), cleanName, disabled, 'project', home)
    await this.reloadBot(botId)
    return this.botToolsView(botId, harnessId)
  }

  async removeTool(botId: string, harnessId: HarnessId, kind: BotToolKind, name: string): Promise<BotToolsView> {
    const cleanName = assertBotToolName(name)
    const home = this.botHome(botId)
    if (kind === 'mcp') {
      deleteMcpConfig(resourceProviderFor(harnessId), cleanName, 'project', home)
    } else if (kind === 'skill') {
      rmSync(safeBotToolChildPath(botSkillsDir(home), cleanName), { recursive: true, force: true })
    } else if (kind === 'miniapp') {
      rmSync(safeBotToolChildPath(defaultBotAppsDir(home), cleanName), { recursive: true, force: true })
    } else if (kind === 'cli') {
      rmSync(safeBotToolChildPath(botToolsBinDir(home), cleanName), { force: true })
    } else {
      throw new Error(`Unsupported tool kind: ${String(kind)}`)
    }
    await this.reloadBot(botId)
    return this.botToolsView(botId, harnessId)
  }

  observeEvent(envelope: EnvironmentEventEnvelope): void {
    if (envelope.aggregateType !== 'session') return
    const sessionId = envelope.aggregateId
    if (envelope.eventType === 'session.created' || envelope.eventType === 'session.turn_started') {
      if (!this.loaded.has(sessionId)) this.recordLaunch(sessionId)
      return
    }
    if (envelope.eventType !== 'session.agent_event' && envelope.eventType !== 'session.turn_completed' && envelope.eventType !== 'session.turn_interrupted') {
      return
    }
    if (envelope.eventType === 'session.agent_event') {
      const ev = (envelope.payload as { event?: { type?: string; status?: string } } | undefined)?.event
      if (ev?.type !== 'status_change' || ev.status !== 'idle') return
    }
    const session = this.deps.sessions.get(sessionId)
    const botId = session?.botOwner?.botId
    if (!session || !botId || session.botOwner?.role === 'work' || session.status === 'streaming') return
    const before = this.loaded.get(sessionId)
    if (!before) return
    const home = this.botHome(botId)
    const harnessId = session.harnessId as HarnessId
    const fp = this.fingerprintsFor(botId, home, harnessId)
    const drifted =
      fp.servers !== before.fingerprint.servers ||
      fp.skills !== before.fingerprint.skills ||
      fp.apps !== before.fingerprint.apps
    if (!before.pendingReload && !drifted) return
    void this.reloadForSession(sessionId, { scope: 'all', midTurn: false }).catch((err) => {
      console.warn(`[node-bot-tools] reloadForSession(${sessionId}) failed:`, err)
    })
  }
}
