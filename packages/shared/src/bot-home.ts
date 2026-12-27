import type { BotRuntime } from './bot'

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

export interface BotHomeEntrySourceRef {
  environmentId: string
  sessionId: string
  messageId: string
  role?: string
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
  taskId?: string
  invocationId?: string
  writerToken?: string
  status: BotHomeEntryStatus
  text: string
  progress?: string
  widgets?: Array<{ id: string; template?: string; data: unknown }>
  artifacts?: BotHomeArtifactRef[]
  sourceRef?: BotHomeEntrySourceRef
  createdAt: string
  updatedAt: string
}

export type BotHomeRequestState = 'accepted' | 'dispatched' | 'completed' | 'failed' | 'cancelled'

export interface BotHomeAttachmentRef {
  id?: string
  path?: string
  name?: string
  mimeType?: string
  size?: number
}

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
  source?: 'user' | 'voice' | 'routine' | 'forward' | 'room'
  newContext?: boolean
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

export type BotHomeChangeKind =
  | 'entry_upsert'
  | 'task_upsert'
  | 'interaction_upsert'
  | 'read_position'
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
  timestamp: string
}

export interface BotHomeOpenResult {
  home: BotHomeRef
  runtime?: BotRuntime
  activeRevision: string | null
  lastWorkingRevision: string | null
  latestChangeSeq: number
  unreadCount: number
  readPosition: number
  previewText: string | null
  pendingInteractions: BotHomeInteraction[]
  activeTasks: BotTaskRecord[]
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
  entries: BotHomeEntry[]
  hasMore: boolean
  nextBeforePosition: number | null
  snapshotChangeSeq: number
  tasks: BotTaskRecord[]
  pendingInteractions: BotHomeInteraction[]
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
}

export interface BotHomeSendInput {
  botId?: string
  homeId?: BotHomeId
  clientMessageId: string
  text: string
  attachments?: BotHomeAttachmentRef[]
  replyToEntryId?: string
  source?: 'user' | 'voice' | 'routine' | 'forward' | 'room'
  newContext?: boolean
}

export interface BotHomeSendResult {
  accepted: boolean
  deduplicated: boolean
  request: BotHomeRequest
  entry: BotHomeEntry
  task: BotTaskRecord
  invocation: BotInvocationRecord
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
}

export interface BotHomeCancelResult {
  cancelledInvocationIds: string[]
  cancelledTaskIds: string[]
  cancelledInteractionIds: string[]
}

export interface BotHomeMarkReadInput {
  botId?: string
  homeId?: BotHomeId
  position: number
  changeSeq?: number
}

export const BOT_HOME_RPC_METHODS = [
  'bot.home.open',
  'bot.home.read',
  'bot.home.subscribe',
  'bot.home.send',
  'bot.home.reply',
  'bot.home.markRead',
  'bot.home.cancel',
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
