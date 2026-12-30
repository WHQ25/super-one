import { DoubaoVoiceHost } from '../voice/doubao-voice-host'
import { GeminiVoiceHost } from '../voice/gemini-voice-host'
import { RealtimeVoiceHost } from '../voice/realtime-voice-host'
import { randomUUID } from 'crypto'
import { homedir } from 'os'
import type {
  AgentEvent,
  ChatMessage,
  PermissionMode,
  RemoteActiveProvider,
  SandboxMode,
} from '@superone/shared/agent-types'
import type { HarnessId } from './types'
import log from '../logger'
import { discoverProjectAgents, discoverProjectCommands, discoverSkills } from '../agent/discover-resources'
import { worktreeExists } from '../git/worktree-alive'
import { harnessRegistry } from './harness-registry'
import { getSessionProvider } from './session-provider-repo'
import { composeSystemPromptAppend } from '@superone/shared/agent-launch-defaults'
import type { BotRole } from '@superone/shared/bot'
import { ProjectResourceCache } from './project-resource-cache'
import { cancelMcpReload } from '../mcp/mcp-reload-scheduler'
import { closeSuperoneMcpHttpSessions } from '../mcp/superone-mcp-http-state'
import type { MentionedSessionData } from '@superone/runtime/session/mention-context'
import { readDesktopMentionedSession } from './mention-context'
import { Session } from './session'
import { notifySessionClosed } from './session-list-watch'
import {
  getRuntimeIdleTimeoutMs,
  SESSION_RUNTIME_REAPER_INTERVAL_MS,
} from '@superone/runtime/session'
import { seenReceiptForResume } from '../db/db-sessions'
import { lastCompletedMessageId } from '@superone/shared/session-activity'
import type {
  LiveSessionSnapshot,
  ProjectResources,
  Session as SessionContract,
  SessionCreateOptions,
  SessionManager as SessionManagerContract,
  SessionProvider,
  SessionSnapshot,
  SessionStateChange,
} from './types'

export interface LoadedSessionData {
  codexPermissionPreset?: import('@superone/shared/agent-types').CodexPermissionPreset
  projectPath: string
  providerId: string
  providerSessionId: string | null
  messages: ChatMessage[]
  totalCostUsd: number
  contextTokens: number
  title?: string | null
  worktreePath?: string | null
  gitBranch?: string | null
  apiProviderId?: string | null
  acpAgentId?: string | null
  selectedModel?: string | null
  selectedEffort?: import('@superone/shared/agent-types').EffortLevel | null
  codexServiceTier?: string | null
  /** Human-approved launch settings for collaboration children. */
  permissionMode?: PermissionMode
  sandboxMode?: SandboxMode
  systemPromptAppend?: string
  /**
   * Stored read receipt. NULL (omitted) means the history is read; `''` is
   * unread; a message id has been seen through that completion.
   */
  seenCompletedMessageId?: string | null
  pendingForkPreamble?: string | null
}

export interface SessionManagerPersistence {
  onSessionCreated?: (session: { id: string; projectPath: string; providerId: string }) => void
  onSessionRuntimeReleased?: (sessionId: string) => void
  onSessionDisposed?: (sessionId: string) => void
  onSessionStateChange?: (snapshot: SessionStateChange) => void
  onProviderSessionIdChange?: (sid: string, providerSessionId: string) => void
  onForkPreambleConsumed?: (sessionId: string) => void
  /** `''` marks the session unread. NULL restores the legacy "history is read" state. */
  onSeenReceipt?: (sessionId: string, receipt: string | null) => void
  loadSession?: (sessionId: string) => LoadedSessionData | null
  resolveProviderConfig?: (provider: SessionProvider, apiProviderId?: string | null) => unknown
  getActiveProvider?: (harnessId: HarnessId, apiProviderId: string | null) => RemoteActiveProvider | null
  getActiveDefaultApiProviderId?: (harnessId: HarnessId) => string | null
  awaitReviewBaseline?: (sessionId: string) => Promise<void> | undefined
  onBeforeInterrupt?: (sessionId: string) => void
  /**
   * Project-level workspace folders (Edit Project).
   *
   * Injected rather than imported so the manager stays hermetic in tests, and
   * read here because automations, mobile-initiated and remote-control turns
   * reach `createSession` with no renderer to compose the directory set.
   */
  getProjectExtraDirs?: (projectPath: string) => string[]
  /**
   * A bot's session (docs/features/bots.md): what it starts with on top of the
   * launch. Asked on every create and resume, so an edit to the bot's files or
   * definition reaches the next launch. Null for any other session.
   */
  resolveBotLaunch?: (input: { sessionId: string; projectPath: string; botId?: string }) => BotLaunch | null
  resolveBotAdditionalDirs?: (input: { sessionId: string; projectPath: string; botId?: string }) => string[] | undefined
  /** Context the session's next turn carries once (a bot's pending run results). */
  takeTurnContext?: (sessionId: string) => string | undefined
  isBotControlledSession?: (sessionId: string) => boolean
}

export interface BotLaunch {
  botId: string
  role: BotRole
  /** Soul, shared user file, protocol and memory index; composed ahead of any host protocol. */
  systemPromptAppend?: string
  /** The bot's home and shared folder, for a session whose cwd is elsewhere. */
  additionalDirectories?: string[]
  /** The bot's mode: a bot session starts in it whatever the global default is. */
  permissionMode?: PermissionMode
  /** Only a review fork: nobody is there to answer, so a prompt is denied at once. Otherwise bot sessions wait. */
  unattended?: boolean
  sandboxMode?: SandboxMode
}


function resolveResumedCwd(data: LoadedSessionData): { cwd: string; missingWorktreePath: string | null } {
  if (!data.worktreePath) return { cwd: data.projectPath, missingWorktreePath: null }
  if (worktreeExists(data.worktreePath, data.projectPath)) {
    return { cwd: data.worktreePath, missingWorktreePath: null }
  }
  return { cwd: data.projectPath, missingWorktreePath: data.worktreePath }
}

export class SessionManagerImpl implements SessionManagerContract {
  private sessions = new Map<string, Session>()
  /** Disposals in flight: a second caller waits for the first instead of running the teardown twice. */
  private disposing = new Map<string, Promise<void>>()
  /** Read receipts of sessions disposed in this process, handed back once if one is resumed. */
  private disposedReceipts = new Map<string, string | null>()
  /**
   * Desktop panes showing each session. Held here rather than on the Session:
   * a pane often mounts before its runtime exists (history opened from the
   * sidebar, a draft recreated on harness switch), and a completion landing
   * on screen must still count as read on every client.
   */
  readonly realtimeVoice = new RealtimeVoiceHost()
  readonly doubaoVoice = new DoubaoVoiceHost(this.realtimeVoice)
  readonly geminiVoice = new GeminiVoiceHost(this.realtimeVoice)
  private foregroundViews = new Map<string, number>()
  private sessionProjects = new Map<string, string>()
  private activeByProject = new Map<string, string>()
  private projectResources: ProjectResourceCache
  private scopedListeners = new Map<string, Set<(e: AgentEvent) => void>>()
  private anyListeners = new Set<(sessionId: string, e: AgentEvent, replay: boolean) => void>()
  private sessionListeners = new Set<(session: SessionContract) => void>()
  private perSessionUnsub = new Map<string, () => void>()
  private persistence: SessionManagerPersistence
  private runtimeReleases = new Set<string>()
  private runtimeReaperTimer: ReturnType<typeof setInterval> | null = null

  constructor(persistence: SessionManagerPersistence = {}) {
    this.persistence = persistence
    this.projectResources = new ProjectResourceCache({
      discoverSkills,
      discoverProjectCommands,
      discoverProjectAgents,
    })
  }

  openProject(projectPath: string): void {
    this.projectResources.get(projectPath)
  }

  async closeProject(projectPath: string): Promise<void> {
    const targets: Array<{ sid: string; cwd: string }> = []
    for (const [sid, pp] of this.sessionProjects) {
      if (pp !== projectPath) continue
      const session = this.sessions.get(sid)
      if (session) targets.push({ sid, cwd: session.cwd })
    }
    await Promise.all(targets.map(({ sid }) => this.disposeSession(sid)))
    const cwds = new Set(targets.map((t) => t.cwd))
    cwds.add(projectPath)
    for (const cwd of cwds) this.projectResources.invalidate(cwd)
    const { disposeSuperoneMcpServer } = await import('../mcp/superone-mcp-server')
    for (const { sid } of targets) disposeSuperoneMcpServer(sid)
  }

  forEachSession(fn: (session: SessionContract) => void): void {
    for (const session of this.sessions.values()) fn(session)
  }

  listProjectSessions(projectPath: string): SessionSnapshot[] {
    const out: SessionSnapshot[] = []
    for (const [sid, pp] of this.sessionProjects) {
      if (pp !== projectPath) continue
      const s = this.sessions.get(sid)
      if (s) out.push(s.snapshot)
    }
    return out
  }

  listLiveSnapshots(): LiveSessionSnapshot[] {
    const out: LiveSessionSnapshot[] = []
    for (const [sid, projectPath] of this.sessionProjects) {
      const session = this.sessions.get(sid)
      if (!session) continue
      // A side chat is owned by the renderer panel that opened it. Replaying it
      // through the boot-time snapshot sync would resurrect it as an ordinary
      // session row — with no panel to render it and no database row behind it.
      if (session.ephemeral) continue
      out.push({
        controlLease: session.lease.current,
        controlHolder: session.lease.holder,
        sid,
        projectPath,
        isActive: this.activeByProject.get(projectPath) === sid,
        isStreaming: session.isStreaming(),
        unattended: session.unattended,
        unread: !session.isStreaming()
          && session.seenCompletedMessageId === null
          && !!lastCompletedMessageId(session.snapshot.messages)
          && !this.persistence.isBotControlledSession?.(sid),
        permissionMode: session.getCurrentPermissionMode(),
        sandboxInfo: session.getCurrentSandboxInfo(),
        uiSettings: session.getUiSettings(),
        snapshot: session.snapshot,
        pendingInteractions: session.getPendingInteractions(),
        replayEvents: session.getReplayEvents(),
      })
    }
    return out
  }

  getProjectResources(cwd: string): ProjectResources {
    return this.projectResources.get(cwd)
  }

  invalidateProjectResources(cwd: string): void {
    this.projectResources.invalidateProject(cwd)
  }

  createSession(opts: SessionCreateOptions): SessionContract {
    const provider = getSessionProvider(opts.providerId)
    if (!provider) throw new Error(`SessionProvider not found: ${opts.providerId}`)
    const harness = harnessRegistry.get(provider.harnessId)
    if (!harness) throw new Error(`Harness not registered: ${provider.harnessId}`)

    if (opts.id && this.sessions.has(opts.id)) {
      throw new Error(`Session id already active: ${opts.id}`)
    }
    const sessionId = opts.id ?? randomUUID()
    let cwd = opts.cwd ?? opts.projectPath
    let missingWorktreePath: string | null = null
    let gitBranch = opts.gitBranch ?? null
    let apiProviderId = opts.apiProviderId ?? null
    const resolveProviderConfig = this.persistence.resolveProviderConfig
    let permissionMode = opts.permissionMode
    let sandboxMode = opts.sandboxMode
    let codexPermissionPreset = opts.codexPermissionPreset
    // Cold create with a known SuperOne session id (prewarm / send fallback) must
    // still carry the stored provider session id so ACP agents can session/load.
    // Only hydrate when the DB row is the same provider — harness switches must not
    // resume a Claude/Codex thread id into Grok (or vice versa).
    let resumedProviderSessionId = opts.providerSessionId?.trim() || null
    let pendingForkPreamble = opts.pendingForkPreamble ?? null
    let selectedModel = opts.model
    let selectedEffort = opts.effort
    let restoredAccountSession = false
    let restoringExistingSession = false
    if (opts.id && this.persistence.loadSession) {
      try {
        const prior = this.persistence.loadSession(opts.id)
        if (prior?.providerId === opts.providerId) {
          restoringExistingSession = !!prior.providerSessionId || prior.messages.length > 0
          // A cold Codex send can arrive with the project root while the renderer
          // is still hydrating a forked session. The persisted worktree belongs to
          // the session; otherwise the first state save erases it permanently.
          if (prior.worktreePath && (cwd === opts.projectPath || cwd === prior.worktreePath)) {
            const resumed = resolveResumedCwd(prior)
            if (cwd === opts.projectPath && !resumed.missingWorktreePath) {
              log.warn('[SessionManager] cold create received project cwd for worktree session sid=%s; restoring persisted cwd', opts.id)
            }
            cwd = resumed.cwd
            missingWorktreePath = resumed.missingWorktreePath
            gitBranch = opts.gitBranch ?? prior.gitBranch ?? null
          }
          if (provider.harnessId === 'codex' || provider.harnessId === 'claude') {
            // Collaboration inserts the sessions row before this call, still
            // without an account. That placeholder must keep the launch's
            // apiProviderId. A provider thread, messages, or a stored account
            // means the id already belongs to a session — including a null
            // account on an unbound legacy thread, which must not be pinned
            // to today's default.
            if (restoringExistingSession || prior.apiProviderId) {
              restoredAccountSession = true
              apiProviderId = prior.apiProviderId ?? null
            }
          }
          if (!resumedProviderSessionId && prior.providerSessionId?.trim()) {
            resumedProviderSessionId = prior.providerSessionId.trim()
            log.info(
              '[SessionManager] createSession hydrated providerSessionId sid=%s provider=%s',
              opts.id,
              opts.providerId,
            )
          }
          selectedModel ??= prior.selectedModel ?? undefined
          selectedEffort ??= prior.selectedEffort ?? undefined
          pendingForkPreamble ??= prior.pendingForkPreamble ?? null
          permissionMode = prior.permissionMode ?? permissionMode
          sandboxMode = prior.sandboxMode ?? sandboxMode
          codexPermissionPreset = prior.codexPermissionPreset ?? codexPermissionPreset
        }
      } catch (err) {
        log.debug('[SessionManager] createSession loadSession hydrate skipped:', err)
      }
    }
    const bot = this.resolveBotLaunch({ sessionId, projectPath: opts.projectPath, botId: opts.botId })
    if (bot) {
      // A work session runs with the mode its launch was capped to; the bot's own sessions with the bot's.
      permissionMode = bot.role === 'work' ? permissionMode ?? bot.permissionMode : bot.permissionMode ?? permissionMode
      sandboxMode = bot.role === 'work' ? sandboxMode ?? bot.sandboxMode : bot.sandboxMode ?? sandboxMode
    }
    if ((provider.harnessId === 'codex' || provider.harnessId === 'claude' || provider.harnessId === 'dsh' || provider.harnessId === 'acp-antigravity') && apiProviderId === null && !restoredAccountSession && !resumedProviderSessionId) {
      apiProviderId = this.persistence.getActiveDefaultApiProviderId?.(provider.harnessId) ?? null
    }
    const providerConfig = resolveProviderConfig
      ? resolveProviderConfig(provider, apiProviderId)
      : provider.config
    const sandboxInfo = sandboxMode !== undefined
      ? { enabled: sandboxMode !== 'off', autoAllowBash: sandboxMode === 'auto' }
      : undefined
    const backend = harness.createBackend()
    const session = new Session({
      id: sessionId,
      projectPath: opts.projectPath,
      cwd,
      providerId: provider.id,
      harnessId: provider.harnessId,
      providerConfig,
      backend,
      permissionMode,
      sandboxInfo,
      effort: selectedEffort,
      model: selectedModel,
      codexServiceTier: opts.codexServiceTier,
      codexPermissionPreset,
      additionalDirectories: opts.additionalDirectories,
      getBotAdditionalDirs: this.botAdditionalDirsFor({ sessionId, projectPath: opts.projectPath, botId: opts.botId }, bot?.additionalDirectories),
      gitBranch,
      missingWorktreePath,
      apiProviderId,
      acpAgentId: opts.acpAgentId ?? null,
      systemPromptAppend: composeSystemPromptAppend(bot?.systemPromptAppend, opts.systemPromptAppend),
      // A bot's prompt waits for the user, however long (docs/features/bots.md).
      unattended: bot ? bot.unattended === true : opts.unattended,
      firstTurnPreamble: opts.firstTurnPreamble,
      takeTurnContext: this.turnContextFor(sessionId, opts.ephemeral === true),
      pendingForkPreamble,
      onForkPreambleConsumed: !opts.ephemeral ? this.persistence.onForkPreambleConsumed : undefined,
      readMentionedSession: (targetId) => this.readLiveMentionedSession(targetId),
      resumedProviderSessionId: resumedProviderSessionId ?? undefined,
      homedir: homedir(),
      getProjectResources: (c) => this.projectResources.get(c),
      getProjectExtraDirs: this.persistence.getProjectExtraDirs,
      invalidateProjectResources: (c) => this.projectResources.invalidate(c),
      ephemeral: opts.ephemeral,
      // Ephemeral sessions withhold both persistence hooks rather than adding a
      // branch inside Session: `notifyStateChange` already no-ops without
      // `onStateChange`, so exactly one place decides whether a session writes.
      onStateChange: !opts.ephemeral && this.persistence.onSessionStateChange
        ? (snapshot) => this.persistence.onSessionStateChange!(snapshot)
        : undefined,
      onProviderSessionIdChange: !opts.ephemeral && this.persistence.onProviderSessionIdChange
        ? (sid, providerSessionId) => this.persistence.onProviderSessionIdChange!(sid, providerSessionId)
        : undefined,
      onSeenReceipt: !opts.ephemeral && this.persistence.onSeenReceipt
        ? (sid, receipt) => this.persistence.onSeenReceipt!(sid, receipt)
        : undefined,
      isBotControlled: !opts.ephemeral && this.persistence.isBotControlledSession
        ? () => this.persistence.isBotControlledSession!(sessionId)
        : undefined,
      getActiveProvider: this.persistence.getActiveProvider,
      // Re-read provider from DB so credential/config updates after create are visible.
      resolveProviderConfigForApiProvider: resolveProviderConfig
        ? (id) => resolveProviderConfig(getSessionProvider(provider.id) ?? provider, id)
        : undefined,
      getActiveDefaultApiProviderId: this.persistence.getActiveDefaultApiProviderId,
      awaitReviewBaseline: this.persistence.awaitReviewBaseline,
      onBeforeInterrupt: this.persistence.onBeforeInterrupt
        ? () => this.persistence.onBeforeInterrupt!(sessionId)
        : undefined,
    })

    this.registerSession(session, opts.projectPath)
    // A side chat opens next to the chat the user is reading, not instead of it.
    if (!opts.ephemeral && !opts.unattended) this.activeByProject.set(opts.projectPath, sessionId)
    try {
      this.persistence.onSessionCreated?.({
        id: sessionId,
        projectPath: opts.projectPath,
        providerId: provider.id,
      })
    } catch (err) {
      log.warn('[SessionManager] onSessionCreated hook failed:', err)
    }
    return session
  }

  getActiveSession(projectPath: string): SessionContract | null {
    const sid = this.activeByProject.get(projectPath)
    if (!sid) return null
    return this.sessions.get(sid) ?? null
  }

  setActiveSession(projectPath: string, sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error(`Session not found: ${sessionId}`)
    if (this.sessionProjects.get(sessionId) !== projectPath) {
      throw new Error(`Session ${sessionId} does not belong to project ${projectPath}`)
    }
    // An ephemeral session (side chat) is docked beside the project's chat, never
    // instead of it. Guarding here rather than at each call site: prewarm and send
    // both route through this, and `activeByProject` decides where session-less
    // events land and what the next cold boot restores as foreground.
    if (session.ephemeral) return
    this.activeByProject.set(projectPath, sessionId)
  }

  clearActiveSession(projectPath: string): void {
    this.activeByProject.delete(projectPath)
  }

  resumeSession(sessionId: string, opts?: { permissionMode?: import('@superone/shared/agent-types').PermissionMode; sandboxMode?: import('@superone/shared/agent-types').SandboxMode; passive?: boolean }): SessionContract {
    const existing = this.sessions.get(sessionId)
    if (existing) return existing
    if (!this.persistence.loadSession) {
      throw new Error('resumeSession requires loadSession hook on SessionManagerPersistence')
    }
    const data = this.persistence.loadSession(sessionId)
    if (!data) throw new Error(`Session not found: ${sessionId}`)
    const provider = getSessionProvider(data.providerId)
    if (!provider) throw new Error(`SessionProvider not found: ${data.providerId}`)
    const harness = harnessRegistry.get(provider.harnessId)
    if (!harness) throw new Error(`Harness not registered: ${provider.harnessId}`)

    const backend = harness.createBackend()
    const apiProviderId = data.apiProviderId ?? null
    const resolveProviderConfig = this.persistence.resolveProviderConfig
    const providerConfig = resolveProviderConfig
      ? resolveProviderConfig(provider, apiProviderId)
      : provider.config
    const { cwd: resumedCwd, missingWorktreePath } = resolveResumedCwd(data)
    const bot = this.resolveBotLaunch({ sessionId, projectPath: data.projectPath })
    const permissionMode = data.permissionMode ?? bot?.permissionMode ?? opts?.permissionMode
    const sandboxMode = data.sandboxMode ?? bot?.sandboxMode ?? opts?.sandboxMode
    const sandboxInfo = sandboxMode !== undefined
      ? { enabled: sandboxMode !== 'off', autoAllowBash: sandboxMode === 'auto' }
      : undefined
    const session = new Session({
      id: sessionId,
      projectPath: data.projectPath,
      cwd: resumedCwd,
      providerId: provider.id,
      harnessId: provider.harnessId,
      providerConfig,
      backend,
      permissionMode,
      sandboxInfo,
      resumedProviderSessionId: data.providerSessionId ?? undefined,
      initialMessages: data.messages,
      seenCompletedMessageId: this.disposedReceipts.has(sessionId)
        ? this.takeDisposedReceipt(sessionId)
        : seenReceiptForResume(data.seenCompletedMessageId),
      onSeenReceipt: this.persistence.onSeenReceipt
        ? (sid, receipt) => this.persistence.onSeenReceipt!(sid, receipt)
        : undefined,
      isBotControlled: this.persistence.isBotControlledSession
        ? () => this.persistence.isBotControlledSession!(sessionId)
        : undefined,
      initialTotalCostUsd: data.totalCostUsd,
      initialContextTokens: data.contextTokens,
      title: data.title ?? null,
      gitBranch: data.gitBranch ?? null,
      missingWorktreePath,
      apiProviderId,
      acpAgentId: data.acpAgentId ?? null,
      effort: data.selectedEffort ?? undefined,
      model: data.selectedModel ?? undefined,
      codexServiceTier: data.codexServiceTier,
      codexPermissionPreset: data.codexPermissionPreset,
      getBotAdditionalDirs: this.botAdditionalDirsFor({ sessionId, projectPath: data.projectPath }, bot?.additionalDirectories),
      systemPromptAppend: composeSystemPromptAppend(bot?.systemPromptAppend, data.systemPromptAppend),
      pendingForkPreamble: data.pendingForkPreamble ?? null,
      takeTurnContext: this.turnContextFor(sessionId, false),
      onForkPreambleConsumed: this.persistence.onForkPreambleConsumed,
      readMentionedSession: (targetId) => this.readLiveMentionedSession(targetId),
      homedir: homedir(),
      getProjectResources: (c) => this.projectResources.get(c),
      invalidateProjectResources: (c) => this.projectResources.invalidate(c),
      onStateChange: this.persistence.onSessionStateChange
        ? (snapshot) => this.persistence.onSessionStateChange!(snapshot)
        : undefined,
      onProviderSessionIdChange: this.persistence.onProviderSessionIdChange
        ? (sid, providerSessionId) => this.persistence.onProviderSessionIdChange!(sid, providerSessionId)
        : undefined,
      getActiveProvider: this.persistence.getActiveProvider,
      // Re-read provider from DB so credential/config updates after create are visible.
      resolveProviderConfigForApiProvider: resolveProviderConfig
        ? (id) => resolveProviderConfig(getSessionProvider(provider.id) ?? provider, id)
        : undefined,
      getActiveDefaultApiProviderId: this.persistence.getActiveDefaultApiProviderId,
      awaitReviewBaseline: this.persistence.awaitReviewBaseline,
      onBeforeInterrupt: this.persistence.onBeforeInterrupt
        ? () => this.persistence.onBeforeInterrupt!(sessionId)
        : undefined,
    })

    this.registerSession(session, data.projectPath)
    if (!opts?.passive) {
      this.activeByProject.set(data.projectPath, sessionId)
    }
    return session
  }

  private turnContextFor(sessionId: string, ephemeral: boolean): (() => string | undefined) | undefined {
    const take = this.persistence.takeTurnContext
    return take && !ephemeral ? () => take(sessionId) : undefined
  }

  private botAdditionalDirsFor(
    input: { sessionId: string; projectPath: string; botId?: string },
    fallback?: readonly string[],
  ): (() => string[]) | undefined {
    const resolve = this.persistence.resolveBotAdditionalDirs
    if (resolve) {
      return () => {
        try {
          return resolve(input) ?? []
        } catch (err) {
          log.warn('[SessionManager] bot additional dirs for sid=%s failed:', input.sessionId, err)
          return []
        }
      }
    }
    if (fallback?.length) {
      const fixed = [...fallback]
      return () => fixed
    }
    return undefined
  }

  private resolveBotLaunch(input: { sessionId: string; projectPath: string; botId?: string }): BotLaunch | null {
    if (!this.persistence.resolveBotLaunch) return null
    try {
      return this.persistence.resolveBotLaunch(input)
    } catch (err) {
      log.warn('[SessionManager] bot launch for sid=%s failed:', input.sessionId, err)
      return null
    }
  }

  setSessionRead(sessionId: string, read: boolean): void {
    if (!read && this.persistence.isBotControlledSession?.(sessionId)) return
    const session = this.sessions.get(sessionId)
    if (session) {
      if (read) session.markSeen()
      else session.markUnseen()
      return
    }
    // Resume treats a missing receipt as "history is read" and a null one as unread.
    if (read) this.disposedReceipts.delete(sessionId)
    else this.disposedReceipts.set(sessionId, null)
    try {
      // No live message id: NULL is the legacy read state. `''` stays unread across restart.
      this.persistence.onSeenReceipt?.(sessionId, read ? null : '')
    } catch (err) {
      log.warn('[SessionManager] seen receipt persist failed:', err)
    }
  }

  getSession(sessionId: string): SessionContract | null {
    return this.sessions.get(sessionId) ?? null
  }

  hasAnyStreaming(): boolean {
    for (const s of this.sessions.values()) {
      if (s.isStreaming()) return true
    }
    return false
  }

  streamingSessionIds(): string[] {
    return [...this.sessions.values()].filter((s) => s.isStreaming()).map((s) => s.id)
  }

  /** Sessions between turns whose background work (commands, monitors, subagents) is still running. */
  backgroundSessionIds(): string[] {
    return [...this.sessions.values()].filter((s) => !s.isStreaming() && s.activityStatus() === 'background').map((s) => s.id)
  }

  markAllNeedsRebuild(harnessId?: SessionProvider['harnessId']): void {
    this._markNeedsRebuild((session) => {
      if (harnessId && session.snapshot.harnessId !== harnessId) return false
      return true
    })
  }

  markProjectNeedsRebuild(projectPath: string, harnessId?: SessionProvider['harnessId']): void {
    this._markNeedsRebuild((session) => {
      if (session.projectPath !== projectPath) return false
      if (harnessId && session.snapshot.harnessId !== harnessId) return false
      return true
    })
  }

  markSessionNeedsRebuild(sessionId: string, harnessId?: SessionProvider['harnessId']): void {
    this._markNeedsRebuild((session) => {
      if (session.snapshot.id !== sessionId) return false
      if (harnessId && session.snapshot.harnessId !== harnessId) return false
      return true
    })
  }

  private _markNeedsRebuild(filter: (session: Session) => boolean): void {
    const resolver = this.persistence.resolveProviderConfig
    for (const session of this.sessions.values()) {
      if (!filter(session)) continue
      const provider = getSessionProvider(session.snapshot.providerId)
      if (!provider) continue
      const nextConfig = resolver
        ? resolver(provider, session.snapshot.apiProviderId)
        : provider.config
      try { session.updateProviderConfig(nextConfig) } catch (err) {
        log.debug('[SessionManager] updateProviderConfig failed for sid=%s:', session.id, err)
      }
      try { session.markNeedsRebuild() } catch (err) {
        log.debug('[SessionManager] markNeedsRebuild failed for sid=%s:', session.id, err)
      }
    }
  }

  private readLiveMentionedSession(sessionId: string): Promise<MentionedSessionData | null> {
    const live = this.sessions.get(sessionId)
    if (live && !live.ephemeral && live.snapshot.messages.length > 0) {
      const snap = live.snapshot
      return Promise.resolve({
        sessionId,
        title: snap.title,
        harness: snap.harnessId,
        model: snap.selectedModel,
        branch: snap.gitBranch,
        messageCount: snap.messages.length,
        messages: snap.messages,
      })
    }
    return readDesktopMentionedSession(sessionId)
  }

  private takeDisposedReceipt(sessionId: string): string | null | undefined {
    const receipt = this.disposedReceipts.get(sessionId)
    this.disposedReceipts.delete(sessionId)
    return receipt
  }

  /** Stop a live session's background tasks; a session with no runtime has none. */
  async stopBackgroundTasks(sessionId: string): Promise<void> {
    await this.sessions.get(sessionId)?.stopBackgroundTasks()
  }

  /**
   * Settle released the session from attention. Stop its turn and drop the
   * harness process. The session row stays, so opening it again starts cold.
   */
  async releaseSettledSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (!session) return
    try {
      await session.interrupt()
    } catch (err) {
      log.debug('[SessionManager] settle interrupt failed sid=%s:', sessionId, err)
    }
    try {
      await session.stopBackgroundTasks()
    } catch (err) {
      log.debug('[SessionManager] settle background stop failed sid=%s:', sessionId, err)
    }
    try {
      await this.releaseIdleRuntime(session)
    } catch (err) {
      log.debug('[SessionManager] settle runtime release failed sid=%s:', sessionId, err)
    }
  }

  disposeSession(sessionId: string): Promise<void> {
    // Two overlapping disposals of one id (reset, then a harness switch on
    // send) would each finish by deleting the id, removing the session the
    // caller of the first created under it meanwhile.
    const inFlight = this.disposing.get(sessionId)
    if (inFlight) return inFlight
    const session = this.sessions.get(sessionId)
    if (!session) return Promise.resolve()
    const done = this.teardownSession(sessionId, session).finally(() => this.disposing.delete(sessionId))
    this.disposing.set(sessionId, done)
    return done
  }

  private async teardownSession(sessionId: string, session: Session): Promise<void> {
    const unsub = this.perSessionUnsub.get(sessionId)
    if (unsub) {
      try { unsub() } catch { /* ignore */ }
      this.perSessionUnsub.delete(sessionId)
    }
    await session.dispose()
    notifySessionClosed({ environmentId: 'local', sessionId })
    this.disposedReceipts.set(sessionId, session.seenCompletedMessageId)
    await closeSuperoneMcpHttpSessions(sessionId)
    try {
      const { disposeDeviceAgentSession } = await import('../device-agent')
      disposeDeviceAgentSession(sessionId)
    } catch (err) {
      log.debug('[SessionManager] device agent cleanup failed:', err)
    }
    const projectPath = this.sessionProjects.get(sessionId)
    this.sessions.delete(sessionId)
    this.runtimeReleases.delete(sessionId)
    this.sessionProjects.delete(sessionId)
    this.scopedListeners.delete(sessionId)
    if (projectPath && this.activeByProject.get(projectPath) === sessionId) {
      this.activeByProject.delete(projectPath)
    }
    try {
      this.persistence.onSessionDisposed?.(sessionId)
    } catch (err) {
      log.warn('[SessionManager] onSessionDisposed hook failed:', err)
    }
    try {
      const { unregisterSessionAllApps, isAppStillAuthorizedInProject, unregisterAppTemplates } = await import('../mcp/superone-mcp-server')
      const cleared = unregisterSessionAllApps(sessionId)
      if (cleared.length > 0) {
        const { clearAllowedMedia, getDesktopMiniAppRuntime } = await import('../miniapp/desktop-miniapp-runtime')
        const runtime = getDesktopMiniAppRuntime()
        for (const { projectDir, appId } of cleared) {
          if (!isAppStillAuthorizedInProject(projectDir, appId)) {
            runtime?.hostManager.stopHost(projectDir, appId)
            unregisterAppTemplates(projectDir, appId)
            clearAllowedMedia(appId)
          }
        }
      }
    } catch (err) {
      log.warn('[SessionManager] miniapp tool cleanup failed:', err)
    }
    // unregisterSessionAllApps above emits tools-changed, which re-arms the debounced
    // MCP reload for this (now-disposed) session — cancel it last so it never fires.
    cancelMcpReload(sessionId)
    if (this.sessions.size === 0) this.stopRuntimeReaper()
  }

  async disposeAllSessions(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((sessionId) => this.disposeSession(sessionId)))
  }

  on(sessionId: string, handler: (e: AgentEvent) => void): () => void {
    let set = this.scopedListeners.get(sessionId)
    if (!set) {
      set = new Set()
      this.scopedListeners.set(sessionId, set)
    }
    set.add(handler)
    const session = this.sessions.get(sessionId)
    if (session) {
      for (const e of session.getReplayEvents()) {
        try { handler(e) } catch (err) { log.warn('[SessionManager] replay error:', err) }
      }
    }
    return () => { set!.delete(handler) }
  }

  onAny(handler: (sessionId: string, e: AgentEvent, replay: boolean) => void): () => void {
    this.anyListeners.add(handler)
    for (const [sid, session] of this.sessions) {
      for (const e of session.getReplayEvents()) {
        try { handler(sid, e, true) } catch (err) { log.warn('[SessionManager] any-replay error:', err) }
      }
    }
    return () => { this.anyListeners.delete(handler) }
  }

  onSession(handler: (session: SessionContract) => void): () => void {
    this.sessionListeners.add(handler)
    for (const session of this.sessions.values()) {
      try { handler(session) } catch (err) { log.warn('[SessionManager] onSession replay error:', err) }
    }
    return () => { this.sessionListeners.delete(handler) }
  }

  private registerSession(session: Session, projectPath: string): void {
    this.sessions.set(session.id, session)
    this.sessionProjects.set(session.id, projectPath)
    const unsub = session.on((event, replay) => this.dispatch(session.id, event, replay))
    this.perSessionUnsub.set(session.id, unsub)
    this.startRuntimeReaper()
    for (const cb of this.sessionListeners) {
      try { cb(session) } catch (err) { log.warn('[SessionManager] sessionCreated handler error:', err) }
    }
    for (let views = this.foregroundViews.get(session.id) ?? 0; views > 0; views--) session.setForeground(true)
  }

  isSessionForeground(sessionId: string): boolean {
    return this.foregroundViews.has(sessionId)
  }

  setSessionForeground(sessionId: string, visible: boolean): void {
    const views = Math.max(0, (this.foregroundViews.get(sessionId) ?? 0) + (visible ? 1 : -1))
    if (views > 0) this.foregroundViews.set(sessionId, views)
    else this.foregroundViews.delete(sessionId)
    this.sessions.get(sessionId)?.setForeground(visible)
  }

  async reapIdleRuntimes(now = Date.now()): Promise<void> {
    const activeRuntimeCount = Array.from(this.sessions.values())
      .filter((session) => session.hasActiveRuntime())
      .length
    if (activeRuntimeCount === 0) return

    const timeoutMs = getRuntimeIdleTimeoutMs(activeRuntimeCount)
    await Promise.all(Array.from(this.sessions.values())
      .filter((session) => session.isRuntimeIdle(now, timeoutMs))
      .map((session) => this.releaseSessionRuntime(session, `idle activeRuntimeCount=${activeRuntimeCount} timeoutMs=${timeoutMs}`)))
  }

  /**
   * Stop every quiet runtime signed in with this account now, on screen or not.
   * Called after the account signs in or out: a live agent process keeps
   * refreshing the token it started with and can write it back over the new
   * login in the store it shares with the account's other processes. The next
   * message respawns released runtimes with the current credentials; runtimes
   * that are not idle stay and are logged with the reason.
   */
  async releaseAccountRuntimes(harnessId: HarnessId, accountId: string): Promise<void> {
    const now = Date.now()
    const kept: string[] = []
    const releases: Promise<void>[] = []
    for (const session of this.sessions.values()) {
      if (session.snapshot.harnessId !== harnessId || session.runtimeAccountId() !== accountId) continue
      const blocker = session.runtimeIdleBlocker(now, 0, { includeForeground: true })
      if (blocker) kept.push(`${session.id}(${blocker})`)
      else releases.push(this.releaseSessionRuntime(session, 'credentials changed'))
    }
    log.info(
      '[SessionManager] credentials changed harness=%s account=%s releasing=%d kept=%s',
      harnessId,
      accountId,
      releases.length,
      kept.join(', ') || 'none',
    )
    await Promise.all(releases)
  }

  private releaseIdleRuntime(session: Session): Promise<boolean> {
    return session.releaseRuntime('idle', () => {
      // Only runs if the backend actually stopped, before another send can resume it.
      try {
        this.persistence.onSessionRuntimeReleased?.(session.id)
      } catch (err) {
        log.warn('[SessionManager] onSessionRuntimeReleased hook failed:', err)
      }
      return closeSuperoneMcpHttpSessions(session.id)
    })
  }

  private async releaseSessionRuntime(session: Session, reason: string): Promise<void> {
    if (this.runtimeReleases.has(session.id)) return
    this.runtimeReleases.add(session.id)
    try {
      const released = await this.releaseIdleRuntime(session)
      const message = '[SessionManager] %s runtime sid=%s harness=%s reason=%s'
      const args = [released ? 'released' : 'kept busy', session.id, session.snapshot.harnessId, reason]
      if (released) log.info(message, ...args)
      else log.debug(message, ...args)
    } catch (err) {
      log.debug('[SessionManager] runtime release failed sid=%s:', session.id, err)
    } finally {
      this.runtimeReleases.delete(session.id)
    }
  }

  private startRuntimeReaper(): void {
    if (this.runtimeReaperTimer) return
    this.runtimeReaperTimer = setInterval(() => {
      void this.reapIdleRuntimes()
    }, SESSION_RUNTIME_REAPER_INTERVAL_MS)
    ;(this.runtimeReaperTimer as { unref?: () => void }).unref?.()
  }

  private stopRuntimeReaper(): void {
    if (!this.runtimeReaperTimer) return
    clearInterval(this.runtimeReaperTimer)
    this.runtimeReaperTimer = null
  }

  private dispatch(sessionId: string, event: AgentEvent, replay = false): void {
    const projectPath = this.sessionProjects.get(sessionId)
    const enriched = projectPath && !(event as { projectPath?: string }).projectPath
      ? { ...event, projectPath }
      : event
    const scoped = this.scopedListeners.get(sessionId)
    if (scoped) {
      for (const cb of scoped) {
        try { cb(enriched) } catch (err) { log.warn('[SessionManager] scoped listener error:', err) }
      }
    }
    for (const cb of this.anyListeners) {
      try { cb(sessionId, enriched, replay) } catch (err) { log.warn('[SessionManager] anyListener error:', err) }
    }
  }
}
