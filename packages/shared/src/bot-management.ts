import type { BotSpec, BotSummary } from './bot'

/** Desktop UI only: these channels are not agent tools or node RPC. */
export const BOT_CHANNELS = {
  list: 'bots:list',
  openHome: 'bots:open-home',
  rotateHome: 'bots:rotate-home',
  update: 'bots:update',
  delete: 'bots:delete',
  setPaused: 'bots:set-paused',
  setReviewEnabled: 'bots:set-review-enabled',
  /** main → renderer: some bot's row changed; re-read the list. */
  changed: 'bots:changed',
} as const

export interface BotHomeThreadRef {
  botId: string
  sessionId: string
  projectPath: string
}

export interface BotManagementAPI {
  list(): Promise<BotSummary[]>
  /** The bot's Home Thread, created when it has none. */
  openHome(botId: string): Promise<BotHomeThreadRef>
  /** `/new`: start a fresh Home Thread. */
  rotateHome(botId: string): Promise<BotHomeThreadRef>
  /** A definition the user edited on the Bots page; the page is the confirmation. */
  update(input: { id: string; spec: BotSpec }): Promise<BotSummary>
  delete(botId: string): Promise<void>
  setPaused(botId: string, paused: boolean): Promise<void>
  setReviewEnabled(botId: string, enabled: boolean): Promise<void>
  onChanged(listener: () => void): () => void
}
