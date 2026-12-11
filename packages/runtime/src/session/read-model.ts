import { randomUUID } from 'node:crypto'
import {
  applyEventToSession,
  createDefaultChatCoreSession,
  createStreamingToolInputStore,
  type ChatCorePorts,
  type ChatCoreSession,
} from '@superone/chat-core'
import type { ChatMessage, HarnessId, ModelOption } from '@superone/shared/agent-types'
import {
  SESSION_DURABLE_EVENT,
  committedStreamingMessage,
  type EnvironmentEventEnvelope,
  type SessionLoadResult,
  type SessionLoadRequest,
} from '@superone/shared/environment'
import { activeTurnOutsidePage, sessionMessageRange } from '@superone/shared/environment/session-message-range'
import { createNodeSessionEventMapper, type NodeSessionEventMapper } from '@superone/shared/node-session-event-map'
import { sessionMessageBlocksToChatMessages } from '@superone/shared/node-message-catalog'
import { nodePendingInteractionFields } from '@superone/shared/node-session-messages'
import type { TransactionalSqliteDatabase } from '../sqlite'
import { arrayTranscript, sqliteTranscript, type TranscriptAccess } from '../stream/delivery/transcript-access'
import type { EventLog } from './event-log'
import { buildSessionMessageCatalog } from './message-catalog'
import type { NodeSessionRecord } from './types'
import { recordSessionUsage } from './usage-stats'

/** Idle sessions kept reduced in memory; others reload from their checkpoint. */
const MAX_IDLE_SESSIONS = 64

interface LoadedSession {
  mapper: NodeSessionEventMapper
  core: ChatCoreSession
  /** Highest version reduced into `core`. */
  applied: number
  /** Each stored message as last written, to write only what changed. */
  stored: Map<string, ChatMessage>
  storedOrder: string[]
}

/**
 * The node's read model: every session event reduced by the same chat reducer
 * the desktop and phone run, so a snapshot is what a client that saw every
 * event would show. It keeps each session in memory, including a message still
 * streaming, and checkpoints committed messages and the session state in the
 * transaction of the event that commits them. After a restart a session loads
 * from its checkpoint and replays the durable events above it; one with no
 * checkpoint (written before the read model existed) is built once from its
 * message catalog.
 */
export class SessionReadModel {
  private readonly sessions = new Map<string, LoadedSession>()
  private readonly ports: ChatCorePorts

  constructor(
    private readonly db: TransactionalSqliteDatabase,
    private readonly log: EventLog,
    private readonly records: { get(sessionId: string): NodeSessionRecord | null },
    now: () => number = Date.now,
  ) {
    this.ports = { now, id: (prefix) => `${prefix}${randomUUID()}`, streaming: createStreamingToolInputStore() }
  }

  /** Reduces one event; the log calls it before publishing (inside the transaction for durable ones). */
  apply(envelope: EnvironmentEventEnvelope): void {
    if (envelope.aggregateType !== 'session') return
    const sessionId = envelope.aggregateId
    if (envelope.eventType === SESSION_DURABLE_EVENT.removed) {
      this.forget(sessionId)
      return
    }
    const session = this.load(sessionId)
    if ((envelope.sessionVersion ?? 0) <= session.applied) return
    this.reduce(session, envelope)
    if (!envelope.ephemeral && committedStreamingMessage(envelope.eventType, envelope.payload) !== undefined) {
      this.checkpoint(sessionId, session)
    }
  }

  /** The session's state and newest messages (or those before `before`), at its current version. */
  snapshot(sessionId: string, page?: Omit<SessionLoadRequest, 'sessionId'>): SessionLoadResult {
    const session = this.load(sessionId)
    const { messages, ...state } = this.withAcpNames(sessionId, session.core)
    const { start, end } = sessionMessageRange(messages, page)
    const activeTurn = page?.includeState === false ? [] : activeTurnOutsidePage(messages, { start, end })
    return {
      sessionId,
      state: page?.includeState === false ? {} : state as unknown as Record<string, unknown>,
      messages: messages.slice(start, end),
      ...(activeTurn.length ? { activeTurn } : {}),
      before: start > 0 ? start : null,
      after: end < messages.length ? end : null,
      cursor: { sequence: this.log.headSequence(), epoch: this.log.epoch, version: session.applied },
    }
  }

  /** The session's message still streaming, if any. */
  streamingMessageId(sessionId: string): string | null {
    return this.load(sessionId).core.messages.findLast((message) => message.status === 'streaming')?.id ?? null
  }

  /** Every message of the session, oldest first. */
  messages(sessionId: string): ChatMessage[] {
    return this.load(sessionId).core.messages
  }

  detailMessage(sessionId: string, messageId: string): ChatMessage | null {
    const loaded = this.sessions.get(sessionId)
    if (loaded) return loaded.core.messages.find(message => message.id === messageId) ?? null
    const checkpoint = this.db.prepare('SELECT applied_version FROM session_read_models WHERE session_id = ?')
      .get(sessionId) as { applied_version: number } | undefined
    if (!checkpoint || this.log.hasSessionEventsAfter(sessionId, checkpoint.applied_version)) {
      return this.messages(sessionId).find(message => message.id === messageId) ?? null
    }
    const row = this.db.prepare('SELECT message_json FROM session_messages WHERE session_id = ? AND message_id = ?')
      .get(sessionId, messageId) as { message_json: string } | undefined
    return row ? JSON.parse(row.message_json) as ChatMessage : null
  }

  /** Metadata uses the same projection as history, without loading cold message bodies. */
  messageCount(sessionId: string): number {
    const loaded = this.sessions.get(sessionId)
    if (loaded) return loaded.core.messages.length
    const checkpoint = this.db.prepare(`SELECT applied_version FROM session_read_models WHERE session_id = ?`)
      .get(sessionId) as { applied_version: number } | undefined
    if (checkpoint?.applied_version === this.log.sessionVersion(sessionId)) {
      return (this.db.prepare(`SELECT COUNT(*) AS count FROM session_messages WHERE session_id = ?`)
        .get(sessionId) as { count: number }).count
    }
    // Old sessions without a checkpoint, or interrupted turns with later events,
    // must reduce those events once before their count is authoritative.
    return this.load(sessionId).core.messages.length
  }

  private forget(sessionId: string): void {
    this.sessions.delete(sessionId)
    this.db.prepare(`DELETE FROM session_messages WHERE session_id = ?`).run(sessionId)
    this.db.prepare(`DELETE FROM session_read_models WHERE session_id = ?`).run(sessionId)
  }

  private reduce(session: LoadedSession, envelope: EnvironmentEventEnvelope): void {
    for (const event of session.mapper.map(envelope)) {
      session.core = { ...session.core, ...applyEventToSession(session.core, event, this.ports) }
      if (event.type === 'acp_models' && (event.status ?? 'ready') === 'ready' && event.models.length > 0) {
        const agentId = event.agentId || session.core.acpAgentId || this.records.get(envelope.aggregateId)?.acpAgentId
        if (agentId) this.rememberAcpModels(envelope.aggregateId, agentId, event.models, event.configId)
      }
    }
    session.applied = envelope.sessionVersion ?? session.applied
  }

  /** Last ready ACP catalog for an agent. A cold open uses it when the checkpoint has no names. */
  private rememberAcpModels(sessionId: string, agentId: string, models: ModelOption[], configId: string | null): void {
    this.db.prepare(
      `INSERT INTO acp_agent_models (agent_id, models_json, config_id, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(agent_id) DO UPDATE SET models_json = excluded.models_json, config_id = excluded.config_id, updated_at = excluded.updated_at`,
    ).run(agentId, JSON.stringify(models), configId, Date.now())
    this.db.prepare(
      `INSERT INTO acp_session_agents (session_id, agent_id) VALUES (?, ?)
       ON CONFLICT(session_id) DO UPDATE SET agent_id = excluded.agent_id`,
    ).run(sessionId, agentId)
  }

  private cachedAcpModels(agentId: string | null): { models: ModelOption[]; configId: string | null } | null {
    if (!agentId) return null
    const row = this.db.prepare(`SELECT models_json, config_id FROM acp_agent_models WHERE agent_id = ?`).get(agentId) as
      | { models_json: string; config_id: string | null }
      | undefined
    if (!row) return null
    try {
      const models = JSON.parse(row.models_json) as ModelOption[]
      return Array.isArray(models) && models.length > 0 ? { models, configId: row.config_id } : null
    } catch {
      return null
    }
  }

  private agentFor(sessionId: string, core: ChatCoreSession): string | null {
    const bound = this.db.prepare(`SELECT agent_id FROM acp_session_agents WHERE session_id = ?`).get(sessionId) as { agent_id: string } | undefined
    return this.records.get(sessionId)?.acpAgentId || core.acpAgentId || bound?.agent_id || null
  }

  /** Display names for a cold ACP session whose checkpoint never stored `acp_models`. */
  private withAcpNames(sessionId: string, core: ChatCoreSession): ChatCoreSession {
    if (core.acpModels.length > 0) return core
    const cached = this.cachedAcpModels(this.agentFor(sessionId, core))
    if (!cached) return core
    return {
      ...core,
      acpModels: cached.models,
      acpModelsStatus: 'ready',
      acpModelConfigId: cached.configId,
      acpModelsError: null,
    }
  }

  /**
   * A transcript window. A cold session whose checkpoint is current is read by
   * index: nothing is reduced, so its rows equal a full load's, and they are
   * neither cached nor checkpointed. A session in memory, one with no
   * checkpoint, or one with events after its checkpoint (a turn that did not
   * finish) uses the complete session.
   */
  openWindow(sessionId: string, includeState: boolean): {
    transcript: TranscriptAccess
    state: Record<string, unknown>
    cursor: SessionLoadResult['cursor']
  } {
    const checkpoint = this.sessions.has(sessionId) ? undefined : this.db
      .prepare(`SELECT applied_version, state_json FROM session_read_models WHERE session_id = ?`)
      .get(sessionId) as { applied_version: number; state_json: string } | undefined
    const current = checkpoint && !this.log.hasSessionEventsAfter(sessionId, checkpoint.applied_version)
    if (!checkpoint || !current) {
      const session = this.load(sessionId)
      return {
        transcript: arrayTranscript(session.core.messages),
        state: includeState ? coreState(this.withAcpNames(sessionId, session.core)) : {},
        cursor: { sequence: this.log.headSequence(), epoch: this.log.epoch, version: session.applied },
      }
    }
    const core: ChatCoreSession = this.withAcpNames(sessionId, { ...createDefaultChatCoreSession(), ...JSON.parse(checkpoint.state_json), messages: [] })
    return {
      transcript: sqliteTranscript<{ message_json: string; sort_order: number }>(this.db, {
        table: 'session_messages', idColumn: 'message_id', columns: 'message_json, sort_order', sessionId,
        parse: (row) => JSON.parse(row.message_json) as ChatMessage,
        boundarySql: `SELECT message_json, sort_order FROM session_messages WHERE session_id = ? AND instr(message_json, '"transcriptBoundary"') > 0 ORDER BY sort_order ASC`,
      }),
      state: includeState ? coreState(core) : {},
      cursor: { sequence: this.log.headSequence(), epoch: this.log.epoch, version: checkpoint.applied_version },
    }
  }

  private load(sessionId: string): LoadedSession {
    const loaded = this.sessions.get(sessionId)
    if (loaded) {
      // Most recently used last, for eviction.
      this.sessions.delete(sessionId)
      this.sessions.set(sessionId, loaded)
      return loaded
    }
    this.evictIdle()
    const record = this.records.get(sessionId)
    const providerId = record?.harnessId ?? 'claude'
    const mapper = createNodeSessionEventMapper({ sessionId, providerId })
    const checkpoint = this.db
      .prepare(`SELECT applied_version, state_json FROM session_read_models WHERE session_id = ?`)
      .get(sessionId) as { applied_version: number; state_json: string } | undefined

    let session: LoadedSession
    if (checkpoint) {
      const rows = this.db
        .prepare(`SELECT message_json FROM session_messages WHERE session_id = ? ORDER BY sort_order ASC`)
        .all(sessionId) as Array<{ message_json: string }>
      const messages = rows.map((row) => JSON.parse(row.message_json) as ChatMessage)
      session = {
        mapper,
        core: { ...createDefaultChatCoreSession(), ...JSON.parse(checkpoint.state_json), messages },
        applied: checkpoint.applied_version,
        stored: new Map(messages.map((message) => [message.id, message])),
        storedOrder: messages.map((message) => message.id),
      }
      this.sessions.set(sessionId, session)
      // Durable events after the checkpoint: a turn's finished tools, its interruption.
      for (const envelope of this.log.listForSession(sessionId, Number.MAX_SAFE_INTEGER, session.applied)) {
        this.reduce(session, envelope)
      }
      return session
    }

    // Built once from the durable log as the desktop showed it before the read model.
    const events = this.log.listForSession(sessionId, Number.MAX_SAFE_INTEGER)
    const pending = nodePendingInteractionFields(record?.pendingInteraction)
    const core: ChatCoreSession = {
      ...createDefaultChatCoreSession(),
      sessionProvider: providerId as HarnessId,
      preferredProvider: providerId as HarnessId,
      claudeFastMode: record?.claudeFastMode ?? undefined,
      messages: record ? sessionMessageBlocksToChatMessages(buildSessionMessageCatalog(record, events), providerId) : [],
      status: record?.status === 'streaming' ? 'streaming' : 'idle',
      ...pending,
    }
    session = {
      mapper,
      core,
      applied: events.at(-1)?.sessionVersion ?? 0,
      stored: new Map(),
      storedOrder: [],
    }
    this.sessions.set(sessionId, session)
    this.checkpoint(sessionId, session)
    return session
  }

  /** Drops the least recently used idle sessions; a streaming one keeps content no checkpoint has. */
  private evictIdle(): void {
    let idle = 0
    for (const session of this.sessions.values()) if (session.core.status !== 'streaming') idle++
    for (const [id, session] of this.sessions) {
      if (idle < MAX_IDLE_SESSIONS) return
      if (session.core.status === 'streaming') continue
      this.sessions.delete(id)
      idle--
    }
  }

  private checkpoint(sessionId: string, session: LoadedSession): void {
    const { messages, ...state } = session.core
    const order = messages.map((message) => message.id)
    const appendsOnly = session.storedOrder.every((id, i) => order[i] === id)
    this.db.transaction(() => {
      if (!appendsOnly) {
        this.db.prepare(`DELETE FROM session_messages WHERE session_id = ?`).run(sessionId)
        session.stored.clear()
      }
      const write = this.db.prepare(
        `INSERT OR REPLACE INTO session_messages (session_id, message_id, sort_order, message_json) VALUES (?, ?, ?, ?)`,
      )
      messages.forEach((message, i) => {
        if (session.stored.get(message.id) === message) return
        write.run(sessionId, message.id, i, JSON.stringify(message))
        session.stored.set(message.id, message)
      })
      this.db
        .prepare(
          `INSERT OR REPLACE INTO session_read_models (session_id, applied_version, state_json, updated_at) VALUES (?, ?, ?, ?)`,
        )
        .run(sessionId, session.applied, JSON.stringify(state), Date.now())
      const record = this.records.get(sessionId)
      if (record) recordSessionUsage(this.db, sessionId, record, messages)
    })()
    session.storedOrder = order
  }
}

function coreState(core: ChatCoreSession): Record<string, unknown> {
  const { messages: _messages, ...state } = core
  return state as unknown as Record<string, unknown>
}

/** The `SessionRuntime` read-model option over a SQLite log: the log applies every event to it. */
export function sessionReadModel(db: TransactionalSqliteDatabase, log: EventLog) {
  return (records: { get(sessionId: string): NodeSessionRecord | null }): SessionReadModel => {
    const readModel = new SessionReadModel(db, log, records)
    log.setApplier((envelope) => readModel.apply(envelope))
    return readModel
  }
}
