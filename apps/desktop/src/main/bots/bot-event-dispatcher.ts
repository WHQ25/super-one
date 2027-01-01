import type {
  BotBehaviorEvent,
  BotBehaviorEventDeliveryRecord,
  BotPipelineEventType,
} from '@superone/shared/bot-program'
import type { BotBehaviorsService, PipelineExecutionHooks } from './bot-behaviors-service'
import type { BotHomeService } from './bot-home-service'

export interface BotEventBotState {
  exists: boolean
  local: boolean
  paused: boolean
  archived: boolean
  canRun: boolean
}

export interface BotEventDispatcherDeps {
  home: BotHomeService
  behaviors: BotBehaviorsService
  resolveBotState: (botId: string) => BotEventBotState | null
  commitHomePost: (
    botId: string,
    payload: unknown,
    options?: { suppressPostedEvent?: boolean; sessionId?: string },
  ) => Promise<unknown>
}

const BOT_LIFECYCLE_EVENTS = new Set<BotPipelineEventType>([
  'bot_created',
  'bot_updated',
  'bot_paused',
  'bot_resumed',
  'bot_archived',
  'bot_restored',
])

export class BotEventDispatcher {
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly inFlight = new Set<Promise<unknown>>()
  private readonly activeEventIds = new Set<string>()
  private disposed = false

  constructor(private readonly deps: BotEventDispatcherDeps) {}

  private enqueueWork<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(fn)
    this.queues.set(key, next)
    this.inFlight.add(next)
    const cleanup = () => {
      this.inFlight.delete(next)
      if (this.queues.get(key) === next) this.queues.delete(key)
    }
    next.then(cleanup, cleanup)
    return next
  }

  private queueKeyFor(event: Pick<BotBehaviorEvent, 'botId' | 'type' | 'sessionId'>): string {
    if (BOT_LIFECYCLE_EVENTS.has(event.type)) {
      return `lifecycle:${event.botId}`
    }
    if (event.sessionId) {
      return `session:${event.botId}:${event.sessionId}`
    }
    return `home:${event.botId}`
  }

  private async deliverRecord(record: BotBehaviorEventDeliveryRecord): Promise<void> {
    if (this.disposed || this.activeEventIds.has(record.eventId)) return
    const currentStatus = this.deps.home.getBehaviorEventStatus(record.eventId)
    if (currentStatus !== 'pending') return

    const state = this.deps.resolveBotState(record.botId)
    if (!state || !state.exists || !state.local) return
    if (state.archived) {
      this.deps.home.markBehaviorEventStatus(record.eventId, 'buffered_archived')
      return
    }
    if (state.paused) {
      this.deps.home.markBehaviorEventStatus(record.eventId, 'buffered_paused')
      return
    }
    if (!state.canRun) return

    this.activeEventIds.add(record.eventId)
    try {
      const sub = typeof this.deps.behaviors.resolveSubscribedRuntimeDir === 'function'
        ? await this.deps.behaviors.resolveSubscribedRuntimeDir(record.botId, record.eventType)
        : { subscribed: await this.deps.behaviors.hasEventSubscription(record.botId, record.eventType) }
      if (this.disposed) return
      if (!sub.subscribed) {
        this.deps.home.markBehaviorEventStatus(record.eventId, 'delivered')
        return
      }

      const freshState = this.deps.resolveBotState(record.botId)
      if (!freshState || !freshState.exists || !freshState.local) return
      if (freshState.archived) {
        this.deps.home.markBehaviorEventStatus(record.eventId, 'buffered_archived')
        return
      }
      if (freshState.paused) {
        this.deps.home.markBehaviorEventStatus(record.eventId, 'buffered_paused')
        return
      }
      if (!freshState.canRun) return

      const eventSessionId = record.sessionId ?? (typeof record.payload?.sessionId === 'string' ? record.payload.sessionId : undefined)
      const hooks: PipelineExecutionHooks = {
        ...(sub.runtimeDir ? { runtimeDir: sub.runtimeDir } : {}),
        homePost: (payload) =>
          this.deps.commitHomePost(record.botId, payload, {
            suppressPostedEvent: record.eventType === 'message_posted',
            ...(eventSessionId ? { sessionId: eventSessionId } : {}),
          }),
      }

      try {
        const result = await this.deps.behaviors.executePipeline(
          record.botId,
          record.eventType,
          record.payload,
          hooks,
        )
        if (result.error || result.pipelineError) {
          this.deps.home.markBehaviorEventStatus(
            record.eventId,
            'failed',
            result.error ?? 'Pipeline execution failed',
          )
        } else {
          this.deps.home.markBehaviorEventStatus(record.eventId, 'delivered')
        }
      } catch (err) {
        this.deps.home.markBehaviorEventStatus(
          record.eventId,
          'failed',
          err instanceof Error ? err.message : String(err),
        )
      }
    } finally {
      this.activeEventIds.delete(record.eventId)
    }
  }

  emit(event: BotBehaviorEvent): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (event.type === 'message_received') return Promise.resolve()

    if (event.type === 'bot_paused') {
      if (event.environmentId !== 'local') return Promise.resolve()
      const state = this.deps.resolveBotState(event.botId)
      if (state && !state.local) return Promise.resolve()
      this.deps.home.enqueueBehaviorEvent(event, 'buffered_paused')
      return Promise.resolve()
    }

    if (event.type === 'bot_archived') {
      if (event.environmentId !== 'local') return Promise.resolve()
      const state = this.deps.resolveBotState(event.botId)
      if (state && !state.local) return Promise.resolve()
      this.deps.home.enqueueBehaviorEvent(event, 'buffered_archived')
      return Promise.resolve()
    }

    if (event.type === 'bot_resumed') {
      return this.enqueueWork(`lifecycle:${event.botId}`, async () => {
        const state = this.deps.resolveBotState(event.botId)
        if (!state || !state.exists || !state.local) return
        if (state.archived || state.paused) return
        const subscribed = await this.deps.behaviors.hasEventSubscription(event.botId, 'bot_resumed')
        if (this.disposed) return
        const freshState = this.deps.resolveBotState(event.botId)
        if (!freshState || !freshState.exists || !freshState.local) return
        if (freshState.archived) {
          if (subscribed) this.deps.home.enqueueBehaviorEvent(event, 'buffered_archived')
          return
        }
        if (freshState.paused) {
          if (subscribed) this.deps.home.enqueueBehaviorEvent(event, 'buffered_paused')
          return
        }
        this.deps.home.releaseBufferedBehaviorEvents(event.botId, 'buffered_paused')
        if (subscribed) {
          this.deps.home.enqueueBehaviorEvent(event, 'pending')
        }
        await this.flushPendingUnlocked(event.botId)
      })
    }

    if (event.type === 'bot_restored') {
      return this.enqueueWork(`lifecycle:${event.botId}`, async () => {
        const state = this.deps.resolveBotState(event.botId)
        if (!state || !state.exists || !state.local) return
        if (state.archived) return
        const subscribed = await this.deps.behaviors.hasEventSubscription(event.botId, 'bot_restored')
        if (this.disposed) return
        const freshState = this.deps.resolveBotState(event.botId)
        if (!freshState || !freshState.exists || !freshState.local) return
        if (freshState.archived) {
          if (subscribed) this.deps.home.enqueueBehaviorEvent(event, 'buffered_archived')
          return
        }
        if (freshState.paused) {
          if (subscribed) this.deps.home.enqueueBehaviorEvent(event, 'buffered_paused')
          return
        }
        this.deps.home.releaseBufferedBehaviorEvents(event.botId, 'buffered_archived')
        if (subscribed) {
          this.deps.home.enqueueBehaviorEvent(event, 'pending')
        }
        await this.flushPendingUnlocked(event.botId)
      })
    }

    const queueKey = this.queueKeyFor(event)
    return this.enqueueWork(queueKey, async () => {
      const state = this.deps.resolveBotState(event.botId)
      if (!state || !state.local) return
      const subscribed = await this.deps.behaviors.hasEventSubscription(event.botId, event.type)
      if (this.disposed || !subscribed) return
      const freshState = this.deps.resolveBotState(event.botId)
      if (!freshState || !freshState.exists || !freshState.local) return
      if (freshState.archived) {
        this.deps.home.enqueueBehaviorEvent(event, 'buffered_archived')
        return
      }
      if (freshState.paused) {
        this.deps.home.enqueueBehaviorEvent(event, 'buffered_paused')
        return
      }
      const { record, inserted } = this.deps.home.enqueueBehaviorEvent(event, 'pending')
      if (!inserted) return
      await this.deliverRecord(record)
    })
  }

  private async flushPendingUnlocked(botId: string): Promise<void> {
    const records = this.deps.home.listPendingBehaviorEvents(botId, ['pending'])
    for (const record of records) {
      if (this.disposed) return
      if (this.activeEventIds.has(record.eventId)) continue
      if (BOT_LIFECYCLE_EVENTS.has(record.eventType)) {
        await this.deliverRecord(record)
      } else {
        const key = this.queueKeyFor({
          botId: record.botId,
          type: record.eventType,
          sessionId: record.sessionId ?? record.payload?.sessionId,
        })
        await this.enqueueWork(key, () => this.deliverRecord(record))
      }
    }
  }

  flushPending(botId: string): Promise<void> {
    if (this.disposed) return Promise.resolve()
    return this.enqueueWork(`lifecycle:${botId}`, () => this.flushPendingUnlocked(botId))
  }

  onBotPurged(botId: string): void {
    this.deps.home.discardBehaviorEvents(botId)
  }

  async whenIdle(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight])
    }
  }

  dispose(): void {
    this.disposed = true
  }
}
