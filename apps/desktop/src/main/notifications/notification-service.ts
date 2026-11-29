/**
 * Policy + dispatch: the one place that decides whether an AgentEvent becomes a
 * user-facing notification, and fans the result to every registered channel.
 *
 * Deliberately free of Electron imports — the window-focus check and the clock
 * are injected — so the whole policy is unit-testable without an app instance.
 */

import type { AgentEvent } from '@superone/shared/agent-types'
import type { NotificationIntent, NotificationSettings } from '@superone/shared/notifications'
import { isNotificationChannelEnabled, isNotificationKindEnabled } from '@superone/shared/notifications'
import log from '../logger'
import type { NotificationChannel } from './notification-channel'
import {
  RunTracker,
  intentForEvent,
  stalledIntent,
  stalledIntentId,
  withdrawIdForEvent,
  withSessionDescription,
  type IntentContext,
  type NotificationSessionDescription,
} from './notification-intent'

export interface NotificationServiceDeps {
  readSettings(): NotificationSettings
  /**
   * True when any SuperOne window has OS focus. The chosen policy is
   * whole-app: if the user is looking at SuperOne at all, the in-app UI is
   * enough and a system banner would be redundant noise.
   */
  isAppFocused(): boolean
  /**
   * True while any paired phone holds a live transport to this host. The user
   * chose to be reached on the phone, whose UI already surfaces the request;
   * a desktop banner on top of that is noise. Coarse by design — "connected"
   * is not "in the foreground" — and accepted as such until a mobile push
   * channel exists.
   */
  hasMobileOnline(): boolean
  describeSession(sessionId: string, projectPath?: string): NotificationSessionDescription | undefined | Promise<NotificationSessionDescription | undefined>
  t: IntentContext['t']
  now?: () => number
  /**
   * The bot a session belongs to (docs/features/bots.md §Reaching the user).
   * A bot's turns raise no `completed` banner — its unread count is the
   * signal — and its pending interactions reach the user like `notify_user`.
   */
  botForSession?(sessionId: string): { botId: string; name: string } | null
}

/** A looping bot cannot flood the user: at most this many `notify_user` messages per window. */
export const BOT_NOTIFY_ALLOWANCE = 5
export const BOT_NOTIFY_WINDOW_MS = 30 * 60_000

export type BotNotifyOutcome = 'delivered' | 'limited' | 'disabled'

export class NotificationService {
  private readonly channels: NotificationChannel[] = []
  /**
   * Notification ids currently outstanding. Doubles as the dedupe set: pending
   * interactions are replayed verbatim on reconnect / window reopen, and
   * without this every reconnect would re-ring the same permission gate.
   */
  private readonly active = new Map<string, symbol>()
  private readonly runs = new RunTracker()
  private readonly now: () => number
  private readonly botNotices = new Map<string, number[]>()

  constructor(private readonly deps: NotificationServiceDeps) {
    this.now = deps.now ?? Date.now
  }

  registerChannel(channel: NotificationChannel): () => void {
    this.channels.push(channel)
    return () => {
      const i = this.channels.indexOf(channel)
      if (i >= 0) this.channels.splice(i, 1)
    }
  }

  /**
   * Feed every event that reaches the renderer through here. Cheap for the
   * ~99% of events that are not interactions: one switch on `event.type`.
   */
  handleEvent(event: AgentEvent): void {
    // Observed unconditionally, before any early return: the tracker must see
    // the stream open even when notifications are switched off, or a run that
    // started disabled and ended enabled would never ring.
    const runCompleted = this.runs.observe(event)

    const withdrawId = withdrawIdForEvent(event)
    if (withdrawId) {
      this.withdraw(withdrawId)
      return
    }

    const settings = this.deps.readSettings()
    if (!settings.enabled) return

    const intent = intentForEvent(event, { ...this.intentContext(), runCompleted })
    if (!intent) return
    const bot = this.deps.botForSession?.(intent.sessionId)
    if (bot) {
      // Nothing rings when a bot finishes; a bot that is waiting reaches the user wherever they are.
      if (intent.kind === 'completed') return
      this.raise({ ...intent, title: bot.name, urgent: true }, settings)
      return
    }
    this.raise(intent, settings)
  }

  /**
   * `notify_user`: the bot cannot continue without the user. The sender shown
   * is the bot's name; the click opens its Home Thread.
   */
  notifyAgent(input: { botId: string; botName: string; sessionId: string; projectPath?: string; message: string }): BotNotifyOutcome {
    const settings = this.deps.readSettings()
    if (!isNotificationKindEnabled(settings, 'agent')) return 'disabled'
    const now = this.now()
    const recent = (this.botNotices.get(input.botId) ?? []).filter((at) => now - at < BOT_NOTIFY_WINDOW_MS)
    if (recent.length >= BOT_NOTIFY_ALLOWANCE) {
      this.botNotices.set(input.botId, recent)
      log.warn('[notifications] bot %s is over its allowance; notify_user dropped', input.botId)
      return 'limited'
    }
    this.botNotices.set(input.botId, [...recent, now])
    const intent: NotificationIntent = {
      id: `agent:${input.botId}:${now}`,
      kind: 'agent',
      sessionId: input.sessionId,
      ...(input.projectPath ? { projectPath: input.projectPath } : {}),
      title: input.botName,
      body: input.message,
      createdAt: now,
      urgent: true,
    }
    this.active.set(intent.id, Symbol())
    this.dispatch(intent, settings)
    return 'delivered'
  }

  /** A collaboration child stuck mid-run; see `CollaborationChildMonitor`. */
  notifyStalled(sessionId: string): void {
    this.raise(stalledIntent(sessionId, this.intentContext()), this.deps.readSettings())
  }

  clearStalled(sessionId: string): void {
    this.withdraw(stalledIntentId(sessionId))
  }

  private intentContext(): IntentContext {
    // Resolve metadata only after policy admits a real notification.
    return { t: this.deps.t, describeSession: () => undefined, now: this.now }
  }

  private raise(intent: NotificationIntent, settings: NotificationSettings): void {
    if (!isNotificationKindEnabled(settings, intent.kind)) return
    if (this.active.has(intent.id)) return

    // Claim the slot even when suppressed. Pending interactions are replayed
    // verbatim on every reconnect, so a request the user already saw in-app
    // must not ring later just because the window happens to be blurred by
    // then — that reads as a banner arriving out of nowhere.
    const generation = Symbol()
    this.active.set(intent.id, generation)
    // Logged, not silent: "why did I not get a notification" is the first
    // question this feature will ever be debugged for.
    if (intent.urgent) {
      this.dispatch(intent, settings)
      return
    }
    if (this.deps.isAppFocused()) {
      log.info('[notifications] suppressed (app focused) kind=%s id=%s', intent.kind, intent.id)
      return
    }
    if (this.deps.hasMobileOnline()) {
      log.info('[notifications] suppressed (mobile online) kind=%s id=%s', intent.kind, intent.id)
      return
    }

    const deliver = (info: NotificationSessionDescription | undefined) => {
      // Resolution may finish after the user answered, another run started,
      // or dispose. Reusing the same id must not revive the old notification.
      if (this.active.get(intent.id) !== generation) return
      if (!isNotificationKindEnabled(this.deps.readSettings(), intent.kind)) return
      if (this.deps.isAppFocused() || this.deps.hasMobileOnline()) return
      this.dispatch(withSessionDescription(intent, info, this.deps.t), this.deps.readSettings())
    }
    const failed = (err: unknown) => {
      log.warn('[notifications] session lookup failed id=%s: %s', intent.id, err instanceof Error ? err.message : String(err))
      deliver(undefined)
    }
    try {
      const info = this.deps.describeSession(intent.sessionId, intent.projectPath)
      if (info instanceof Promise) void info.then(deliver, failed)
      else deliver(info)
    } catch (err) {
      failed(err)
    }
  }

  private dispatch(intent: NotificationIntent, settings: NotificationSettings): void {
    for (const channel of this.channels) {
      if ((channel.urgentOnly && !intent.urgent) || !isNotificationChannelEnabled(settings, channel.id) || !channel.isAvailable()) continue
      try {
        // A channel may deliver asynchronously (a push round-trip); a failure
        // in one channel must not stop the others.
        void Promise.resolve(channel.deliver(intent)).catch((err) => {
          log.warn('[notifications] channel %s deliver failed: %s', channel.id, err instanceof Error ? err.message : String(err))
        })
      } catch (err) {
        log.warn('[notifications] channel %s threw: %s', channel.id, err instanceof Error ? err.message : String(err))
      }
    }
  }

  /**
   * A test from the settings page: one channel, its switch ignored, its error
   * returned so the page can show it.
   */
  async testChannel(channelId: string, intent: NotificationIntent): Promise<void> {
    const channel = this.channels.find((item) => item.id === channelId)
    if (!channel) throw new Error(`Unknown notification channel: ${channelId}`)
    if (!channel.isAvailable()) throw Object.assign(new Error('This channel is not set up yet.'), { code: 'failed_precondition' })
    await channel.deliver(intent)
  }

  private withdraw(id: string): void {
    if (!this.active.delete(id)) return
    for (const channel of this.channels) {
      try {
        channel.withdraw(id)
      } catch (err) {
        log.warn('[notifications] channel %s withdraw failed: %s', channel.id, err instanceof Error ? err.message : String(err))
      }
    }
  }

  dispose(): void {
    for (const channel of this.channels) channel.dispose?.()
    this.channels.length = 0
    this.active.clear()
  }
}
