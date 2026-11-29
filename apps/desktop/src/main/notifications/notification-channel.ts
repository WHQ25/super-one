/**
 * Dispatch layer contract.
 *
 * A channel is a *transport*, not a policy: by the time `deliver` is called the
 * service has already decided the user should be interrupted. A channel only
 * decides whether it can physically deliver (`isAvailable`) and how.
 *
 * Besides the desktop banner, `remote-notification-channels.ts` reaches the
 * user away from this machine: phone push (relay → Expo → APNs/FCM), an IM
 * webhook, and a Twilio text or call.
 */

import type { NotificationIntent } from '@superone/shared/notifications'

export interface NotificationChannel {
  /** Stable id for logging and (later) per-channel settings. */
  readonly id: string

  /**
   * Delivers only urgent intents (a bot asking for the user). A channel that
   * reaches the user away from this machine would be noise for every prompt.
   */
  readonly urgentOnly?: boolean

  /**
   * Whether this channel can deliver right now. Checked per intent, not once at
   * startup: OS permission can be revoked, and a push channel has no target
   * until a device pairs.
   */
  isAvailable(): boolean

  deliver(intent: NotificationIntent): void | Promise<void>

  /**
   * Retract an already-delivered notification (the human answered elsewhere).
   * Must be a no-op for unknown ids — resolutions routinely arrive for
   * interactions that were never notified (e.g. answered while focused).
   */
  withdraw(id: string): void

  /** Drop all state on shutdown. */
  dispose?(): void
}
