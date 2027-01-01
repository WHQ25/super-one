import type { ImageAttachment, SessionAgentProfile } from './agent-types'
import type { BotConfirmEnvironmentOption, BotMessageReaction, BotSessionListEntry, BotSpec, BotSummary, DeletedBotSummary } from './bot'
import type {
  BotHomeAttachmentInput,
  BotHomeAttachmentRef,
  BotHomeCancelInput,
  BotHomeCancelResult,
  BotHomeId,
  BotHomeMarkReadInput,
  BotHomeOpenResult,
  BotHomeReadInput,
  BotHomeReadPage,
  BotHomeReplyInput,
  BotHomeReplyResult,
  BotHomeSendInput,
  BotHomeSendResult,
  BotHomeStageAttachmentInput,
  BotHomeSubscribeInput,
  BotHomeSubscribeResult,
  BotHomeSuggestionLaunchInput,
  BotHomeSuggestionLaunchResult,
} from './bot-home'
import type {
  BotBehaviorDryRunResult,
  BotBehaviorMode,
  BotBehaviorTestResult,
  BotBehaviorViewRef,
  BotBehaviorsSummary,
  BotBehaviorsView,
  BotImportProgramEntry,
  BotPipelineEventType,
  BotPipelineManifest,
  BotRuntimeCapabilityView,
} from './bot-program'
import type { RoomMessage, RoomPostOptions, RoomSummary } from './bot-rooms'

/** Desktop UI only: these channels are not agent tools or node RPC. */
export const BOT_CHANNELS = {
  list: 'bots:list',
  agentProfiles: 'bots:agent-profiles',
  create: 'bots:create',
  openHome: 'bots:open-home',
  rotateHome: 'bots:rotate-home',
  homeOpen: 'bots:home-open',
  homeRead: 'bots:home-read',
  homeAttachment: 'bots:home-attachment',
  homeSubscribe: 'bots:home-subscribe',
  homeSend: 'bots:home-send',
  homeStageAttachment: 'bots:home-stage-attachment',
  homeLaunchSuggestion: 'bots:home-launch-suggestion',
  homeReply: 'bots:home-reply',
  homeMarkRead: 'bots:home-mark-read',
  homeCancel: 'bots:home-cancel',
  homeChanged: 'bots:home-changed',
  runtimes: 'bots:runtimes',
  behaviors: 'bots:behaviors',
  behaviorsSummary: 'bots:behaviors-summary',
  savePipeline: 'bots:save-pipeline',
  toggleBehaviorNode: 'bots:toggle-behavior-node',
  runBehaviorTests: 'bots:run-behavior-tests',
  dryRunBehavior: 'bots:dry-run-behavior',
  clearBehaviorLogs: 'bots:clear-behavior-logs',
  setBehaviorMode: 'bots:set-behavior-mode',
  commitBehaviors: 'bots:commit-behaviors',
  deployBehaviors: 'bots:deploy-behaviors',
  rollbackBehaviors: 'bots:rollback-behaviors',
  rebaseBehaviors: 'bots:rebase-behaviors',
  update: 'bots:update',
  delete: 'bots:delete',
  deleted: 'bots:deleted',
  restore: 'bots:restore',
  purge: 'bots:purge',
  setPaused: 'bots:set-paused',
  access: 'bots:access',
  setAccess: 'bots:set-access',
  accessDevices: 'bots:access-devices',
  files: 'bots:files',
  readFile: 'bots:read-file',
  writeFile: 'bots:write-file',
  routines: 'bots:routines',
  sessions: 'bots:sessions',
  sessionPage: 'bots:session-page',
  checkouts: 'bots:checkouts',
  tools: 'bots:tools',
  reloadTools: 'bots:reload-tools',
  removeTool: 'bots:remove-tool',
  toggleMcpServer: 'bots:toggle-mcp-server',
  deleteSecret: 'bots:delete-secret',
  rooms: 'bots:rooms',
  createRoom: 'bots:create-room',
  updateRoom: 'bots:update-room',
  deleteRoom: 'bots:delete-room',
  roomMessages: 'bots:room-messages',
  postRoomMessage: 'bots:post-room-message',
  stopRoom: 'bots:stop-room',
  markRoomRead: 'bots:mark-room-read',
  exportBot: 'bots:export',
  importPreview: 'bots:import-preview',
  importBot: 'bots:import',
  importCancel: 'bots:import-cancel',
  startSandbox: 'bots:start-sandbox',
  stopSandbox: 'bots:stop-sandbox',
  searchMessages: 'bots:search-messages',
  reactions: 'bots:reactions',
  toggleReaction: 'bots:toggle-reaction',
  reactionsChanged: 'bots:reactions-changed',
  forwardToBot: 'bots:forward-to-bot',
  takeOverWorkSession: 'bots:take-over-work-session',
  handbackWorkSession: 'bots:handback-work-session',
  startVoiceSession: 'bots:start-voice-session',
  gitOrigin: 'bots:git-origin',
  /** main → renderer: a room's log or state changed (payload: roomId). */
  roomsChanged: 'bots:rooms-changed',
  setRoutineEnabled: 'bots:set-routine-enabled',
  /** main → renderer: some bot's row changed; re-read the list. */
  changed: 'bots:changed',
} as const

export interface BotHomeThreadRef {
  botId: string
  homeId?: BotHomeId
  sessionId: string
  projectPath: string
}

export interface BotVoiceSessionRef {
  botId: string
  sessionId: string
  projectPath: string
  homeSessionId: string
}

export type BotFileRef =
  | { kind: 'soul' }
  | { kind: 'user' }
  | { kind: 'machine' }
  | { kind: 'note'; path: string }
  | { kind: 'program'; path: string }

export interface BotMemoryNoteView {
  /** Under `memory/`, `/`-separated. */
  path: string
  title: string
  description: string
  deprecated: boolean
  /** False when the note has no usable frontmatter; the index lists it by file name. */
  parsed: boolean
}

export interface BotFilesView {
  homePath: string
  soulPath: string
  userPath: string
  machinePath: string
  notes: BotMemoryNoteView[]
  /** Site, app and repository folders. */
  groups: Array<{ path: string; notes: BotMemoryNoteView[] }>
}

export interface BotRoutineView {
  id: string
  name: string
  scheduleSummary: string
  runTarget: 'isolated' | 'home'
  enabled: boolean
  lastRunStatus?: string
  lastRunAt?: string
  nextRunAt?: string
  failureCount?: number
}

export type BotToolKind = 'mcp' | 'skill' | 'miniapp' | 'cli'

export interface BotToolServerView {
  name: string
  type: 'stdio' | 'http' | 'sse'
  disabled: boolean
  status?: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled' | 'missing-secret'
  error?: string
  tools?: string[]
  missingSecrets?: string[]
}

export interface BotSecretSummary {
  name: string
  label: string
  description?: string
  updatedAt: number
}

export interface BotToolsView {
  support: 'any-cwd' | 'home-only' | 'none'
  servers: BotToolServerView[]
  skills: string[]
  apps: string[]
  cliTools?: string[]
  secrets?: BotSecretSummary[]
}

export interface BotSessionDebugRow {
  sessionId: string
  projectPath: string
  title: string
  providerId: string
  role: string
  updatedAt: string
}

export interface BotSessionPageQuery {
  botId: string
  role?: 'home' | 'work' | 'all'
  settled: boolean
  limit: number
  offset: number
  parentSessionId?: string
}

export interface BotSessionPageResult {
  sessions: BotSessionListEntry[]
  total: number
  hasMore: boolean
}

export interface BotManagementAPI {
  list(): Promise<BotSummary[]>
  sessions?(botId: string): Promise<BotSessionDebugRow[]>
  sessionPage?(query: BotSessionPageQuery): Promise<BotSessionPageResult>
  agentProfiles?(): Promise<SessionAgentProfile[]>
  create?(input: { spec: BotSpec }): Promise<BotSummary>
  openHome(botId: string): Promise<BotHomeThreadRef>
  rotateHome(botId: string): Promise<BotHomeThreadRef>
  homeOpen?(botId: string): Promise<BotHomeOpenResult>
  homeAttachment?(input: BotHomeAttachmentInput): Promise<ImageAttachment>
  homeRead?(input: BotHomeReadInput): Promise<BotHomeReadPage>
  homeSubscribe?(input: BotHomeSubscribeInput): Promise<BotHomeSubscribeResult>
  homeSend?(input: BotHomeSendInput): Promise<BotHomeSendResult>
  homeStageAttachment?(input: BotHomeStageAttachmentInput): Promise<BotHomeAttachmentRef>
  homeLaunchSuggestion?(input: BotHomeSuggestionLaunchInput): Promise<BotHomeSuggestionLaunchResult>
  homeReply?(input: BotHomeReplyInput): Promise<BotHomeReplyResult>
  homeMarkRead?(input: BotHomeMarkReadInput): Promise<void>
  homeCancel?(input: BotHomeCancelInput): Promise<BotHomeCancelResult>
  onHomeChanged?(listener: (botId: string) => void): () => void
  runtimes?(botId: string): Promise<BotRuntimeCapabilityView[]>
  behaviors?(botId: string, ref?: BotBehaviorViewRef): Promise<BotBehaviorsView>
  behaviorsSummary?(botId: string): Promise<BotBehaviorsSummary>
  savePipeline?(botId: string, pipeline: BotPipelineManifest): Promise<BotBehaviorsView>
  toggleBehaviorNode?(botId: string, eventType: BotPipelineEventType, behaviorId: string, enabled: boolean): Promise<BotBehaviorsView>
  runBehaviorTests?(botId: string, scope: 'behaviors' | 'actions', file?: string): Promise<BotBehaviorTestResult>
  dryRunBehavior?(botId: string, input: { scope: 'behaviors' | 'actions'; file: string; event?: unknown }): Promise<BotBehaviorDryRunResult>
  clearBehaviorLogs?(botId: string, behaviorFile?: string): Promise<void>
  setBehaviorMode?(botId: string, mode: BotBehaviorMode): Promise<BotBehaviorsView>
  commitBehaviors?(botId: string, message?: string): Promise<BotBehaviorsView>
  deployBehaviors?(botId: string, message?: string): Promise<BotBehaviorsView>
  rollbackBehaviors?(botId: string, commitHash: string): Promise<BotBehaviorsView>
  rebaseBehaviors?(botId: string): Promise<{ started: boolean; sessionId?: string; message?: string }>
  /** A definition the user edited on the Bots page; the page is the confirmation. */
  update(input: { id: string; spec: BotSpec }): Promise<BotSummary>
  /** The bot's home is archived, to restore it later, unless `deleteData` deletes it for good. */
  delete(botId: string, options?: { deleteData?: boolean }): Promise<void>
  /** Deleted bots that can still be restored or deleted for good, newest deletion first. */
  deleted(): Promise<DeletedBotSummary[]>
  /** Back in the bot list with its soul, memory and tools, and a new Home Thread. */
  restore(botId: string): Promise<BotSummary>
  /** Delete a deleted bot's home folder and the sessions that ran in it. Cannot be undone. */
  purge(botId: string): Promise<void>
  /** Pausing interrupts the work sessions the bot still controls; the count is what was stopped. */
  setPaused(botId: string, paused: boolean): Promise<{ stoppedWorkSessions: number }>
  /** What of the user's the bot may reach, and what it can be given. */
  access(botId: string): Promise<BotAccessView>
  /** The user's choice in the Bot Info tab; answers with what holds now. */
  setAccess(botId: string, change: BotAccessChange): Promise<BotAccessView>
  /** The devices on this machine a bot can be given. Asked when the picker opens: listing them takes a moment. */
  accessDevices(): Promise<BotAccessDevice[]>
  files(botId: string): Promise<BotFilesView>
  /** The file's text; '' when it does not exist yet. */
  readFile(botId: string, file: BotFileRef): Promise<string>
  writeFile(botId: string, file: BotFileRef, text: string): Promise<void>
  routines(botId: string): Promise<BotRoutineView[]>
  /** The bot's own checkouts under `BOT_HOME/projects`. */
  checkouts(botId: string): Promise<string[]>
  /** The bot's own MCP servers, skills and mini-apps, and how far its harness carries them. */
  tools(botId: string): Promise<BotToolsView>
  reloadTools?(botId: string): Promise<BotToolsView>
  removeTool?(botId: string, kind: BotToolKind, name: string): Promise<BotToolsView>
  toggleMcpServer?(botId: string, name: string, disabled: boolean): Promise<BotToolsView>
  deleteSecret?(botId: string, name: string): Promise<BotToolsView>
  /** `botId` routes a node-bound bot's routine to its node. */
  setRoutineEnabled(automationId: string, enabled: boolean, botId?: string): Promise<void>
  onChanged(listener: () => void): () => void
  rooms(): Promise<RoomSummary[]>
  createRoom(input: { name: string; botIds: string[]; turnLimit?: number | null }): Promise<RoomSummary>
  updateRoom(input: { id: string; name: string; botIds: string[]; turnLimit?: number | null }): Promise<RoomSummary>
  deleteRoom(roomId: string): Promise<void>
  roomMessages(roomId: string): Promise<RoomMessage[]>
  /** The user speaks; who answers is the floor's decision. */
  postRoomMessage(roomId: string, text: string, options?: RoomPostOptions): Promise<RoomMessage>
  stopRoom(roomId: string): Promise<void>
  markRoomRead(roomId: string): Promise<void>
  onRoomsChanged(listener: (roomId: string) => void): () => void
  /** Save the bot's home, without its checkouts, as an archive the user picks a place for. Null when cancelled. */
  exportBot(botId: string): Promise<string | null>
  /** Pick an archive and read its definition; null when cancelled. Nothing is created yet. */
  importPreview(): Promise<BotImportPreview | null>
  /** Create the bot the user confirmed, with each repository pointed at its path on this machine. */
  importBot(input: { token: string; spec: BotSpec } & BotImportChoices): Promise<BotSummary>
  importCancel(token: string): Promise<void>
  /** Start a sandbox bot's sandbox (building its image the first time) and pair with its node. */
  startSandbox(botId: string): Promise<void>
  stopSandbox(botId: string): Promise<void>
  searchMessages?(query: string, limit?: number): Promise<BotMessageSearchHit[]>
  reactions?(sessionId: string): Promise<BotMessageReaction[]>
  toggleReaction?(input: {
    botId: string
    sessionId: string
    messageId: string
    emoji: string
    messageExcerpt?: string
    mode?: 'toggle' | 'set'
  }): Promise<{ added: boolean; reactions: BotMessageReaction[] }>
  onReactionsChanged?(listener: (sessionId: string) => void): () => void
  forwardToBot?(botId: string, content: string): Promise<{
    botId: string
    sessionId: string | null
    projectPath: string
    entryId?: string
    requestId?: string
  }>
  takeOverWorkSession?(sessionId: string): Promise<{ botControl: 'user' }>
  handbackWorkSession?(sessionId: string, messageId?: string): Promise<{ botControl: 'bot' }>
  startVoiceSession?(botId: string): Promise<BotVoiceSessionRef>
  gitOrigin?(path: string): Promise<string | null>
}

export interface BotMessageSearchHit {
  kind: 'bot' | 'room'
  messageId?: string
  botId?: string
  botName?: string
  sessionId?: string
  projectPath?: string
  roomId?: string
  roomName?: string
  role?: 'user' | 'assistant'
  snippet: string
  createdAt: string
  score?: number
}

/** An MCP server an archive carries, as the import dialog lists it. */
/**
 * What of the user's a bot may reach, as its Bot Info tab shows it. A bot
 * starts with none of it; only the user changes it, there, and none of it is
 * part of the bot's definition or its export.
 */
export interface BotAccessView {
  /** The user's browser profile the bot browses in. Absent: a profile of its own, with none of the user's sign-ins. */
  browserProfileId?: string
  /** The user's profiles it can be given. */
  browserProfiles: Array<{ id: string; name: string }>
  /** It may drive the user's own Chrome through the extension. */
  userChrome: boolean
  /** False for a bot on another computer or in a sandbox, which can never be let into the user's Chrome. */
  userChromeAvailable: boolean
  /**
   * The apps on this computer the bot may operate, each from an "always allow"
   * the user gave in the bot's chat. The user's own always-allowed apps are
   * not the bot's.
   */
  computerApps: Array<{ bundleId: string; app: string }>
  /** False for a bot on another computer or in a sandbox, which never operates this computer. */
  computerAvailable: boolean
  /** The devices (simulators, emulators, phones) the bot may take control of without asking. */
  devices: BotAccessDevice[]
  /** False for a bot on another computer or in a sandbox: it cannot ask in a chat here, so it uses only devices listed above. */
  deviceAsks: boolean
  /**
   * True for a bot on another computer or in a sandbox, which the two grants
   * below are for. A bot on this machine works where the user's sessions do.
   */
  runsElsewhere: boolean
  /** It may list, search and read the sessions on the user's other machines, this desktop included. Without it, only those on its own computer. */
  sessionRecords: boolean
  /** It may use this desktop's speech and image generation, which the user's providers bill for. */
  mediaGeneration: boolean
}

export interface BotAccessDevice {
  deviceId: string
  name: string
}

export type BotAccessChange =
  /** `null`: back to a profile of its own. */
  | { kind: 'browser-profile'; profileId: string | null }
  | { kind: 'user-chrome'; allowed: boolean }
  /** Taken back here; given only by the user's answer to the bot's request in its chat. */
  | { kind: 'computer-app'; bundleId: string; allowed: false }
  | { kind: 'device'; deviceId: string; allowed: boolean }
  /** For a bot on another computer or in a sandbox only. */
  | { kind: 'session-records'; allowed: boolean }
  | { kind: 'media-generation'; allowed: boolean }

export interface BotImportServer {
  name: string
  /** Everything it could start or reach: command lines, URLs and token files, from each definition the archive holds of it. */
  launches: string[]
  /** The environment variables and headers it is given, by name; their values are never sent to the dialog. */
  env: string[]
  headers: string[]
}

/** `SOUL.md` is shown up to this many characters. */
export const BOT_IMPORT_SOUL_MAX = 20_000

/** What an archive installs besides the definition. */
export interface BotImportContents {
  soul?: string
  /** `soul` is the beginning of a longer file. */
  soulCut?: true
  servers: BotImportServer[]
  skills: Array<{ name: string; description: string }>
  programs?: BotImportProgramEntry[]
  apps: string[]
  /** How many files the bot's memory holds. */
  memory: number
  /**
   * The files the archive holds besides everything above: a harness's settings
   * and hooks, the bot's own notes. They are not installed unless the user
   * asks for them (`BotImportChoices.copyRest`). `sample` is the first few, by
   * their path in the home.
   */
  rest: { count: number; sample: string[] }
}

export interface BotImportExclusions {
  servers?: string[]
  skills?: string[]
  programs?: string[]
}

export interface BotImportChoices {
  exclude?: BotImportExclusions
  includePrograms?: boolean
  copyRest?: boolean
}

export interface BotImportPreview {
  token: string
  /** The archive's definition when it parses; otherwise `error` says why. */
  spec?: BotSpec
  contents?: BotImportContents
  /**
   * The paired machine the bot is bound to, under the id its definition uses:
   * empty when it is not paired with this desktop, absent when the paired
   * machines could not be listed.
   */
  environments?: BotConfirmEnvironmentOption[]
  error?: string
}
