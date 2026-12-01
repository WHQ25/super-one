/**
 * Which bots the desktop they live on has paused (docs/features/bots.md
 * §Pausing a bot). This node runs a bot's sessions without knowing the bot's
 * state, so the desktop says it (`bot.setPaused`) and this node keeps it
 * across restarts: a paused bot's sessions take no turn of their own here.
 */

import type { NodeDatabase } from '../db/database'

export class NodeBotPauses {
  private readonly paused = new Map<string, number>()

  constructor(private readonly db: NodeDatabase) {
    db.exec('CREATE TABLE IF NOT EXISTS bot_pauses (bot_id TEXT PRIMARY KEY, paused_at INTEGER NOT NULL)')
    for (const row of db.prepare('SELECT bot_id, paused_at FROM bot_pauses').all() as Array<{ bot_id: string; paused_at: number }>) {
      this.paused.set(row.bot_id, row.paused_at)
    }
  }

  isPaused(botId: string): boolean {
    return this.paused.has(botId)
  }

  /** When the pause now in force was heard of. */
  pausedAt(botId: string): number | null {
    return this.paused.get(botId) ?? null
  }

  /** Record the state the desktop says. False when it was that already: nothing is to be done then. */
  set(botId: string, paused: boolean, now = Date.now()): boolean {
    if (this.paused.has(botId) === paused) return false
    if (paused) {
      this.db.prepare('INSERT INTO bot_pauses (bot_id, paused_at) VALUES (?, ?) ON CONFLICT (bot_id) DO NOTHING').run(botId, now)
      this.paused.set(botId, now)
    } else {
      this.db.prepare('DELETE FROM bot_pauses WHERE bot_id = ?').run(botId)
      this.paused.delete(botId)
    }
    return true
  }
}
