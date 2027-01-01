import { setCryptoBackend } from '@superone/relay-client'
import { nodeChannelCrypto } from '@superone/relay-client/node-crypto'
import { installNodeRemoteContent } from './session/remote-content'
import { nodeDefaultApiProviderId } from './session/default-api-provider'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { watchHarnessCatalogStamp } from './session/harness-catalog-watch'
import { compactEnvironmentEvents, EVENT_LOG_RETAIN_WINDOW_MS, readNodeEventStats, scheduleEventLogCompact } from '@superone/runtime/session/event-log-compact'
import { createNodeSessionListNotices } from './session/session-list-notices'
import { nodeSessionListRow } from '@superone/runtime/server/session-list-row'
import { AuthService } from './auth/auth-service'
import { resolveRuntimeConfig, nodePaths, type NodeRuntimeConfig } from './config'
import { openNodeDatabase, type NodeDatabase } from './db/database'
import { loadOrCreateIdentity, type NodeIdentity } from './identity'
import { startNodeServer, type NodeServerHandle } from './server/node-server'
import { NodeTerminalManager } from './terminal/manager'
import { createNodeTerminalTools } from './terminal/agent-tools'
import { createNodeAutomationTools } from './automations/agent-tools'
import { createNodeMiniAppTools } from './miniapp/agent-tools'
import { ProjectRegistry } from './workspace/project-registry'
import { WorkspaceFsService } from '@superone/runtime/workspace/fs-service'
import { WorkspaceGitService } from '@superone/runtime/workspace/git-service'
import { EventLog } from './session/event-log'
import { ControlLeaseService } from './session/control-lease'
import {
  SessionRuntime,
  type TurnRunner,
} from './session/session-runtime'
import { createMultiHarnessRouter } from './session/harness-runners'
import { createProductionTurnRunner } from './session/codex-turn-runner'
import { HarnessManager } from './session/harness-manager'
import { alignManagedHarnesses } from './session/harness-enable'
import { CollaborationService } from './session/collaboration'
import { WorkspaceWatchService } from '@superone/runtime/workspace/watch-service'
import { WorkspaceTailWatchService } from '@superone/runtime/workspace/tail-watch-service'
import { IdempotencyService } from './auth/idempotency'
import { ProviderStore } from './provider/provider-store'
import { createNodeSecretCrypto, isEncryptedSecret } from './provider/secret-crypto'
import {
  startHostActionMcpServer,
  type HostActionMcpServerHandle,
} from './session/host-action-mcp-server'
import { nodeMailboxHost } from './session/collab-mailbox-forward'
import { HOST_ACTION_TOOL_GROUPS, hostActionToolReply } from '@superone/shared/environment'
import { ROUTED_TERMINAL_DEADLINE_MS } from '@superone/runtime/terminal/routed'
import { createMeshMemberLinks } from '@superone/runtime/mesh/member-links'
import { meshTargetMembers, resolveMeshTarget } from '@superone/runtime/mesh/peer-links'
import { createMeshTargetWake } from '@superone/runtime/mesh/target-wake'
import { openPeerArtifacts } from '@superone/runtime/mesh/peer-artifact'
import { clientSessionLabel, meshMemberName, meshStatus } from '@superone/runtime/mesh'
import { cliHostOffers } from './mesh-offers'
import { loadNodeAgentSettings } from '@superone/runtime/settings'
import { getMachineInfo } from '@superone/runtime/machine'
import { memoryActor } from '@superone/shared/interaction-memory'
import {
  AutomationService,
  createAutomationStore,
  type AutomationStore,
} from '@superone/runtime/automations'
import {
  createRemoteWebhookDispatch,
  createRuntimeWebhookSessionSender,
  createWebhookStore,
  isRuntimeWebhookSessionActive,
  NodeWebhookService,
  WebhookSecretStore,
  type WebhookStore,
} from '@superone/runtime/webhooks'
import { createDraftStore, DraftControl } from '@superone/runtime/drafts'
import { ArtifactZoneService } from '@superone/runtime/workspace'
import { withSessionZone } from './session/session-zone-runner'
import { NodeBotToolsReloader, type BotToolsReloadScope } from './session/node-bot-tools'
import { recordNodeRestartResumes, resumeNodeSessionsAfterRestart } from './session/restart-resume'
import { MiniAppRuntime } from '@superone/runtime/miniapp'
import { resolveCliReleaseVersion } from './cli-release-version'
import { resolveCliMiniAppEntryPath, resolveCliMiniAppSharedDtsDir, resolveMiniAppSuperoneHome } from './miniapp-paths'
import {
  createSessionProviderStore,
  type SessionProviderStore,
} from '@superone/runtime/session'

export interface NodeRuntime {
  config: NodeRuntimeConfig
  identity: NodeIdentity
  db: NodeDatabase
  auth: AuthService
  terminals: NodeTerminalManager
  projects: ProjectRegistry
  workspaceFs: WorkspaceFsService
  workspaceGit: WorkspaceGitService
  workspaceWatch: WorkspaceWatchService
  workspaceTailWatch: WorkspaceTailWatchService
  sessions: SessionRuntime
  harnesses: HarnessManager
  events: EventLog
  leases: ControlLeaseService
  collaboration: CollaborationService
  idempotency: IdempotencyService
  providers: ProviderStore
  drafts: DraftControl
  automations: AutomationStore
  automationService: AutomationService
  webhooks: WebhookStore
  webhookSecrets: WebhookSecretStore
  webhookService: NodeWebhookService
  sessionProviders: SessionProviderStore
  miniApps: MiniAppRuntime
  /** Loopback Host Action MCP (browser_snapshot → desktop). Null when disabled. */
  hostActionMcp: HostActionMcpServerHandle | null
  botToolsReloader: NodeBotToolsReloader
  server: NodeServerHandle
  startedAt: number
  stop(): Promise<void>
}

export interface StartNodeRuntimeOptions extends Partial<NodeRuntimeConfig> {
  /** Inject a turn runner (tests / real Codex adapter). Defaults to simulated Codex. */
  turnRunner?: TurnRunner
  /**
   * Enables simulated multi-harness turns (no real Codex binary) and pre-marks
   * the harness catalog ready. Collaboration RPC is always on (node policy).
   */
  simulatedHarness?: boolean
  /**
   * When true (default for tests via simulatedHarness), missing Codex/Claude
   * binaries fall back to the simulated runner. Production leaves this false
   * so turns fail closed without a real harness binary.
   */
  allowSimulatedTurnFallback?: boolean
}

export async function startNodeRuntime(partial: StartNodeRuntimeOptions = {}): Promise<NodeRuntime> {
  // Same OpenSSL channel backend the desktop installs with its phone link. Not at import time.
  setCryptoBackend(nodeChannelCrypto())
  installNodeRemoteContent()
  const config = resolveRuntimeConfig(partial)
  const paths = nodePaths(config.nodeHome)
  const identity = loadOrCreateIdentity(config.nodeHome, config.label)
  // Warm the descriptor's machine facts so the first handshake does not wait on the probes.
  void getMachineInfo()
  const db = openNodeDatabase(paths.stateDb)
  const auth = new AuthService(db, identity)
  const terminals = new NodeTerminalManager(db)
  const projects = new ProjectRegistry(db)
  const workspaceFs = new WorkspaceFsService(projects)
  const workspaceGit = new WorkspaceGitService(projects)
  const workspaceWatch = new WorkspaceWatchService(projects)
  const workspaceTailWatch = new WorkspaceTailWatchService(projects, workspaceFs)
  const events = new EventLog(db, identity.environmentId)
  const leases = new ControlLeaseService(db)
  terminals.bindLeases(identity.environmentId, leases)
  const harnesses = new HarnessManager(db)
  const simulatedHarness = partial.simulatedHarness === true
  // Contract/CI tests: in-memory readiness overlay only (never persisted).
  // Production leaves the durable catalog disabled until real enable/probe paths succeed.
  if (simulatedHarness) {
    harnesses.enableSimulatedOverlay()
  }

  const allowSimulatedTurnFallback =
    partial.allowSimulatedTurnFallback ?? simulatedHarness

  const providers = new ProviderStore(db, paths.providerSecretsKey)

  // Host Action MCP must call sessions.requestHostAction; collab tools call
  // CollaborationService in-process (late-bound — created after sessions).
  let sessionsRef: SessionRuntime | null = null
  let collaborationRef: CollaborationService | null = null
  let botToolsReloaderRef: NodeBotToolsReloader | null = null
  let webhookServiceRef: NodeWebhookService | null = null

  const automations = createAutomationStore(db, (projectId) => projects.get(projectId)?.path ?? null)

  let miniAppVersion = '0.0.0'
  try {
    miniAppVersion = resolveCliReleaseVersion()
  } catch {
    miniAppVersion = process.env.SUPERONE_CLI_VERSION?.trim() || '0.0.0'
  }
  const miniApps = new MiniAppRuntime({
    environmentId: identity.environmentId,
    superoneHome: resolveMiniAppSuperoneHome(config.nodeHome),
    version: miniAppVersion,
    resolveProjectDir: (projectId) => projects.get(projectId)?.path ?? null,
    listProjectDirs: () => projects.list().map((project) => project.path),
    sharedDtsDir: resolveCliMiniAppSharedDtsDir(),
    hostManager: {
      entryModulePath: resolveCliMiniAppEntryPath(),
    },
    onToolInterceptSubmit: (sessionId, callId, userInput) => {
      if (!sessionsRef) throw new Error('session runtime not ready')
      sessionsRef.submitMiniAppToolIntercept(sessionId, callId, userInput)
    },
    onToolInterceptCancel: (sessionId, callId, reason) => {
      if (!sessionsRef) throw new Error('session runtime not ready')
      sessionsRef.cancelMiniAppToolIntercept(sessionId, callId, reason)
    },
  })
  const miniAppTools = createNodeMiniAppTools({
    runtime: miniApps,
    resolveProjectId: (sessionId) => sessionsRef?.get(sessionId)?.projectId ?? null,
    confirmToolCall: (input) => {
      if (!sessionsRef) return Promise.resolve({ action: 'cancel' })
      return sessionsRef.requestMiniAppToolConfirm(input.sessionId, input)
    },
    awaitToolIntercept: (input) => {
      if (!sessionsRef) return Promise.resolve({ status: 'cancelled', reason: 'session runtime not ready' })
      return sessionsRef.awaitMiniAppToolIntercept(input)
    },
    dispatchControllerAction: async ({ sessionId, toolName, args, signal }) => {
      const sessions = sessionsRef
      if (!sessions || !sessions.get(sessionId)?.controllerClientSessionId) {
        return { ok: false, note: 'No desktop UI attached; tools remain callable.' }
      }
      try {
        const res = await sessions.requestHostAction({
          sessionId,
          toolName,
          toolGroup: HOST_ACTION_TOOL_GROUPS.superone,
          args,
          replayPolicy: 'unsafe',
          signal,
        })
        return { ok: res.state === 'succeeded' }
      } catch {
        return { ok: false, note: 'Controller UI action unavailable.' }
      }
    },
  })
  const automationTools = createNodeAutomationTools({
    store: automations,
    session: (sessionId) => sessionsRef?.get(sessionId) ?? null,
    projectPath: (projectId) => projects.get(projectId)?.path ?? null,
    confirm: (sessionId, request) => {
      if (!sessionsRef) return Promise.reject(new Error('session runtime not ready'))
      return sessionsRef.requestAutomationConfirm(sessionId, request)
    },
  })

  const meshTargetsEnabled = () => loadNodeAgentSettings(paths.configJson).experimentalMeshEnabled === true && meshStatus(config.nodeHome).inMesh
  // This node's own links to other members: where a call for another environment goes out, and how a member is asked to connect.
  const memberLinks = createMeshMemberLinks({
    nodeHome: config.nodeHome,
    enabled: () => loadNodeAgentSettings(paths.configJson).experimentalMeshEnabled === true,
    offered: cliHostOffers,
  })

  const meshTargetWake = createMeshTargetWake({ nodeHome: config.nodeHome, link: (environmentId) => memberLinks.link(environmentId) })

  // terminal_* run on this node's PTYs; the terminal prompt is a permission on the session.
  const terminalTools = createNodeTerminalTools({
    terminals,
    db,
    syncRoot: paths.syncRoot,
    hostEnvironmentId: identity.environmentId,
    session: (sessionId) => sessionsRef?.get(sessionId) ?? null,
    projectPath: (projectId) => projects.get(projectId)?.path ?? null,
    memberName: (environmentId) => meshMemberName(config.nodeHome, environmentId),
    confirm: (sessionId, request) => {
      if (!sessionsRef) return Promise.reject(new Error('session runtime not ready'))
      return sessionsRef.requestTerminalCommandConfirm(sessionId, request)
    },
    // The member asks this session's controller before each command (`invocation.raiseInteraction`).
    routeToMember: ({ sessionId, toolName, args, signal }) => {
      const sessions = sessionsRef
      if (!sessions || !meshTargetsEnabled()) return null
      return sessions.requestHostAction({ sessionId, toolName, toolGroup: HOST_ACTION_TOOL_GROUPS.superone, args, deadlineMs: ROUTED_TERMINAL_DEADLINE_MS, replayPolicy: 'unsafe', ...(signal ? { signal } : {}) })
        .then(hostActionToolReply, (error: unknown) => ({ content: [{ type: 'text' as const, text: `[Error] ${error instanceof Error ? error.message : String(error)}` }], isError: true }))
    },
  })

  const hostActionMcp = await startHostActionMcpServer({
    requestHostAction: (input) => {
      if (!sessionsRef) {
        return Promise.reject(
          Object.assign(new Error('session runtime not ready'), { code: 'failed_precondition' }),
        )
      }
      return sessionsRef.requestHostAction(input)
    },
    resolveActor: (sessionId) => {
      const session = sessionsRef?.get(sessionId)
      return session ? memoryActor(session.harnessId, session.model) : undefined
    },
    resolveHarnessId: (sessionId) => sessionsRef?.get(sessionId)?.harnessId,
    nodeHome: config.nodeHome,
    useLocalHostTools: (sessionId) => !sessionsRef?.get(sessionId)?.controllerClientSessionId,
    mesh: () => {
      if (loadNodeAgentSettings(paths.configJson).experimentalMeshEnabled !== true) return undefined
      const status = meshStatus(config.nodeHome)
      if (!status.inMesh || !status.members) return undefined
      return {
        hostOffers: cliHostOffers(),
        members: meshTargetMembers(config.nodeHome, identity.publicKeyFingerprint)
          .map((member) => ({ id: member.id, offers: member.offers, grantsHost: member.grantsCaller.length > 0, grantsCaller: member.grantsCaller })),
      }
    },
    externalMailbox: (sessionId) => {
      const session = sessionsRef?.get(sessionId)
      if (session?.mailboxHost) return 'host'
      return session?.externalParent ? 'parent' : session?.externalLinks?.length ? 'link' : null
    },
    // The controlling desktop launches on other machines for a session here and keeps its mailbox.
    mailboxHost: nodeMailboxHost({
      environmentId: identity.environmentId,
      meshEnabled: meshTargetsEnabled,
      session: (sessionId) => sessionsRef?.get(sessionId),
      hasChannels: (sessionId) => collaborationRef?.hasChannels(sessionId) ?? false,
      hasPeer: (sessionId, peerSessionId) => collaborationRef?.hasPeer(sessionId, peerSessionId) ?? false,
      hasLaunch: (sessionId, launchId) => collaborationRef?.hasLaunch(sessionId, launchId) ?? false,
      isSpawnChild: (sessionId) => collaborationRef?.isSpawnChild(sessionId) ?? true,
      setMailboxHost: (sessionId, host) => sessionsRef?.setMailboxHost(sessionId, host),
    }),
    terminal: terminalTools,
    automation: automationTools,
    miniApp: miniAppTools,
    resolveBotOwner: (sessionId) => sessionsRef?.get(sessionId)?.botOwner,
    botWork: (sessionId, args) => {
      if (!collaborationRef) throw Object.assign(new Error('collab not ready'), { code: 'failed_precondition' })
      return collaborationRef.answerBotWork(sessionId, args)
    },
    botToolsReload: async (sessionId, args) => {
      if (!botToolsReloaderRef) {
        return { ok: false, status: 'failed', mode: 'unsupported', added: [], removed: [], servers: [], skills: [], apps: [], cliTools: [], error: 'Bot tools reloader not ready' }
      }
      return botToolsReloaderRef.reloadForSession(sessionId, {
        scope: args.scope as BotToolsReloadScope | undefined,
        continueWith: typeof args.continueWith === 'string' ? args.continueWith : undefined,
        midTurn: true,
      })
    },
    collab: {
      suggestTask: (sessionId, args) => {
        if (!collaborationRef) throw Object.assign(new Error('collab not ready'), { code: 'failed_precondition' })
        return collaborationRef.suggestTask(sessionId, args)
      },
      listAgents: () => {
        if (!collaborationRef) throw Object.assign(new Error('collab not ready'), { code: 'failed_precondition' })
        return collaborationRef.discoverProfiles()
      },
      request: async (sessionId, args, signal) => {
        if (!collaborationRef) throw Object.assign(new Error('collab not ready'), { code: 'failed_precondition' })
        const a = (args && typeof args === 'object' ? args : {}) as {
          launches?: Array<{
            launchId?: string
            agentId: string
            name: string
            role: string
            config?: Record<string, unknown>
          }>
        }
        return collaborationRef.request({
          parentSessionId: sessionId,
          launches: Array.isArray(a.launches) ? a.launches : [],
          requireUserConfirm: true,
          signal,
        })
      },
      start: async (sessionId, args) => {
        if (!collaborationRef) throw Object.assign(new Error('collab not ready'), { code: 'failed_precondition' })
        const a = (args && typeof args === 'object' ? args : {}) as { launchId?: unknown; task?: unknown }
        return collaborationRef.start({
          callerSessionId: sessionId,
          launchId: typeof a.launchId === 'string' ? a.launchId : '',
          task: typeof a.task === 'string' ? a.task : undefined,
        })
      },
      send: async (sessionId, args) => {
        if (!collaborationRef) throw Object.assign(new Error('collab not ready'), { code: 'failed_precondition' })
        const a = (args && typeof args === 'object' ? args : {}) as {
          to?: string
          content?: string
          clientMessageId?: string
          urgent?: unknown
        }
        return collaborationRef.send({
          sessionId,
          to: typeof a.to === 'string' ? a.to : undefined,
          content: String(a.content ?? ''),
          clientMessageId: typeof a.clientMessageId === 'string' ? a.clientMessageId : undefined,
          urgent: a.urgent === true,
        })
      },
      retrieve: async (sessionId, args) => {
        if (!collaborationRef) throw Object.assign(new Error('collab not ready'), { code: 'failed_precondition' })
        const a = (args && typeof args === 'object' ? args : {}) as { from?: unknown }
        return collaborationRef.retrieve({
          sessionId,
          from: Array.isArray(a.from) ? a.from.filter((id): id is string => typeof id === 'string') : undefined,
        })
      },
      detach: async (sessionId, args) => {
        if (!collaborationRef) throw Object.assign(new Error('collab not ready'), { code: 'failed_precondition' })
        const a = (args && typeof args === 'object' ? args : {}) as { sessionId?: unknown }
        return collaborationRef.detach({ sessionId, childSessionId: typeof a.sessionId === 'string' ? a.sessionId : '' })
      },
    },
  })

  const turnRunner = withSessionZone(
    partial.turnRunner ??
    (simulatedHarness
      ? createMultiHarnessRouter('codex')
      : createProductionTurnRunner({
          environmentId: identity.environmentId,
          nodeHome: paths.nodeHome,
          harnesses,
          resolveProjectPath: (projectId) => projects.get(projectId)?.path ?? null,
          allowSimulatedFallback: allowSimulatedTurnFallback,
          providers,
          experimentalClaudeOpenAiChatEnabled: () =>
            loadNodeAgentSettings(paths.configJson).experimentalClaudeOpenAiChatEnabled,
          askUserQuestionPreviewFormat: () =>
            loadNodeAgentSettings(paths.configJson).claude.askUserQuestionPreviewFormat,
          // Claude: in-process SDK MCP (same core tools as HTTP).
          createHostActionClaudeMcp: (sessionId) => hostActionMcp.createClaudeSdkMcp(sessionId),
          // Codex / ACP / OpenCode: loopback HTTP with per-session HMAC.
          getCodexHostActionMcp: (sessionId) => hostActionMcp.getCodexMcpConfig(sessionId),
          getAcpHostActionMcp: (sessionId) => hostActionMcp.getHttpConfig(sessionId),
          getOpenCodeHostActionMcp: (sessionId) => {
            const cfg = hostActionMcp.getHttpConfig(sessionId)
            return { url: cfg.url, headers: cfg.headers }
          },
          resolveBotTools: (sessionId) => botToolsReloaderRef?.resolveBotToolsForSession(sessionId) ?? null,
          getSessionHarness: (sessionId) => sessionsRef?.get(sessionId)?.harnessId,
        })),
    paths.syncRoot,
  )

  const sessions = new SessionRuntime(
    db,
    events,
    leases,
    identity.environmentId,
    turnRunner,
    {
      defaultApiProviderId: (harness) => nodeDefaultApiProviderId(harness, providers.listBindings(), paths.nodeHome),
      controllerLabel: (clientSessionId) => clientSessionLabel(auth, config.nodeHome, clientSessionId),
      terminalTabsGate: terminalTools.gate,
      routedTerminalGate: terminalTools.routedGate,
      automationGate: automationTools.gate,
      projectPath: (projectId) => projects.get(projectId)?.path ?? null,
      projectRepoIdentity: (projectId) => projects.get(projectId)?.repoIdentity ?? null,
      peers: openPeerArtifacts(config.nodeHome),
      meshTargets: {
        sessionHostId: identity.environmentId,
        enabled: meshTargetsEnabled,
        // A member reaches this node over its pairing (bound with `mesh.bind`) or a mesh channel it opens when asked to.
        resolve: (member) => resolveMeshTarget({
          nodeHome: config.nodeHome,
          selfKey: identity.publicKeyFingerprint,
          member,
          auth,
          connected: (clientSessionId) => sessionsRef?.hostActionConsumerConnected(clientSessionId) === true,
          // Asked over this node's own links: it holds one to every member it holds a capability from, and one
          // to the member that passed a capability on to it.
          wake: meshTargetWake,
        }),
        members: () => meshTargetMembers(config.nodeHome, identity.publicKeyFingerprint),
      },
    },
  )
  sessionsRef = sessions
  leases.onChange((resource, lease) => {
    if ('sessionId' in resource && resource.environmentId === identity.environmentId) sessions.publishControlHolder(resource.sessionId, lease)
  })
  const botToolsReloader = new NodeBotToolsReloader({
    sessions,
    runner: turnRunner,
    miniApps,
  })
  botToolsReloaderRef = botToolsReloader
  const sessionListNotices = createNodeSessionListNotices({
    environmentId: identity.environmentId,
    listSessions: () => sessions.list(),
    listScheduledSends: () => sessions.scheduledSends.list(),
    getSession: (sessionId) => sessions.get(sessionId),
    listRow: (session) => nodeSessionListRow(session, sessions.messageCount(session.sessionId)),
    isBackground: (sessionId) => sessions.isBackground(sessionId),
    projectPath: (projectId) => projects.get(projectId)?.path ?? null,
  })
  const stopSessionListNotices = sessions.onEventsAppended((envelope) => {
    sessionListNotices.onSessionEvent(envelope)
    sessions.scheduledSends.observe(envelope)
    botToolsReloader.observeEvent(envelope)
    webhookServiceRef?.observeSessionEvent(envelope)
  })
  const sessionProviders = createSessionProviderStore(db)
  const collaboration = new CollaborationService({
    db,
    events,
    environmentId: identity.environmentId,
    sessions,
    harnesses,
    providers,
    projects,
    workspaceGit,
    sessionProviders,
    defaultLaunchPreapprovalEnabled: () =>
      loadNodeAgentSettings(paths.configJson).defaultLaunchPreapprovalEnabled,
    experimentalClaudeOpenAiChatEnabled: () =>
      loadNodeAgentSettings(paths.configJson).experimentalClaudeOpenAiChatEnabled,
    agentSettings: () => loadNodeAgentSettings(paths.configJson),
    onMailboxChanged: sessionListNotices.collaborationMailboxChanged,
  })
  collaborationRef = collaboration
  collaboration.rehydrateSystemPrompts()
  const idempotency = new IdempotencyService(db)
  const startedAt = Date.now()

  const drafts = new DraftControl(createDraftStore(db))
  const artifacts = new ArtifactZoneService(paths.syncRoot)
  let webhooksRef: ReturnType<typeof createWebhookStore> | null = null
  const automationService = new AutomationService({
    store: automations,
    sessions,
    resolveProjectPath: (projectId) => projects.get(projectId)?.path ?? null,
    onWebhookSessionCreated: (input, sessionId) => {
      if (input.sessionKey) {
        webhooksRef?.bindSession(input.webhookId, input.sessionKey, sessionId)
      }
    },
    pollIntervalMs: simulatedHarness ? 200 : undefined,
    turnTimeoutMs: simulatedHarness ? 15_000 : undefined,
  })
  automationService.start()

  const webhookSecretCrypto = createNodeSecretCrypto(paths.providerSecretsKey)
  const webhookSecrets = new WebhookSecretStore(() => paths.webhookSecretsJson, {
    isAvailable: () => true,
    encrypt: (plain) => webhookSecretCrypto.encrypt(plain),
    decrypt: (stored) => webhookSecretCrypto.decrypt(stored),
    isEncrypted: isEncryptedSecret,
  })
  const webhooks = createWebhookStore(db, {
    resolveProjectPath: (projectId) => projects.get(projectId)?.path ?? null,
    webhooksDir: paths.webhooksDir,
    isSessionActive: (sessionId) => isRuntimeWebhookSessionActive(sessions, sessionId),
    onDeleteSecret: (webhookId, name) => webhookSecrets.delete(webhookId, name),
    onDeleteAllSecrets: (webhookId) => webhookSecrets.deleteAllForWebhook(webhookId),
  })
  webhooksRef = webhooks
  const workerScriptPath = join(dirname(fileURLToPath(import.meta.url)), 'webhook-worker.mjs')
  const webhookService = new NodeWebhookService({
    store: webhooks,
    secrets: webhookSecrets,
    automations,
    triggerAutomation: (input) => automationService.triggerFromWebhook(input),
    sessionSender: createRuntimeWebhookSessionSender(sessions, {
      onError: (sessionId, err) => console.warn(`[node-webhook] deferred session delivery failed for ${sessionId}:`, err),
    }),
    isSessionActive: (sessionId) => isRuntimeWebhookSessionActive(sessions, sessionId),
    selfEnvironmentId: () => identity.environmentId,
    remoteDispatch: createRemoteWebhookDispatch(async (environmentId) => {
      const link = await memberLinks.link(environmentId)
      return link?.client ?? null
    }),
    workerScriptPath,
  })
  webhookServiceRef = webhookService

  const server = await startNodeServer({
    identity,
    auth,
    terminals,
    projects,
    workspaceFs,
    workspaceGit,
    workspaceWatch,
    workspaceTailWatch,
    sessions,
    harnesses,
    leases,
    events,
    collaboration,
    idempotency,
    providers,
    settingsConfigPath: paths.configJson,
    drafts,
    artifacts,
    automations,
    automationService,
    webhooks,
    webhookSecrets,
    webhookService,
    sessionProviders,
    bindHost: config.bindHost,
    bindPort: config.bindPort,
    memberLinks,
    startedAt,
    simulatedHarness,
    topicNotices: sessionListNotices.topicNotices,
    botToolsReloader,
    miniApps,
  })

  sessions.scheduledSends.start(sessionListNotices.scheduledSendChanged, simulatedHarness ? 200 : undefined)
  void resumeNodeSessionsAfterRestart(paths.nodeHome, sessions)

  const stopEventCompact = scheduleEventLogCompact({
    filePath: paths.stateDb,
    stats: () => readNodeEventStats(db),
    compact: () => {
      const result = compactEnvironmentEvents(db, { retainWindowMs: EVENT_LOG_RETAIN_WINDOW_MS })
      events.syncAfterCompact()
      return result
    },
    onCompacted: (result) => console.log(`[node] compacted event log removed=${result.removedRows} freed=${result.freedBytes} floor=${result.floor}`),
    onError: (err) => console.warn(`[node] event log compact failed: ${err instanceof Error ? err.message : String(err)}`),
  })

  const catalogWatch = watchHarnessCatalogStamp({
    nodeHome: config.nodeHome,
    environmentId: identity.environmentId,
    readIds: () => harnesses.readySessionHarnessIds(),
    append: (input) => {
      events.append(input)
    },
  })

  // Not awaited: a download can take minutes, and sessions keep the installed runtime meanwhile.
  if (!simulatedHarness) {
    void alignManagedHarnesses(harnesses, providers).catch((err: unknown) => {
      console.warn(`[harness] align failed: ${err instanceof Error ? err.message : String(err)}`)
    })
  }

  writeFileSync(
    paths.runtimeJson,
    JSON.stringify(
      {
        environmentId: identity.environmentId,
        nodePublicKeyFingerprint: identity.publicKeyFingerprint,
        bindHost: config.bindHost,
        bindPort: config.bindPort,
        url: server.url,
        pid: process.pid,
        startedAt,
      },
      null,
      2,
    ),
    'utf8',
  )

  return {
    config,
    identity,
    db,
    auth,
    terminals,
    projects,
    workspaceFs,
    workspaceGit,
    workspaceWatch,
    workspaceTailWatch,
    sessions,
    harnesses,
    events,
    leases,
    collaboration,
    idempotency,
    providers,
    drafts,
    automations,
    automationService,
    webhooks,
    webhookSecrets,
    webhookService,
    sessionProviders,
    miniApps,
    hostActionMcp,
    botToolsReloader,
    server,
    startedAt,
    async stop() {
      // First: while turns still run, an announced upgrade records them.
      recordNodeRestartResumes(paths.nodeHome, sessions)
      sessions.scheduledSends.stop()
      stopSessionListNotices()
      sessionListNotices.close()
      catalogWatch.close()
      stopEventCompact()
      // 1) Refuse new turns immediately (even while sockets still open).
      // 2) Stop accepting new RPC connections.
      // 3) Drain in-flight turns (Codex SIGTERM→SIGKILL) before closing DB.
      automationService.stop()
      collaboration.dispose()
      const disposePromise = sessions.dispose()
      await server.close()
      webhookService.dispose()
      await disposePromise
      await hostActionMcp.stop().catch(() => {})
      miniApps.hostManager.stopAll()
      miniApps.stateStore.closeAll()
      workspaceWatch.closeAll()
      workspaceTailWatch.closeAll()
      terminals.killAll()
      db.close()
    },
  }
}

export function createLocalPairingToken(nodeHome?: string): {
  token: string
  expiresAt: number
  environmentId: string
} {
  const config = resolveRuntimeConfig({ nodeHome })
  const paths = nodePaths(config.nodeHome)
  const identity = loadOrCreateIdentity(config.nodeHome)
  const db = openNodeDatabase(paths.stateDb)
  try {
    const auth = new AuthService(db, identity)
    const pair = auth.createPairingToken()
    return {
      token: pair.token,
      expiresAt: pair.expiresAt,
      environmentId: identity.environmentId,
    }
  } finally {
    db.close()
  }
}

export function readRuntimeStatus(nodeHome?: string): Record<string, unknown> | null {
  const paths = nodePaths(resolveRuntimeConfig({ nodeHome }).nodeHome)
  if (!existsSync(paths.runtimeJson)) return null
  try {
    return JSON.parse(readFileSync(paths.runtimeJson, 'utf8')) as Record<string, unknown>
  } catch {
    return null
  }
}
