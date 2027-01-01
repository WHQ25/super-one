import type { AgentProfileOptions } from './agent-launch-options'
import type { BotHarnessId } from './bot'
import type {
  BotHomeArtifactRef,
  BotHomeEntry,
  BotHomeId,
  BotHomeInteraction,
  BotTaskEffect,
  BotTaskRecord,
  QualifiedSessionRef,
} from './bot-home'
import type {
  BotMessageReceivedEvent,
  BotPipelineEventType,
  BotRouterEvent,
  BotSessionRole,
  BotUsageSnapshot,
} from './bot-events'

export * from './bot-events'

export interface BotNamedRuntimeConfig {
  id: string
  label: string
  harnessId: BotHarnessId
  providerId?: string
  model?: string
  effort?: string
  options?: AgentProfileOptions
  serviceTier?: string | null
  permissionMode?: string
  sandboxMode?: string
  enabled?: boolean
  permittedDestinations?: string[]
  revision?: string
}

export interface BotTaskBudget {
  maxDurationMs?: number
  maxConcurrency?: number
  maxCostUsd?: number
  maxTokens?: number
  maxCalls?: number
  requireKnownPricing?: boolean
}

export interface BotRuntimeCapabilityView {
  id: string
  label: string
  harnessId: BotHarnessId
  providerId?: string
  model?: string
  isDefault: boolean
  available: boolean
  availabilityReason?: 'ready' | 'disabled' | 'unauthenticated' | 'over_budget' | 'unavailable'
  environmentId: string
  modalities: string[]
  tools: string[]
  permittedDestinations: string[]
  contextWindow?: number | null
  activeSessions: number
  usage?: BotUsageSnapshot
  revision: string
}

export const BOT_GENERAL_CONTEXT_LIMIT = 128_000
export const BOT_GENERAL_SESSION_KEY = 'router.generalSessionId'

export type BotSessionSendTarget =
  | { kind: 'existing'; sessionId: string }
  | { kind: 'new'; general?: true }
  | { kind: 'fork'; sourceSessionId: string }

export interface BotSessionListItem {
  sessionId: string
  botId: string
  role: BotSessionRole
  environmentId: string
  title: string | null
  firstUserText?: string
  recentUserTexts?: string[]
  summary?: string
  forkSourceSessionId?: string
  supervisingParentSessionId?: string
  settled: boolean
  settledAt?: string | null
  busy: boolean
  hasPendingInteractions: boolean
  readyToSettleAt?: string
  workerTitles: string[]
  supportsFork: boolean
  automatic?: boolean
  sources?: string[]
  lastUserActivityAt: string | null
  lastBackgroundActivityAt: string | null
  createdAt: string
}

export interface BotSessionReadResult {
  sessionId: string
  role?: BotSessionRole
  title?: string | null
  settled?: boolean
  firstUserMessage?: { role: 'user'; text: string }
  messages: Array<{ role: string; text: string; attachments?: Array<{ name?: string; mimeType?: string; kind?: string }> }>
  reactions?: Array<{
    id?: string
    sessionId?: string
    messageId?: string
    emoji: string
    sentiment?: string
    messageExcerpt?: string
    createdAt?: string
  }>
}

export interface BotSessionSendInput {
  event: BotMessageReceivedEvent | BotRouterEvent
  target: BotSessionSendTarget
  contextIds?: string[]
  runtime?: string
}

export interface BotDispatchTask {
  target: BotSessionSendTarget
  instruction?: string
  runtime?: string
  contextIds?: string[]
  replyTo?: 'home' | 'behavior'
  tag?: string
}

export interface BotDispatchInput {
  /** Include the current user message, quote and attachments. The host uses its own copy. */
  event?: BotMessageReceivedEvent
  tasks: BotDispatchTask[]
  mode?: 'parallel' | 'serial'
  key?: string
}

export interface BotDispatchHandle {
  status?: string | null
  forkFallbackUsed?: boolean
  taskId: string
  requestId: string
  invocationId: string
  sessionRef?: QualifiedSessionRef
  tag?: string
}

export interface BotDispatchResult {
  batchId: string
  tasks: BotDispatchHandle[]
  deduplicated: boolean
}

export interface BotSessionSendResult {
  accepted: boolean
  sessionRef: QualifiedSessionRef
  targetKind: BotSessionSendTarget['kind']
  invocationId: string
  requestId: string
  forkFallbackUsed?: boolean
}

export type BotProgramRunStatus =
  | 'pending'
  | 'running'
  | 'suspended'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export interface BotProgramQuestion {
  questionId: string
  runId: string
  revision: number
  prompt: string
  options?: string[]
  data?: unknown
  originSessionId?: string
  detached: boolean
  state: 'pending' | 'answered' | 'cancelled'
  answer?: unknown
  createdAt: string
  settledAt?: string
}

export interface BotProgramCheckpoint {
  checkpointId: string
  runId: string
  revision: number
  state: unknown
  effects: BotTaskEffect[]
  savedAt: string
}

export interface BotProgramRunEvent {
  seq: number
  runId: string
  kind: 'status' | 'progress' | 'stdout' | 'stderr' | 'artifact' | 'question' | 'checkpoint' | 'result' | 'error'
  text?: string
  data?: unknown
  timestamp: string
}

export interface BotProgramRunTelemetry {
  routeKind: 'agent_handoff' | 'local_reply' | 'failed'
  runtimeModel?: string | null
  runtimeConfigId?: string | null
  usage: BotUsageSnapshot
}

export interface BotProgramRunHandle {
  runId: string
  botId: string
  homeId?: BotHomeId
  taskId?: string
  invocationId?: string
  parentRunId?: string
  originSessionId?: string
  entry: string
  exportName?: string
  codeRevision: string
  status: BotProgramRunStatus
  revision: number
  progress?: string
  pendingQuestion?: BotProgramQuestion | null
  checkpoint?: BotProgramCheckpoint | null
  effects: BotTaskEffect[]
  artifacts: BotHomeArtifactRef[]
  result?: unknown
  error?: string
  fallbackFromError?: string
  usage?: BotUsageSnapshot
  telemetry?: BotProgramRunTelemetry
  startedAt: string
  updatedAt: string
  finishedAt?: string
}

export interface BotProgramRevisionRecord {
  revisionId: string
  botId: string
  parentRevisionId: string | null
  source: 'starter' | 'user' | 'import' | 'learning' | 'restore'
  reason: string
  scope: string
  sourceTaskId?: string
  affectedFiles: string[]
  status: 'active' | 'superseded' | 'disabled' | 'restored' | 'failed'
  evidenceIds: string[]
  outcomes: Array<{
    taskId: string
    status: 'improved' | 'unchanged' | 'regressed' | 'failed'
    summary: string
    recordedAt: string
  }>
  createdAt: string
}

export interface BotLearningArtifactChange {
  recordId: string
  summary: string
  changedAreas: string[]
  changedFiles: string[]
  trigger?: string
  revisionId?: string
  createdAt: string
}

export interface BotLearningChangeView {
  botId: string
  activeRevision: string | null
  lastWorkingRevision: string | null
  routerHealthy: boolean
  routerError?: string
  learningHealthy: boolean
  learningError?: string
  revisions: BotProgramRevisionRecord[]
  withdrawnRules: string[]
  lastReviewAt?: string | null
  pendingEvidenceCount: number
  recentChanges?: BotLearningArtifactChange[]
}

export interface BotLearningRunResult {
  status: 'updated' | 'no_changes' | 'skipped' | 'failed'
  revisionId?: string
  reason?: string
  error?: string
  signalCount: number
  changedAreas?: string[]
  changedFiles?: string[]
}

export interface BotImportProgramEntry {
  path: string
  size: number
  kind: 'behavior' | 'action' | 'test' | 'manifest'
}

export interface BotProgramToolInput {
  action: 'run' | 'inspect' | 'resume' | 'stop'
  file?: string
  source?: string
  exportName?: string
  input?: unknown
  detach?: boolean
  timeoutMs?: number
  runId?: string
  questionId?: string
  expectedRevision?: number
  answer?: unknown
  takeOver?: boolean
  revisedSource?: string
  checkpointId?: string
}

export interface BotProgramToolOutput {
  runId: string
  status: BotProgramRunStatus
  codeRevision: string
  revision: number
  result?: unknown
  error?: string
  progress?: string
  pendingQuestion?: BotProgramQuestion | null
  checkpoint?: BotProgramCheckpoint | null
  artifacts?: BotHomeArtifactRef[]
  effects?: BotTaskEffect[]
  events?: BotProgramRunEvent[]
}

export interface BotContextInspectResult {
  sessionRef: QualifiedSessionRef
  role?: BotSessionRole
  busy: boolean
  hasPendingInteractions: boolean
  pendingInteractionIds?: string[]
  contextTokens: number
  contextWindow: number | null
  contextRatio: number | null
  cacheState: 'warm' | 'cold' | 'unknown'
  cacheExpiresAt: string | null
  lastActivityAt: string | null
  lastUserActivityAt?: string | null
  lastBackgroundActivityAt?: string | null
  supportsFork?: boolean
  settled?: boolean
  eligibleForDispatch?: boolean
  workerSessionIds?: string[]
}

export interface BotSessionRoleBinding {
  sessionId: string
  botId: string
  role: BotSessionRole
  parentRunId?: string
  returnDestination?: string
  runtimeConfigId?: string
  runtimeRevision?: string
  harnessId?: BotHarnessId
  providerId?: string
  modelId?: string
  accessScope?: string
  forkSourceSessionId?: string
  supervisingParentSessionId?: string
  predecessorSessionId?: string
  settledAt?: string | null
  readyToSettleAt?: string
  settlementReason?: string
  successorSessionId?: string
  lastUserActivityAt?: string | null
  lastBackgroundActivityAt?: string | null
  title?: string
  firstUserText?: string
  recentUserTexts?: string[]
  summary?: string
  createdAt: string
}

export interface BotRouterHandoffResult {
  kind: 'agent_handoff'
  sessionRef: QualifiedSessionRef
  invocationId: string
  entryId: string
}

export interface BotRouterContextSnapshot {
  botId: string
  homeId: BotHomeId
  environmentId: string
  codeRevision: string
  recentEntries?: BotHomeEntry[]
  activeTasks?: BotTaskRecord[]
  pendingInteractions?: BotHomeInteraction[]
}

export type BotBehaviorDecision =
  | { action: 'continue'; state?: Record<string, unknown> }
  | { action: 'stop'; reason?: string }

export interface BotPipelineNode {
  id: string
  enabled?: boolean
}

export interface BotPipelineParallel {
  parallel: BotPipelineStep[][]
}

export type BotPipelineStep = string | BotPipelineNode | BotPipelineParallel

export type BotPipelineManifest = Partial<Record<BotPipelineEventType, BotPipelineStep[]>>

export type BotBehaviorVersionSelector = string

export interface BotBehaviorForkProvenance {
  upstreamId: string
  upstreamVersion: string
  upstreamDigest: string
  forkedAt?: string
}

export interface BotPipelineBaseRef {
  id: string
  version: BotBehaviorVersionSelector
}

export type BotBehaviorDependencySpec =
  | { source: 'builtin'; version: BotBehaviorVersionSelector; catalogId?: string }
  | { source: 'local'; provenance?: BotBehaviorForkProvenance }

export type BotPipelineEventEdit =
  | { before: string; insert: BotPipelineStep }
  | { after: string; insert: BotPipelineStep }
  | { setEnabled: string; enabled: boolean }

export type BotPipelineEventOverride =
  | { edits: BotPipelineEventEdit[] }
  | { replace: BotPipelineStep[] }

export interface BotPipelineDeclaration {
  schemaVersion: 2
  extends: BotPipelineBaseRef | null
  dependencies?: Record<string, BotBehaviorDependencySpec>
  events?: Partial<Record<BotPipelineEventType, BotPipelineEventOverride>>
}

export type BotPipelineInput = BotPipelineManifest | BotPipelineDeclaration

export function isPipelineDeclaration(value: unknown): value is BotPipelineDeclaration {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && (value as { schemaVersion?: unknown }).schemaVersion === 2
}

export interface BotBehaviorPeerRequirement {
  behaviorId: string
  range: BotBehaviorVersionSelector
}

export interface BotBehaviorStateContract {
  produces?: string[]
  consumes?: string[]
  requiresConsumerCapabilities?: Array<{ behaviorId: string; capabilities: string[] }>
  requiresProducerCapabilities?: Array<{ behaviorId: string; capabilities: string[] }>
}

export interface BotBehaviorCatalogEntry {
  id: string
  version: string
  digest: string
  hostApiVersion: string
  supportedEvents: BotPipelineEventType[]
  peerRequirements?: BotBehaviorPeerRequirement[]
  stateContract?: BotBehaviorStateContract
  files: Record<string, string>
}

export interface BotPipelineBaseCatalogEntry {
  id: string
  version: string
  digest: string
  hostApiVersion: string
  events: BotPipelineManifest
  defaultDependencies: Record<string, { catalogId?: string; version: BotBehaviorVersionSelector }>
}

export interface BotBehaviorCatalog {
  hostApiVersion: string
  bases: BotPipelineBaseCatalogEntry[]
  behaviors: BotBehaviorCatalogEntry[]
}

export type BotBehaviorChangeOrigin =
  | 'initial'
  | 'user'
  | 'agent'
  | 'auto_update'
  | 'rollback'
  | 'restore_default'
  | 'migration'
  | 'import'

export interface BotBehaviorLockedBase {
  id: string
  selector: BotBehaviorVersionSelector
  version: string
  digest: string
  hostApiVersion: string
  events?: BotPipelineManifest
  defaultDependencies?: Record<string, { catalogId?: string; version: BotBehaviorVersionSelector }>
}

export interface BotBehaviorLockedDependency {
  id: string
  source: 'builtin' | 'local'
  catalogId?: string
  selector?: BotBehaviorVersionSelector
  version?: string
  digest: string
  hostApiVersion?: string
  supportedEvents?: BotPipelineEventType[]
  peerRequirements?: BotBehaviorPeerRequirement[]
  stateContract?: BotBehaviorStateContract
  provenance?: BotBehaviorForkProvenance
  files: Record<string, string>
}

export type BotBehaviorResolutionErrorCode =
  | 'invalid_declaration'
  | 'invalid_selector'
  | 'invalid_path'
  | 'source_collision'
  | 'unavailable_version'
  | 'incompatible_host'
  | 'incompatible_peer'
  | 'incompatible_state_contract'
  | 'unsupported_event'
  | 'missing_anchor'
  | 'ambiguous_edit'
  | 'unknown_behavior'
  | 'invalid_pipeline'
  | 'integrity_mismatch'
  | 'validation_failed'
  | 'constraint_conflict'

export interface BotBehaviorResolutionError {
  code: BotBehaviorResolutionErrorCode
  message: string
  eventType?: BotPipelineEventType
  behaviorId?: string
  requirement?: string
}

export interface BotBehaviorBlockedUpgrade {
  kind: 'base' | 'behavior'
  id: string
  selector: BotBehaviorVersionSelector
  currentVersion?: string
  candidateVersion: string
  code: BotBehaviorResolutionErrorCode
  reason: string
  eventType?: BotPipelineEventType
  requirement?: string
}

export interface BotBehaviorReleaseLock {
  lockVersion: 1
  hostApiVersion: string
  catalogDigest: string
  base: BotBehaviorLockedBase | null
  dependencies: Record<string, BotBehaviorLockedDependency>
  effectivePipeline: BotPipelineManifest
  effectivePipelineDigest: string
  blockedUpgrades?: BotBehaviorBlockedUpgrade[]
  actionsDigest?: string
  origin?: BotBehaviorChangeOrigin
  reason?: string
  sourceCommit?: string | null
}

export interface BotBehaviorUpdateDiagnostic {
  id: string
  botId: string
  deployedRevision: string
  candidateKey: string
  code: string
  message: string
  eventType?: BotPipelineEventType
  behaviorId?: string
  requirement?: string
  blockedUpgrades?: BotBehaviorBlockedUpgrade[]
  firstSeenAt: string
  lastSeenAt: string
  surfacedInReviewIds?: string[]
}

export interface BotBehaviorUserConstraint {
  id: string
  botId: string
  scope: 'event_node' | 'behavior_version' | 'base_version'
  eventType?: BotPipelineEventType
  behaviorId?: string
  enabled?: boolean
  selector?: BotBehaviorVersionSelector
  source: 'ui_toggle' | 'user_message' | 'user_control'
  sourceRef?: string
  reason?: string
  createdAt: string
  supersededAt?: string
  supersededBy?: string
}

export interface BotBehaviorReleaseMetadata {
  origin: BotBehaviorChangeOrigin
  reason?: string
  sourceCommit?: string | null
  baseVersion?: string | null
  changedSummary?: string
  createdAt: string
}

export function isPipelineParallel(step: BotPipelineStep): step is BotPipelineParallel {
  return typeof step === 'object' && step !== null && 'parallel' in step
}

export function normalizePipelineNode(step: string | BotPipelineNode): BotPipelineNode {
  return typeof step === 'string' ? { id: step } : step
}

export function flattenPipelineNodes(steps: BotPipelineStep[]): BotPipelineNode[] {
  const out: BotPipelineNode[] = []
  for (const step of steps) {
    if (isPipelineParallel(step)) {
      for (const branch of step.parallel) {
        out.push(...flattenPipelineNodes(branch))
      }
    } else {
      out.push(normalizePipelineNode(step))
    }
  }
  return out
}

export interface BotBehaviorDryRunTraceEntry {
  kind:
    | 'kv.get'
    | 'kv.set'
    | 'kv.delete'
    | 'decision'
    | 'action.call'
    | 'home.post'
    | 'home.read'
    | 'sessions.list'
    | 'sessions.inspect'
    | 'sessions.read'
    | 'sessions.send'
    | 'sessions.spawn'
    | 'sessions.settle'
    | 'sessions.notify'
    | 'sessions.dispatch'
    | 'tasks.inspect'
    | 'tasks.list'
    | 'tasks.cancel'
    | 'tools.call'
    | 'log'
  target: string
  detail?: unknown
}

export interface BotBehaviorDryRunResult {
  ok: boolean
  scope: 'behaviors' | 'actions'
  file: string
  result?: unknown
  decision?: BotBehaviorDecision
  state?: Record<string, unknown>
  trace: BotBehaviorDryRunTraceEntry[]
  durationMs: number
  error?: string
}

export interface BotBehaviorPipelineDryRunStep {
  behaviorId: string
  file: string
  enabled: boolean
  status: 'completed' | 'failed' | 'stopped' | 'skipped'
  decision?: BotBehaviorDecision
  state?: Record<string, unknown>
  trace: BotBehaviorDryRunTraceEntry[]
  durationMs: number
  error?: string
}

export interface BotBehaviorPipelineDryRunResult {
  ok: boolean
  eventType: BotPipelineEventType
  stopped: boolean
  pipelineError?: string
  error?: string
  steps: BotBehaviorPipelineDryRunStep[]
  finalKv: Record<string, unknown>
  durationMs: number
}

export interface BotBehaviorTestFileResult {
  file: string
  ok: boolean
  durationMs: number
  error?: string
}

export interface BotBehaviorTestResult {
  scope: 'behaviors' | 'actions'
  ok: boolean
  files: BotBehaviorTestFileResult[]
}

export interface BotBehaviorRunLog {
  id: string
  botId: string
  eventType: BotPipelineEventType
  behaviorId: string
  behaviorFile: string
  status: 'completed' | 'failed' | 'stopped'
  action?: string
  durationMs: number
  error?: string
  trace?: BotBehaviorDryRunTraceEntry[]
  revisionId?: string
  createdAt: string
}

export interface BotBehaviorItemView {
  id: string
  file: string
  name?: string
  description?: string
  actionsRevision?: string
  timeoutMs?: number
  absPath: string
  eventType: BotPipelineEventType
  enabled: boolean
  handlerFile?: string
  handlerAbsPath?: string
  source?: string
  testFile?: string
  testAbsPath?: string
  testSource?: string
  lastStatus?: 'completed' | 'failed' | 'stopped'
  lastRunAt?: string
  lastDurationMs?: number
  lastError?: string
  lastAction?: string
  lastTestOk?: boolean
  lastTestError?: string
  sourceKind?: 'builtin' | 'local' | 'fork'
  version?: string
  selector?: BotBehaviorVersionSelector
  provenance?: BotBehaviorForkProvenance
  blockedUpgrade?: BotBehaviorBlockedUpgrade
  constrainedDisabled?: boolean
}

export interface BotActionItemView {
  name: string
  displayName?: string
  description?: string
  file: string
  absPath: string
  source?: string
  testFile?: string
  testAbsPath?: string
  testSource?: string
  lastTestOk?: boolean
  lastTestError?: string
}

export type BotBehaviorMode = 'default' | 'custom'

export type BotBehaviorViewRef =
  | { kind: 'default' }
  | { kind: 'draft' }
  | { kind: 'revision'; hash: string }

export interface BotBehaviorRevision {
  hash: string
  shortHash: string
  label: string
  message: string
  createdAt: string
  isDeployed: boolean
  isHead: boolean
  origin?: BotBehaviorChangeOrigin
  reason?: string
  baseVersion?: string | null
  changedSummary?: string
}

export interface BotBehaviorRepoStatus {
  mode: BotBehaviorMode
  initialized: boolean
  upstreamCommit: string | null
  mainCommit: string | null
  deployedCommit: string | null
  dirty: boolean
  undeployedChanges: boolean
  upstreamBehindCount: number
  hasUpstreamUpdate: boolean
  revisions: BotBehaviorRevision[]
  runningRevision?: string | null
  sourceBaselineCommit?: string | null
  baseId?: string | null
  baseVersion?: string | null
  baseSelector?: BotBehaviorVersionSelector | null
  blockedUpgrades?: BotBehaviorBlockedUpgrade[]
  updateDiagnostic?: BotBehaviorUpdateDiagnostic | null
}

export interface BotBehaviorsView {
  botId: string
  homePath: string
  behaviorsDir: string
  actionsDir: string
  pipelinePath: string
  pipeline: BotPipelineManifest
  pipelineError?: string
  activeError?: string
  behaviors: BotBehaviorItemView[]
  actions: BotActionItemView[]
  logs: BotBehaviorRunLog[]
  skillCount: number
  repo?: BotBehaviorRepoStatus
  selectedRef?: BotBehaviorViewRef
  declaration?: BotPipelineDeclaration | null
  lock?: BotBehaviorReleaseLock | null
  constraints?: BotBehaviorUserConstraint[]
  updateDiagnostic?: BotBehaviorUpdateDiagnostic | null
  runningRevision?: string | null
  readOnly?: boolean
}

export interface BotBehaviorsSummary {
  enabledBehaviors: number
  totalBehaviors: number
  actions: number
  skills: number
  hasError: boolean
}
