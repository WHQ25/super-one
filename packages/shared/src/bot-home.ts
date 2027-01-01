import type { HarnessId } from './agent-types'
import type { BotRole, BotRuntime } from './bot'

export type BotHomeId = string & { readonly __brand: 'BotHomeId' }

export function asBotHomeId(value: string): BotHomeId {
  return value as BotHomeId
}

export function botHomeIdFor(botId: string): BotHomeId {
  return `bot-home:${botId}` as BotHomeId
}

export function isBotHomeId(value: unknown): value is BotHomeId {
  return typeof value === 'string' && value.startsWith('bot-home:') && value.length > 'bot-home:'.length
}

export interface BotHomeRef {
  kind: 'bot_home'
  botId: string
  homeId: BotHomeId
  environmentId: string
  projectPath: string
}

export interface QualifiedSessionRef {
  environmentId: string
  sessionId: string
  projectPath?: string
}

export type BotHomePrincipalKind = 'desktop_window' | 'paired_phone' | 'controller_desktop' | 'host'

export interface BotHomePrincipal {
  principalId: string
  kind: BotHomePrincipalKind
  connectionId?: string
  deviceId?: string
  windowId?: string
}

export type BotHomeAuthorKind = 'user' | 'bot' | 'system'

export type BotHomeEntryStatus = 'streaming' | 'completed' | 'failed' | 'cancelled'

export type BotHomeRequestSource = 'user' | 'voice' | 'routine' | 'forward' | 'room' | 'task_suggestion'

export interface BotHomeArtifactRef {
  artifactId: string
  kind: 'file' | 'image' | 'chart' | 'widget' | 'archive' | 'report' | 'data'
  label: string
  path?: string
  mimeType?: string
  environmentId?: string
  sessionId?: string
  summary?: string
}

export interface BotHomeWidgetPayload {
  id: string
  template?: string
  code?: string
  data: unknown
  layout?: unknown
  allowedOrigins?: string[]
  title?: string
  sourceEnvironmentId?: string
  sourceSessionId?: string
  suggestionId?: string
}

export interface BotHomeAppViewRef {
  viewId: string
  appId: string
  resourceUri: string
  title?: string
  environmentId: string
  sessionId?: string
  configGeneration?: number
  configFingerprint?: string
  toolName?: string
  input?: unknown
  state?: 'available' | 'unavailable'
  unavailableReason?: string
}

export interface BotHomeEntrySourceRef {
  environmentId: string
  sessionId: string
  messageId: string
  role?: string
}

export interface BotHomeAttachmentInput {
  botId: string
  messageId: string
  attachmentId: string
}

export interface BotHomeAttachmentRef {
  id?: string
  refId?: string
  environmentId?: string
  botId?: string
  path?: string
  name?: string
  mimeType?: string
  size?: number
  contentHash?: string
  kind?: 'image' | 'file' | 'document' | 'audio' | 'video'
  previewUrl?: string
  status?: 'ready' | 'unavailable'
  unavailableReason?: string
}

export interface BotHomeQuoteRef {
  replyToEntryId: string
  quoteText?: string
  authorKind?: BotHomeAuthorKind
  sessionId?: string
  sessionEligibility?: 'eligible' | 'settled' | 'unavailable' | 'none'
  excerpt?: string
}

export interface BotHomeRequestTransfer {
  fromSessionId: string
  toSessionId: string
  fromEnvironmentId: string
  toEnvironmentId: string
  reason: string
  transferredAt: string
  actorSessionId?: string
}

export interface BotHomeEntry {
  entryId: string
  homeId: BotHomeId
  botId: string
  position: number
  revision: number
  changeSeq: number
  authorKind: BotHomeAuthorKind
  authorId: string
  requestId: string | null
  replyToEntryId?: string
  quoteText?: string
  source?: BotHomeRequestSource
  postKey?: string
  assignedSessionId?: string
  taskId?: string
  invocationId?: string
  writerToken?: string
  status: BotHomeEntryStatus
  text: string
  progress?: string
  attachments?: BotHomeAttachmentRef[]
  widgets?: BotHomeWidgetPayload[]
  artifacts?: BotHomeArtifactRef[]
  appView?: BotHomeAppViewRef
  sourceRef?: BotHomeEntrySourceRef
  createdAt: string
  updatedAt: string
}

export type BotHomeRequestState = 'accepted' | 'dispatched' | 'completed' | 'failed' | 'cancelled'

export interface BotHomeRequest {
  requestId: string
  homeId: BotHomeId
  botId: string
  principalId: string
  clientMessageId: string
  inputHash: string
  text: string
  attachments?: BotHomeAttachmentRef[]
  replyToEntryId?: string
  quoteText?: string
  source?: BotHomeRequestSource
  newContext?: boolean
  suggestionId?: string
  originEntryId?: string
  assignedSessionRef?: QualifiedSessionRef
  ownerGeneration?: number
  transferHistory?: BotHomeRequestTransfer[]
  sideEffectRecorded?: boolean
  trustedDirectUser?: boolean
  invocationId?: string
  taskId?: string
  state: BotHomeRequestState
  error?: string
  createdAt: string
  updatedAt: string
}

export type BotTaskStatus = 'open' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled'

export interface BotTaskAlternative {
  id: string
  label: string
  summary: string
  artifactRefs?: BotHomeArtifactRef[]
  sourceEntryId?: string
  selected?: boolean
  createdAt: string
}

export interface BotTaskEffect {
  effectId: string
  kind: string
  target?: string
  status: 'verified' | 'uncertain' | 'failed' | 'rolled_back'
  summary: string
  recordedAt: string
}

export interface BotTaskRecord {
  dispatch?: { batchId: string; tag?: string; replyTo: 'home' | 'behavior'; parentInvocationId?: string }
  taskId: string
  homeId: BotHomeId
  botId: string
  originRequestId: string
  goal: string
  status: BotTaskStatus
  messageEntryIds: string[]
  constraints: string[]
  alternatives: BotTaskAlternative[]
  decisions: string[]
  effects: BotTaskEffect[]
  dependencies: string[]
  openQuestions: string[]
  artifactRefs: BotHomeArtifactRef[]
  sessionRefs: QualifiedSessionRef[]
  speakerSessionRef?: QualifiedSessionRef
  createdAt: string
  updatedAt: string
}

export type BotInvocationKind = 'router' | 'program' | 'session' | 'consultation' | 'review'

export type BotInvocationStatus = 'pending' | 'running' | 'suspended' | 'completed' | 'failed' | 'cancelled'

export type BotInvocationDispatchPhase = 'pending' | 'claimed' | 'handoff_accepted' | 'effect_uncertain' | 'settled'

export interface BotInvocationRecord {
  invocationId: string
  homeId: BotHomeId
  botId: string
  taskId: string
  parentInvocationId?: string
  kind: BotInvocationKind
  runId?: string
  sessionRef?: QualifiedSessionRef
  programRevision?: string
  writerToken?: string
  status: BotInvocationStatus
  dispatchPhase?: BotInvocationDispatchPhase
  bootId?: string
  result?: unknown
  error?: string
  createdAt: string
  updatedAt: string
}

export type BotHomeInteractionOwnerKind = 'run' | 'session'

export type BotHomeInteractionKind = 'permission' | 'question' | 'plan_approval' | 'run_question'

export type BotHomeInteractionState = 'pending' | 'answered' | 'cancelled' | 'expired'

export interface BotHomeQuestionOption {
  label: string
  description?: string
}

export interface BotHomeQuestionItem {
  question: string
  header?: string
  options?: BotHomeQuestionOption[]
  multiSelect?: boolean
}

export interface BotHomeInteraction {
  questionId: string
  homeId: BotHomeId
  botId: string
  taskId?: string
  ownerKind: BotHomeInteractionOwnerKind
  ownerId: string
  ownerRevision: number
  replyTarget: string
  interactionKind?: BotHomeInteractionKind
  toolName?: string
  prompt: string
  options?: string[]
  questions?: BotHomeQuestionItem[]
  state: BotHomeInteractionState
  answeredBy?: string
  answer?: unknown
  createdAt: string
  settledAt?: string
}

export interface BotHomeReadPosition {
  homeId: BotHomeId
  principalId: string
  lastPosition: number
  lastChangeSeq: number
  updatedAt: string
}

export interface BotHomeSuggestionRecord {
  suggestionId: string
  homeId: BotHomeId
  botId: string
  entryId: string
  sourceEnvironmentId: string
  sourceSessionId?: string
  title: string
  tldr: string
  prompt: string
  cwd?: string
  state: 'pending' | 'launched'
  launchedRequestId?: string
  launchedSessionId?: string
  launchedBy?: string
  createdAt: string
  launchedAt?: string
}

export interface BotHomeSuggestionLaunchInput {
  botId?: string
  homeId?: BotHomeId
  suggestionId: string
  clientMessageId?: string
}

export interface BotHomeSuggestionLaunchResult {
  launched: boolean
  deduplicated: boolean
  suggestion: BotHomeSuggestionRecord
  requestId: string
  entryId?: string
}

export interface BotHomeHostCapabilities {
  environmentKind: 'local' | 'remote' | 'sandbox'
  explicitPost: boolean
  multiSession: boolean
  sessionFork: boolean
  behaviorPipeline: boolean
  attachmentStaging: boolean
  taskSuggestions: boolean
  unsupportedReason?: string
}

export function resolveBotHomeHostCapabilities(input: {
  environmentKind: 'local' | 'remote' | 'sandbox'
  harnessSupportsFork?: boolean
  remoteSupportsExplicitHome?: boolean
  remoteConnected?: boolean
}): BotHomeHostCapabilities {
  if (input.environmentKind === 'local') {
    return {
      environmentKind: 'local',
      explicitPost: true,
      multiSession: true,
      sessionFork: input.harnessSupportsFork !== false,
      behaviorPipeline: true,
      attachmentStaging: true,
      taskSuggestions: true,
    }
  }
  const connected = input.remoteConnected !== false
  const explicitSupported = connected && input.remoteSupportsExplicitHome === true
  const reason = !connected
    ? `Bot ${input.environmentKind} host is offline or unreachable.`
    : !explicitSupported
      ? `The ${input.environmentKind} host does not support explicit Bot Home publication. Upgrade the node runtime to run this Bot in explicit Home mode.`
      : undefined
  return {
    environmentKind: input.environmentKind,
    explicitPost: explicitSupported,
    multiSession: explicitSupported,
    sessionFork: explicitSupported && input.harnessSupportsFork === true,
    behaviorPipeline: false,
    attachmentStaging: connected,
    taskSuggestions: explicitSupported,
    ...(reason ? { unsupportedReason: reason } : {}),
  }
}

export type BotHomeChangeKind =
  | 'entry_upsert'
  | 'task_upsert'
  | 'interaction_upsert'
  | 'read_position'
  | 'suggestion_upsert'
  | 'resync_required'

export interface BotHomeChangeEvent {
  changeSeq: number
  homeId: BotHomeId
  botId: string
  kind: BotHomeChangeKind
  entry?: BotHomeEntry
  task?: BotTaskRecord
  interaction?: BotHomeInteraction
  readPosition?: BotHomeReadPosition
  suggestion?: BotHomeSuggestionRecord
  timestamp: string
}

export type BotActivitySource = 'todo' | 'task' | 'tool' | 'thinking' | 'drafting' | 'goal'

export type BotActivityKind =
  | 'custom'
  | 'compacting'
  | 'retrying'
  | 'read_file'
  | 'edit_file'
  | 'search_code'
  | 'run_tests'
  | 'check_build'
  | 'check_git'
  | 'install_deps'
  | 'run_command'
  | 'browse_web'
  | 'web_search'
  | 'computer_use'
  | 'device_use'
  | 'delegate_work'
  | 'check_session'
  | 'mcp_tool'
  | 'thinking'
  | 'drafting'
  | 'working'

export interface BotActivitySignal {
  source: BotActivitySource
  kind: BotActivityKind
  text?: string
  target?: string
  count?: number
  todoStep?: { current: number; total: number }
}

export interface BotActiveSessionActivity {
  sessionId: string
  environmentId: string
  projectPath?: string
  harnessId?: HarnessId
  acpAgentId?: string | null
  title?: string
  role?: BotRole
  taskId?: string
  goal?: string
  startedAt: string
  updatedAt: string
  signal: BotActivitySignal
}

export interface BotHomeOpenResult {
  home: BotHomeRef
  runtime?: BotRuntime
  capabilities?: BotHomeHostCapabilities
  activeRevision: string | null
  lastWorkingRevision: string | null
  latestChangeSeq: number
  unreadCount: number
  readPosition: number
  previewText: string | null
  pendingInteractions: BotHomeInteraction[]
  activeTasks: BotTaskRecord[]
  activeActivities?: BotActiveSessionActivity[]
  legacySessionId?: string | null
}

export interface BotHomeReadInput {
  botId?: string
  homeId?: BotHomeId
  beforePosition?: number
  limit?: number
}

export interface BotHomeReadPage {
  home: BotHomeRef
  runtime?: BotRuntime
  capabilities?: BotHomeHostCapabilities
  entries: BotHomeEntry[]
  hasMore: boolean
  nextBeforePosition: number | null
  snapshotChangeSeq: number
  tasks: BotTaskRecord[]
  pendingInteractions: BotHomeInteraction[]
  suggestions?: BotHomeSuggestionRecord[]
  activeActivities?: BotActiveSessionActivity[]
}

export interface BotHomeSubscribeInput {
  botId?: string
  homeId?: BotHomeId
  afterChangeSeq: number
  limit?: number
}

export interface BotHomeSubscribeResult {
  homeId: BotHomeId
  events: BotHomeChangeEvent[]
  latestChangeSeq: number
  hasMore?: boolean
  resyncRequired: boolean
  activeActivities?: BotActiveSessionActivity[]
}

export interface BotHomeSendInput {
  botId?: string
  homeId?: BotHomeId
  clientMessageId: string
  text: string
  attachments?: BotHomeAttachmentRef[]
  replyToEntryId?: string
  quoteText?: string
  source?: BotHomeRequestSource
  newContext?: boolean
  suggestionId?: string
  originEntryId?: string
}

export interface BotHomeSendResult {
  accepted: boolean
  deduplicated: boolean
  request: BotHomeRequest
  entry: BotHomeEntry
  task: BotTaskRecord
  invocation: BotInvocationRecord
}

export interface BotHomePostInput {
  readyToSettle?: boolean
  botId?: string
  homeId?: BotHomeId
  requestId?: string | null
  taskId?: string
  invocationId?: string
  postKey?: string
  authorKind?: 'bot' | 'system'
  authorId?: string
  sourceRef?: BotHomeEntrySourceRef
  expectedSessionId?: string
  expectedEnvironmentId?: string
  replyToEntryId?: string
  payloadHash?: string
  text?: string
  widget?: Omit<BotHomeWidgetPayload, 'id'> & { id?: string }
  widgets?: BotHomeWidgetPayload[]
  artifacts?: BotHomeArtifactRef[]
  appView?: BotHomeAppViewRef
}

export interface BotHomePostResult {
  entry: BotHomeEntry
  deduplicated: boolean
}

export interface BotHomeReplyInput {
  botId?: string
  homeId?: BotHomeId
  questionId: string
  expectedRevision?: number
  answer: unknown
  leaseId?: string
  generation?: number
}

export interface BotHomeReplyResult {
  settled: boolean
  interaction: BotHomeInteraction
}

export interface BotHomeCancelInput {
  botId?: string
  homeId?: BotHomeId
  taskId?: string
  invocationId?: string
  runId?: string
  sessionId?: string
}

export interface BotHomeCancelResult {
  cancelledInvocationIds: string[]
  cancelledTaskIds: string[]
  cancelledInteractionIds: string[]
}

export interface BotHomeStageAttachmentInput {
  botId?: string
  homeId?: BotHomeId
  id?: string
  stagingKey?: string
  name?: string
  mimeType?: string
  sourcePath?: string
  base64?: string
  kind?: BotHomeAttachmentRef['kind']
}

export interface BotHomeMarkReadInput {
  botId?: string
  homeId?: BotHomeId
  position: number
  changeSeq?: number
}

export const BOT_HOME_RPC_METHODS = [
  'bot.home.open',
  'bot.home.attachment',
  'bot.home.read',
  'bot.home.subscribe',
  'bot.home.send',
  'bot.home.reply',
  'bot.home.markRead',
  'bot.home.cancel',
  'bot.home.stageAttachment',
  'bot.home.launchSuggestion',
] as const

export type BotHomeRpcMethod = (typeof BOT_HOME_RPC_METHODS)[number]

export type BotHomeErrorCode =
  | 'not_found'
  | 'permission_denied'
  | 'conflict'
  | 'invalid_argument'
  | 'failed_precondition'
  | 'lease_required'
  | 'lease_stale'
  | 'control_held'
  | 'already_settled'
  | 'revision_mismatch'
  | 'budget_exceeded'
  | 'budget_unavailable'
  | 'wait_cycle'
  | 'program_load_error'
  | 'capability_unavailable'
  | 'foreign_reference'
  | 'handoff_rejected'
  | 'side_effect_recorded'
  | 'already_transferred'

export function isBotHomeRef(value: unknown): value is BotHomeRef {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    record.kind === 'bot_home'
    && typeof record.botId === 'string'
    && record.botId.length > 0
    && isBotHomeId(record.homeId)
    && typeof record.environmentId === 'string'
    && record.environmentId.length > 0
    && typeof record.projectPath === 'string'
    && record.projectPath.length > 0
  )
}
