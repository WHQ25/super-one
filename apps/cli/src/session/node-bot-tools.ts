import { rmSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import type { HarnessId, McpServerConfig, McpServerInfo } from '@superone/shared/agent-types'
import { buildBotNoticeMessage } from '@superone/shared/bot'
import type { BotToolKind, BotToolServerView, BotToolsView } from '@superone/shared/bot-management'
import type { EnvironmentEventEnvelope } from '@superone/shared/environment'
import { HARNESS_CAPABILITIES, type ToolReloadMode } from '@superone/shared/harness/harness-capabilities'
import { authorizeProjectMcpServers } from '@superone/runtime/fs/mcp-config-claude'
import { deleteMcpConfig, toggleMcpConfig } from '@superone/runtime/fs/mcp-config'
import { botSkillsDir, botToolsBinDir } from '@superone/runtime/fs/bot-home'
import {
  botAppHashesCore,
  botCliTools,
  botMcpServersFromHome,
  botToolInventoryCore,
  botToolsFingerprintsCore,
  defaultBotAppsDir,
  nodeBotHomeDir,
  resourceProviderFor,
  substituteBotMcpSecrets,
  type BotToolInventoryCore,
} from '@superone/runtime/fs/bot-tools'
import type { NodeSessionRecord } from '@superone/runtime/session'

export type BotToolsReloadScope = 'all' | 'mcp' | 'skill' | 'miniapp'

export interface NodeBotServerProbeResult {
  name: string
  status: McpServerInfo['status'] | 'missing-secret' | 'disabled'
  error?: string
  tools?: string[]
  missingSecrets?: string[]
}

export interface NodeBotToolsReloadResult {
  ok: boolean
  status: 'reloaded' | 'pending_reload' | 'no_changes' | 'failed'
  mode: ToolReloadMode
  added: string[]
  removed: string[]
  changedApps?: string[]
  servers: NodeBotServerProbeResult[]
  skills: string[]
  apps: string[]
  cliTools: string[]
  hint?: string
  error?: string
}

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
  reloadMcpServers?(sessionId: string): Promise<McpServerInfo[] | void> | McpServerInfo[] | void
  reloadSkills?(sessionId: string): Promise<void> | void
  getMcpServerStatus?(sessionId: string): Promise<McpServerInfo[] | undefined> | McpServerInfo[] | undefined
  disposeSession?(sessionId: string): Promise<void> | void
}

interface LoadedSessionState {
  botId: string
  home: string
  harnessId: HarnessId
  loadedGeneration: number
  fingerprint: { servers: string; skills: string; apps: string }
  entries: Set<string>
  appHashes: Map<string, string>
  pendingReload?: {
    continueWith?: string
    changedKinds: Set<'mcp' | 'skill'>
  }
  lastFailedKey?: string
  failedAttempts: number
}

function assertToolName(name: string): string {
  const clean = typeof name === 'string' ? name.trim() : ''
  if (!clean || clean === '.' || clean === '..' || clean.startsWith('.') || clean.includes('/') || clean.includes('\\')) {
    throw new Error(`Invalid tool name: ${name}`)
  }
  return clean
}

function safeChildPath(baseDir: string, name: string): string {
  const segment = assertToolName(name)
  const root = resolve(baseDir)
  const target = resolve(root, segment)
  const rel = relative(root, target)
  if (!rel || isAbsolute(rel) || rel.startsWith('..') || rel !== segment) {
    throw new Error(`Invalid tool path: ${name}`)
  }
  return target
}

function entriesSet(inventory: BotToolInventoryCore): Set<string> {
  return new Set([
    ...inventory.servers.filter((s) => !s.disabled).map((s) => `server:${s.name}`),
    ...inventory.skills.map((s) => `skill:${s}`),
    ...inventory.apps.map((a) => `app:${a}`),
  ])
}

function formatServerSummary(servers: readonly NodeBotServerProbeResult[]): string[] {
  return servers.map((server) => {
    const tools = server.tools?.length ? ` (${server.tools.length} tools: ${server.tools.slice(0, 8).join(', ')})` : ''
    const detail = server.error ? ` — ${server.error}` : ''
    return `- ${server.name}: ${server.status}${tools}${detail}`
  })
}

function reloadTurnText(
  added: string[],
  removed: string[],
  now: Set<string>,
  opts: { servers: NodeBotServerProbeResult[]; continueWith?: string; error?: string },
): string {
  const list = (items: string[]) => (items.length ? items.join(', ') : 'none')
  const parts = [
    '<bot-tools-reloaded>',
    `added: ${list(added)}`,
    `removed: ${list(removed)}`,
    `active: ${list([...now].sort())}`,
    ...(opts.servers.length ? ['mcp_status:', ...formatServerSummary(opts.servers)] : []),
    ...(opts.error ? [`error: ${opts.error}`] : []),
    ...(opts.continueWith ? [`continueWith: ${opts.continueWith}`] : []),
    '</bot-tools-reloaded>',
    '',
    opts.error
      ? `Reloading your tools hit an error (${opts.error}). Inspect the status above before trying again.`
      : opts.continueWith
        ? `Your tools were reloaded in this session. Continue: ${opts.continueWith}`
        : 'Your tools changed and this session has reloaded them. Continue your task with the updated tools.',
  ]
  return parts.join('\n')
}

export class NodeBotToolsReloader {
  private readonly loaded = new Map<string, LoadedSessionState>()
  private readonly botGenerations = new Map<string, number>()
  private readonly secretsByBot = new Map<string, Record<string, string>>()

  constructor(
    private readonly deps: {
      sessions: NodeBotReloaderSessionPort
      runner: NodeBotReloaderRunnerPort
      homeDir?: string
    },
  ) {}

  botHome(botId: string): string {
    return nodeBotHomeDir(botId, this.deps.homeDir)
  }

  setSecrets(botId: string, secrets: Record<string, string>): void {
    const clean: Record<string, string> = {}
    for (const [k, v] of Object.entries(secrets)) {
      if (typeof v === 'string' && v.length > 0) clean[k] = v
    }
    this.secretsByBot.set(botId, clean)
  }

  getSecretLookup(botId: string): (name: string) => string | null {
    return (name: string) => this.secretsByBot.get(botId)?.[name] ?? null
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
      loadedGeneration: this.botGenerations.get(botId) ?? 0,
      fingerprint: botToolsFingerprintsCore(home, harnessId),
      entries: entriesSet(botToolInventoryCore(home, harnessId)),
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
    let liveStatuses: McpServerInfo[] = []
    if (sessionId && this.deps.runner.getMcpServerStatus) {
      try {
        liveStatuses = (await this.deps.runner.getMcpServerStatus(sessionId)) ?? []
      } catch {
        liveStatuses = []
      }
    }
    const statusMap = new Map(liveStatuses.map((s) => [s.name, s]))
    return inventory.servers.map((server) => {
      if (server.disabled) return { name: server.name, status: 'disabled' }
      const missing = missingSecretsByServer.get(server.name)
      if (missing && missing.length > 0) {
        return {
          name: server.name,
          status: 'missing-secret',
          missingSecrets: missing,
          error: `Missing secret(s): ${missing.join(', ')}. Call bot_request_secret first.`,
        }
      }
      const live = statusMap.get(server.name)
      if (!live) return { name: server.name, status: 'pending' }
      return {
        name: server.name,
        status: live.status,
        ...(live.error ? { error: live.error } : {}),
        ...(live.tools ? { tools: live.tools.map((tool) => tool.name) } : {}),
      }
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
    nextGen: number,
    fp: { servers: string; skills: string; apps: string },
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
      const cap = HARNESS_CAPABILITIES[harnessId]?.botToolReload
      const needsRebuild =
        (serversChanged && (cap?.mcp === 'rebuild' || cap?.mcp === 'next-turn')) ||
        (skillsChanged && (cap?.skill === 'rebuild' || cap?.skill === 'next-turn'))
      if (needsRebuild) {
        await this.deps.runner.disposeSession?.(s.sessionId)
      } else {
        if (serversChanged) await this.deps.runner.reloadMcpServers?.(s.sessionId)
        if (skillsChanged) await this.deps.runner.reloadSkills?.(s.sessionId)
      }
      this.loaded.set(s.sessionId, {
        botId,
        home: this.botHome(botId),
        harnessId,
        loadedGeneration: nextGen,
        fingerprint: fp,
        entries: new Set(nowEntries),
        appHashes: new Map(appHashes),
        failedAttempts: prev?.failedAttempts ?? 0,
      })
    }
  }

  async reloadForSession(
    sessionId: string,
    opts: { scope?: BotToolsReloadScope; continueWith?: string; midTurn?: boolean; force?: boolean } = {},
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
        loadedGeneration: 0,
        fingerprint: { servers: '', skills: '', apps: '' },
        entries: new Set(),
        appHashes: new Map(),
        failedAttempts: 0,
      }
      this.loaded.set(sessionId, before)
    }

    const fp = botToolsFingerprintsCore(home, harnessId)
    const inventory = botToolInventoryCore(home, harnessId)
    const nowEntries = entriesSet(inventory)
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

    if (serversChanged && resourceProviderFor(harnessId) === 'claude') {
      try {
        authorizeProjectMcpServers(
          inventory.servers.filter((s) => !s.disabled).map((s) => s.name),
          home,
        )
      } catch {
      }
    }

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

    const cap = HARNESS_CAPABILITIES[harnessId]?.botToolReload
    const mcpMode = serversChanged ? (cap?.mcp ?? 'rebuild') : 'instant'
    const skillMode = skillsChanged ? (cap?.skill ?? 'rebuild') : 'instant'
    const order: Record<ToolReloadMode, number> = { unsupported: 0, instant: 1, live: 2, 'next-turn': 3, rebuild: 4 }
    const requestedMode = order[mcpMode] >= order[skillMode] ? mcpMode : skillMode

    if (opts.midTurn && (requestedMode === 'next-turn' || requestedMode === 'rebuild')) {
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

    if (!opts.midTurn && (requestedMode === 'rebuild' || requestedMode === 'next-turn')) {
      try {
        await this.deps.runner.disposeSession?.(sessionId)
      } catch (err) {
        reloadError = err instanceof Error ? err.message : String(err)
      }
    } else {
      if (serversChanged) {
        try {
          if (this.deps.runner.reloadMcpServers) {
            await this.deps.runner.reloadMcpServers(sessionId)
          } else if (!opts.midTurn) {
            await this.deps.runner.disposeSession?.(sessionId)
            actualMode = 'rebuild'
          }
        } catch (err) {
          reloadError = err instanceof Error ? err.message : String(err)
        }
      }
      if (skillsChanged && !reloadError) {
        try {
          if (this.deps.runner.reloadSkills) {
            await this.deps.runner.reloadSkills(sessionId)
          } else if (!opts.midTurn) {
            await this.deps.runner.disposeSession?.(sessionId)
            actualMode = 'rebuild'
          }
        } catch (err) {
          reloadError = err instanceof Error ? err.message : String(err)
        }
      }
    }

    const servers = await this.probeServers(sessionId, botId, home, harnessId, inventory)
    const failed = servers
      .filter((s) => s.status === 'failed' || s.status === 'needs-auth' || s.status === 'missing-secret')
      .map((s) => ({ name: s.name, error: s.error ?? s.status }))

    const attemptKey = `${fp.servers}:${fp.skills}`
    const hadError = Boolean(reloadError) || failed.length > 0
    const nextFailedAttempts = hadError
      ? (before.lastFailedKey === attemptKey ? before.failedAttempts + 1 : 1)
      : 0

    const nextGen = (this.botGenerations.get(botId) ?? 0) + 1
    this.botGenerations.set(botId, nextGen)
    const continueWith = before.pendingReload?.continueWith ?? opts.continueWith
    const keepUnsealedForRetry = !opts.midTurn && Boolean(reloadError) && nextFailedAttempts <= 2
    this.loaded.set(sessionId, {
      botId,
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

    await this.propagateToSiblings(botId, sessionId, nextGen, fp, nowEntries, appHashes, serversChanged, skillsChanged)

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

    if (!opts.midTurn) {
      this.deps.sessions.publishHarnessEvent?.(sessionId, { type: 'user_message_appended', message: notice })
      await this.deps.sessions.sendWithoutLease({
        sessionId,
        text: reloadTurnText(added, removed, nowEntries, { servers, continueWith, error: reloadError }),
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
      await this.reloadForSession(s.sessionId, { scope: 'all', midTurn: false, force: true })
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
    const cleanName = assertToolName(name)
    const home = this.botHome(botId)
    toggleMcpConfig(resourceProviderFor(harnessId), cleanName, disabled, 'project', home)
    await this.reloadBot(botId)
    return this.botToolsView(botId, harnessId)
  }

  async removeTool(botId: string, harnessId: HarnessId, kind: BotToolKind, name: string): Promise<BotToolsView> {
    const cleanName = assertToolName(name)
    const home = this.botHome(botId)
    if (kind === 'mcp') {
      deleteMcpConfig(resourceProviderFor(harnessId), cleanName, 'project', home)
    } else if (kind === 'skill') {
      rmSync(safeChildPath(botSkillsDir(home), cleanName), { recursive: true, force: true })
    } else if (kind === 'miniapp') {
      rmSync(safeChildPath(defaultBotAppsDir(home), cleanName), { recursive: true, force: true })
    } else if (kind === 'cli') {
      rmSync(safeChildPath(botToolsBinDir(home), cleanName), { force: true })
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
    const fp = botToolsFingerprintsCore(home, harnessId)
    const drifted =
      fp.servers !== before.fingerprint.servers ||
      fp.skills !== before.fingerprint.skills ||
      fp.apps !== before.fingerprint.apps
    if (!before.pendingReload && !drifted) return
    void this.reloadForSession(sessionId, { scope: 'all', midTurn: false }).catch(() => undefined)
  }
}
