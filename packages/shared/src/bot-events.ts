import type {
  BotHomeAttachmentRef,
  BotHomeAuthorKind,
  BotHomeId,
  BotHomePrincipal,
  BotHomeQuoteRef,
  BotHomeRequestSource,
} from './bot-home'

export type BotSessionRole = 'home' | 'run' | 'room' | 'work' | 'voice' | 'consultation' | 'review'

export interface BotUsageSnapshot {
  inputTokens?: number | null
  outputTokens?: number | null
  cachedInputTokens?: number | null
  costUsd?: number | null
  pricingKnown: boolean
  calls: number
  retries: number
  durationMs: number
}

export interface BotLifecycleEventBase {
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  sessionId?: string
  role?: BotSessionRole
  correlationId?: string
}

export interface BotCreatedEvent extends BotLifecycleEventBase {
  type: 'bot_created'
  configRevision: string
}

export interface BotUpdatedEvent extends BotLifecycleEventBase {
  type: 'bot_updated'
  changedFields: string[]
  configRevision: string
}

export interface BotPausedEvent extends BotLifecycleEventBase {
  type: 'bot_paused'
  pausedAt: string
}

export interface BotResumedEvent extends BotLifecycleEventBase {
  type: 'bot_resumed'
  pausedAt: string
  resumedAt: string
  pauseDurationMs: number
}

export interface BotArchivedEvent extends BotLifecycleEventBase {
  type: 'bot_archived'
  archivedAt: string
}

export interface BotRestoredEvent extends BotLifecycleEventBase {
  type: 'bot_restored'
  archivedAt: string
  restoredAt: string
  archiveDurationMs: number
  configRevision: string
}

export interface BotSessionCreatedEvent extends BotLifecycleEventBase {
  type: 'session_created'
  sessionId: string
  role: BotSessionRole
  reason: 'initial' | 'new' | 'fork' | 'replace' | 'work' | 'routine' | 'room' | 'voice' | 'restore'
  forkSourceSessionId?: string
  supervisingParentSessionId?: string
  predecessorSessionId?: string
}

export interface BotSessionResumedEvent extends BotLifecycleEventBase {
  type: 'session_resumed'
  sessionId: string
  role: BotSessionRole
  previousActivityAt: string | null
  reason: 'dispatch' | 'handoff' | 'interaction' | 'work_request' | 'manual'
}

export interface BotSessionControlChangedEvent extends BotLifecycleEventBase {
  type: 'session_control_changed'
  sessionId: string
  role: 'work'
  previousController: 'bot' | 'user'
  newController: 'bot' | 'user'
  previousParentSessionId: string | null
  newParentSessionId: string | null
  reason: 'takeover' | 'handback' | 'replace' | 'detach'
}

export interface BotTurnStartedEvent extends BotLifecycleEventBase {
  type: 'turn_started'
  sessionId: string
  role: BotSessionRole
  turnId: string
  trigger: 'message' | 'handoff' | 'work_request' | 'interaction' | 'routine' | 'host'
  requestIds: string[]
}

export interface BotTurnFinishedEvent extends BotLifecycleEventBase {
  type: 'turn_finished'
  sessionId: string
  role: BotSessionRole
  turnId: string
  requestIds: string[]
  outcome: 'completed' | 'failed' | 'interrupted' | 'cancelled' | 'handoff'
  elapsedMs: number
  usage?: BotUsageSnapshot
  error?: string
}

export interface BotSessionSettledEvent extends BotLifecycleEventBase {
  type: 'session_settled'
  sessionId: string
  batchedSessionIds?: string[]
  role: 'home' | 'work'
  status: 'completed' | 'failed' | 'cancelled' | 'rotated' | 'replaced' | 'retired'
  reason?: 'completed' | 'failed' | 'cancelled' | 'replaced' | 'retired'
  successorSessionId?: string
  summary?: string
  settledAt: string
}

export interface BotMessageReceivedEvent extends BotLifecycleEventBase {
  type: 'message_received'
  requestId: string
  entryId: string
  taskId: string
  invocationId: string
  clientMessageId: string
  text: string
  attachments?: BotHomeAttachmentRef[]
  replyToEntryId?: string
  quoteText?: string
  quote?: BotHomeQuoteRef
  source: BotHomeRequestSource
  newContext?: boolean
  suggestionId?: string
  originEntryId?: string
  principal: BotHomePrincipal
  receivedAt: string
}

export interface BotMessageRoutedEvent extends BotLifecycleEventBase {
  type: 'message_routed'
  requestId: string
  entryId: string
  sessionId: string
  reason: 'dispatch' | 'handoff'
  previousSessionId?: string
  transferReason?: string
}

export interface BotMessagePostedEvent extends BotLifecycleEventBase {
  type: 'message_posted'
  entryId: string
  authorKind: BotHomeAuthorKind
  authorId: string
  requestId: string | null
  replyToEntryId?: string
  sourceSessionId?: string
  hasText: boolean
  hasWidget: boolean
  widgetTemplate?: string
  artifactIds: string[]
  appViewId?: string
}

export interface BotTaskFinishedEvent extends BotLifecycleEventBase {
  type: 'task_finished'
  batchId: string
  taskId: string
  requestId: string
  invocationId: string
  parentInvocationId?: string
  tag?: string
  status: 'completed' | 'failed' | 'cancelled'
}

export type BotBehaviorEvent =
  | BotTaskFinishedEvent
  | BotCreatedEvent
  | BotUpdatedEvent
  | BotPausedEvent
  | BotResumedEvent
  | BotArchivedEvent
  | BotRestoredEvent
  | BotSessionCreatedEvent
  | BotSessionResumedEvent
  | BotSessionControlChangedEvent
  | BotTurnStartedEvent
  | BotTurnFinishedEvent
  | BotSessionSettledEvent
  | BotMessageReceivedEvent
  | BotMessageRoutedEvent
  | BotMessagePostedEvent

export type BotPipelineEventType = BotBehaviorEvent['type']

export type BotRouterEvent = Omit<BotMessageReceivedEvent, 'type' | 'eventId' | 'environmentId' | 'occurredAt'> & {
  type?: 'message_received'
  eventId?: string
  environmentId?: string
  occurredAt?: string
}

export interface BotBehaviorEventSpec<T extends BotPipelineEventType = BotPipelineEventType> {
  type: T
  name: string
  category: 'bot' | 'session' | 'message'
  label: string
  description: string
  delivery: 'dispatch' | 'async'
  payloadSignature: string
  examplePayload: Extract<BotBehaviorEvent, { type: T }>
}

const SAMPLE_HOME_ID = 'bot-home:example-bot' as BotHomeId
const SAMPLE_TIME = '2026-12-31T00:00:00.000Z'

export const BOT_BEHAVIOR_EVENT_REGISTRY = [
  {
    type: 'bot_created',
    name: 'BotCreated',
    category: 'bot',
    label: 'Bot created',
    description: 'Emitted once when the Bot and its Home are ready for first use.',
    delivery: 'async',
    payloadSignature: `interface BotCreatedEvent {
  type: 'bot_created'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  configRevision: string
}`,
    examplePayload: {
      type: 'bot_created',
      eventId: 'evt_bot_created_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      configRevision: 'rev_1',
    },
  },
  {
    type: 'bot_updated',
    name: 'BotUpdated',
    category: 'bot',
    label: 'Bot updated',
    description: 'Emitted when a change to the Bot definition commits, excluding secrets.',
    delivery: 'async',
    payloadSignature: `interface BotUpdatedEvent {
  type: 'bot_updated'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  changedFields: string[]
  configRevision: string
}`,
    examplePayload: {
      type: 'bot_updated',
      eventId: 'evt_bot_updated_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      changedFields: ['runtime.model'],
      configRevision: 'rev_2',
    },
  },
  {
    type: 'bot_paused',
    name: 'BotPaused',
    category: 'bot',
    label: 'Bot paused',
    description: 'Recorded when the host commits a transition into pause; delivered after resume.',
    delivery: 'async',
    payloadSignature: `interface BotPausedEvent {
  type: 'bot_paused'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  pausedAt: string
}`,
    examplePayload: {
      type: 'bot_paused',
      eventId: 'evt_bot_paused_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      pausedAt: SAMPLE_TIME,
    },
  },
  {
    type: 'bot_resumed',
    name: 'BotResumed',
    category: 'bot',
    label: 'Bot resumed',
    description: 'Emitted when the host lifts a pause, after buffered pause observations.',
    delivery: 'async',
    payloadSignature: `interface BotResumedEvent {
  type: 'bot_resumed'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  pausedAt: string
  resumedAt: string
  pauseDurationMs: number
}`,
    examplePayload: {
      type: 'bot_resumed',
      eventId: 'evt_bot_resumed_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      pausedAt: SAMPLE_TIME,
      resumedAt: SAMPLE_TIME,
      pauseDurationMs: 60000,
    },
  },
  {
    type: 'bot_archived',
    name: 'BotArchived',
    category: 'bot',
    label: 'Bot archived',
    description: 'Recorded when the Bot leaves active service through recoverable deletion; delivered after restore.',
    delivery: 'async',
    payloadSignature: `interface BotArchivedEvent {
  type: 'bot_archived'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  archivedAt: string
}`,
    examplePayload: {
      type: 'bot_archived',
      eventId: 'evt_bot_archived_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      archivedAt: SAMPLE_TIME,
    },
  },
  {
    type: 'bot_restored',
    name: 'BotRestored',
    category: 'bot',
    label: 'Bot restored',
    description: 'Emitted when an archived Bot becomes available again, after buffered archive observations.',
    delivery: 'async',
    payloadSignature: `interface BotRestoredEvent {
  type: 'bot_restored'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  archivedAt: string
  restoredAt: string
  archiveDurationMs: number
  configRevision: string
}`,
    examplePayload: {
      type: 'bot_restored',
      eventId: 'evt_bot_restored_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      archivedAt: SAMPLE_TIME,
      restoredAt: SAMPLE_TIME,
      archiveDurationMs: 3600000,
      configRevision: 'rev_2',
    },
  },
  {
    type: 'session_created',
    name: 'SessionCreated',
    category: 'session',
    label: 'Session created',
    description: 'Emitted when a new Home or Work session receives durable identity and ownership.',
    delivery: 'async',
    payloadSignature: `interface BotSessionCreatedEvent {
  type: 'session_created'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  sessionId: string
  role: BotSessionRole
  reason: 'initial' | 'new' | 'fork' | 'replace' | 'work' | 'routine' | 'room' | 'voice' | 'restore'
  forkSourceSessionId?: string
  supervisingParentSessionId?: string
  predecessorSessionId?: string
}`,
    examplePayload: {
      type: 'session_created',
      eventId: 'evt_session_created_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      sessionId: 'sess_home_1',
      role: 'home',
      reason: 'new',
    },
  },
  {
    type: 'session_resumed',
    name: 'SessionResumed',
    category: 'session',
    label: 'Session resumed',
    description: 'Emitted when a previously unloaded session successfully resumes for execution.',
    delivery: 'async',
    payloadSignature: `interface BotSessionResumedEvent {
  type: 'session_resumed'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  sessionId: string
  role: BotSessionRole
  previousActivityAt: string | null
  reason: 'dispatch' | 'handoff' | 'interaction' | 'work_request' | 'manual'
}`,
    examplePayload: {
      type: 'session_resumed',
      eventId: 'evt_session_resumed_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      sessionId: 'sess_home_1',
      role: 'home',
      previousActivityAt: SAMPLE_TIME,
      reason: 'dispatch',
    },
  },
  {
    type: 'session_control_changed',
    name: 'SessionControlChanged',
    category: 'session',
    label: 'Session control changed',
    description: 'Emitted when a Work session changes controller or supervising parent.',
    delivery: 'async',
    payloadSignature: `interface BotSessionControlChangedEvent {
  type: 'session_control_changed'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  sessionId: string
  role: 'work'
  previousController: 'bot' | 'user'
  newController: 'bot' | 'user'
  previousParentSessionId: string | null
  newParentSessionId: string | null
  reason: 'takeover' | 'handback' | 'replace' | 'detach'
}`,
    examplePayload: {
      type: 'session_control_changed',
      eventId: 'evt_session_control_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      sessionId: 'sess_work_1',
      role: 'work',
      previousController: 'bot',
      newController: 'user',
      previousParentSessionId: 'sess_home_1',
      newParentSessionId: null,
      reason: 'takeover',
    },
  },
  {
    type: 'turn_started',
    name: 'TurnStarted',
    category: 'session',
    label: 'Turn started',
    description: 'Emitted when a session begins executing an admitted turn.',
    delivery: 'async',
    payloadSignature: `interface BotTurnStartedEvent {
  type: 'turn_started'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  sessionId: string
  role: BotSessionRole
  turnId: string
  trigger: 'message' | 'handoff' | 'work_request' | 'interaction' | 'routine' | 'host'
  requestIds: string[]
}`,
    examplePayload: {
      type: 'turn_started',
      eventId: 'evt_turn_started_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      sessionId: 'sess_home_1',
      role: 'home',
      turnId: 'turn_1',
      trigger: 'message',
      requestIds: ['req_1'],
    },
  },
  {
    type: 'turn_finished',
    name: 'TurnFinished',
    category: 'session',
    label: 'Turn finished',
    description: 'Emitted once per started turn when it reaches a terminal outcome.',
    delivery: 'async',
    payloadSignature: `interface BotTurnFinishedEvent {
  type: 'turn_finished'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  sessionId: string
  role: BotSessionRole
  turnId: string
  requestIds: string[]
  outcome: 'completed' | 'failed' | 'interrupted' | 'cancelled' | 'handoff'
  elapsedMs: number
  usage?: BotUsageSnapshot
  error?: string
}`,
    examplePayload: {
      type: 'turn_finished',
      eventId: 'evt_turn_finished_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      sessionId: 'sess_home_1',
      role: 'home',
      turnId: 'turn_1',
      requestIds: ['req_1'],
      outcome: 'completed',
      elapsedMs: 1200,
    },
  },
  {
    type: 'session_settled',
    name: 'SessionSettled',
    category: 'session',
    label: 'Session settled',
    description: 'Emitted when a session completes its lifecycle or retires through explicit replacement.',
    delivery: 'async',
    payloadSignature: `interface BotSessionSettledEvent {
  type: 'session_settled'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  sessionId: string
  role: 'home' | 'work'
  status: 'completed' | 'failed' | 'cancelled' | 'rotated' | 'replaced' | 'retired'
  reason?: 'completed' | 'failed' | 'cancelled' | 'replaced' | 'retired'
  successorSessionId?: string
  summary?: string
  settledAt: string
}`,
    examplePayload: {
      type: 'session_settled',
      eventId: 'evt_session_settled_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      sessionId: 'dry-run-session',
      role: 'work',
      status: 'completed',
      reason: 'completed',
      settledAt: SAMPLE_TIME,
    },
  },
  {
    type: 'message_received',
    name: 'MessageReceived',
    category: 'message',
    label: 'Message received',
    description: 'Emitted on the dispatch path when Home accepts a new incoming request.',
    delivery: 'dispatch',
    payloadSignature: `interface BotMessageReceivedEvent {
  type: 'message_received'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  requestId: string
  entryId: string
  taskId: string
  invocationId: string
  clientMessageId: string
  text: string
  attachments?: BotHomeAttachmentRef[]
  replyToEntryId?: string
  quoteText?: string
  quote?: BotHomeQuoteRef
  source: BotHomeRequestSource
  newContext?: boolean
  suggestionId?: string
  originEntryId?: string
  principal: BotHomePrincipal
  receivedAt: string
}`,
    examplePayload: {
      type: 'message_received',
      eventId: 'evt_message_received_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      requestId: 'req_1',
      entryId: 'entry_1',
      taskId: 'task_1',
      invocationId: 'inv_1',
      clientMessageId: 'client_1',
      text: 'ping',
      source: 'user',
      principal: { principalId: 'desktop:owner', kind: 'desktop_window' },
      receivedAt: SAMPLE_TIME,
    },
  },
  {
    type: 'message_routed',
    name: 'MessageRouted',
    category: 'message',
    label: 'Message routed',
    description: 'Emitted when a session accepts initial assignment or takes ownership through handoff.',
    delivery: 'async',
    payloadSignature: `interface BotMessageRoutedEvent {
  type: 'message_routed'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  requestId: string
  entryId: string
  sessionId: string
  reason: 'dispatch' | 'handoff'
  previousSessionId?: string
  transferReason?: string
}`,
    examplePayload: {
      type: 'message_routed',
      eventId: 'evt_message_routed_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      requestId: 'req_1',
      entryId: 'entry_1',
      sessionId: 'sess_home_1',
      reason: 'dispatch',
    },
  },
  {
    type: 'message_posted',
    name: 'MessagePosted',
    category: 'message',
    label: 'Message posted',
    description: 'Emitted when a Behavior or Home agent commits a distinct Bot post to Home.',
    delivery: 'async',
    payloadSignature: `interface BotMessagePostedEvent {
  type: 'message_posted'
  eventId: string
  botId: string
  homeId: BotHomeId
  environmentId: string
  occurredAt: string
  entryId: string
  authorKind: BotHomeAuthorKind
  authorId: string
  requestId: string | null
  replyToEntryId?: string
  sourceSessionId?: string
  hasText: boolean
  hasWidget: boolean
  widgetTemplate?: string
  artifactIds: string[]
  appViewId?: string
}`,
    examplePayload: {
      type: 'message_posted',
      eventId: 'evt_message_posted_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      entryId: 'entry_2',
      authorKind: 'bot',
      authorId: 'example-bot',
      requestId: 'req_1',
      sourceSessionId: 'sess_home_1',
      hasText: true,
      hasWidget: false,
      artifactIds: [],
    },
  },
  {
    type: 'task_finished',
    name: 'TaskFinished',
    category: 'session',
    label: 'Task finished',
    description: 'A task created by ctx.sessions.dispatch settled. Read its result with ctx.tasks.inspect(event.taskId).',
    delivery: 'async',
    payloadSignature: `interface BotTaskFinishedEvent extends BotLifecycleEventBase {
  type: 'task_finished'
  batchId: string
  taskId: string
  requestId: string
  invocationId: string
  parentInvocationId?: string
  tag?: string
  status: 'completed' | 'failed' | 'cancelled'
}`,
    examplePayload: {
      type: 'task_finished',
      eventId: 'evt_task_1',
      batchId: 'batch_1',
      botId: 'example-bot',
      homeId: SAMPLE_HOME_ID,
      environmentId: 'local',
      occurredAt: SAMPLE_TIME,
      taskId: 'task_1',
      requestId: 'req_1',
      invocationId: 'inv_1',
      tag: 'review',
      status: 'completed',
    },
  },
] as const satisfies readonly BotBehaviorEventSpec[]

export const BOT_PIPELINE_EVENT_TYPES: readonly BotPipelineEventType[] = BOT_BEHAVIOR_EVENT_REGISTRY.map(
  (item) => item.type,
)

export const BOT_BEHAVIOR_EVENT_BY_TYPE: Record<BotPipelineEventType, BotBehaviorEventSpec> = Object.fromEntries(
  BOT_BEHAVIOR_EVENT_REGISTRY.map((item) => [item.type, item]),
) as Record<BotPipelineEventType, BotBehaviorEventSpec>

const BOT_PIPELINE_EVENT_SET = new Set<string>(BOT_PIPELINE_EVENT_TYPES)

export function isBotPipelineEventType(value: unknown): value is BotPipelineEventType {
  return typeof value === 'string' && BOT_PIPELINE_EVENT_SET.has(value)
}

export interface BotBehaviorEventDeliveryRecord {
  eventId: string
  botId: string
  homeId: BotHomeId
  eventType: BotPipelineEventType
  sessionId?: string
  payload: BotBehaviorEvent
  status: 'pending' | 'buffered_paused' | 'buffered_archived' | 'delivered' | 'failed'
  attempts: number
  lastError?: string
  createdAt: string
  updatedAt: string
}
