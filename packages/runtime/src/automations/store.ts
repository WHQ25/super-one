/**
 * SQLite-backed automations table (node / CLI).
 * Project-scoped CRUD + due-row query + run status updates.
 */

import { randomUUID } from 'node:crypto'
import type {
  AgentRunConfig,
  AutomationRunStatus,
  AutomationSchedule,
  CreateAutomationRequest,
  UpdateAutomationRequest,
} from '@superone/shared/agent-types'
import type { SqliteDatabase } from '../sqlite'
import { computeNextRunAt } from './schedule'
import { createChangeSignal } from './scheduler'

export interface AutomationRecord {
  id: string
  projectId: string
  /** Absolute project path when known (joined at list time). */
  projectPath: string
  name: string
  prompt: string
  agentConfig: AgentRunConfig
  schedule: AutomationSchedule
  enabled: boolean
  lastRunAt?: string
  lastRunStatus?: AutomationRunStatus
  lastRunSessionId?: string
  nextRunAt?: string
  createdAt: string
  updatedAt: string
  botId?: string
  runTarget?: 'isolated' | 'home'
  /** A bot routine's launch prompt for its run sessions, set by the desktop that owns the bot. */
  botPrompt?: string
}

/** A bot routine as the desktop creates it on the bot's node (docs/features/bots.md §On a paired node). */
export interface AutomationBotFields {
  botId: string
  runTarget: 'isolated' | 'home'
  botPrompt?: string
}

interface DbAutomationRow {
  id: string
  project_id: string
  name: string
  prompt: string
  agent_config_json: string
  schedule_json: string
  enabled: number
  last_run_at: string | null
  last_run_status: string | null
  last_run_session_id: string | null
  next_run_at: string | null
  created_at: string
  updated_at: string
  bot_id?: string | null
  run_target?: string | null
  bot_prompt?: string | null
}

export function ensureAutomationsTable(db: SqliteDatabase & { exec?: (sql: string) => void }): void {
  const exec =
    typeof db.exec === 'function'
      ? db.exec.bind(db)
      : (sql: string) => {
          // better-sqlite3 Database has exec; pure SqliteDatabase may not.
          // Fall back to prepare for single-statement DDL only.
          for (const stmt of sql
            .split(';')
            .map((s) => s.trim())
            .filter(Boolean)) {
            db.prepare(stmt).run()
          }
        }
  exec(`
CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  agent_config_json TEXT NOT NULL,
  schedule_json TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  last_run_status TEXT,
  last_run_session_id TEXT,
  next_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_automations_project ON automations(project_id);
CREATE INDEX IF NOT EXISTS idx_automations_next_run ON automations(enabled, next_run_at);
`)
  // Bot routine columns (docs/features/bots.md §On a paired node): a node runs the routines of a bot bound to it.
  const cols = db.prepare('PRAGMA table_info(automations)').all() as Array<{ name: string }>
  if (!cols.some((c) => c.name === 'bot_id')) exec('ALTER TABLE automations ADD COLUMN bot_id TEXT')
  if (!cols.some((c) => c.name === 'run_target')) exec('ALTER TABLE automations ADD COLUMN run_target TEXT')
  if (!cols.some((c) => c.name === 'failure_count')) exec('ALTER TABLE automations ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0')
  if (!cols.some((c) => c.name === 'bot_prompt')) exec('ALTER TABLE automations ADD COLUMN bot_prompt TEXT')
}

function toRecord(row: DbAutomationRow, projectPath: string): AutomationRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    projectPath,
    name: row.name,
    prompt: row.prompt,
    agentConfig: JSON.parse(row.agent_config_json) as AgentRunConfig,
    schedule: JSON.parse(row.schedule_json) as AutomationSchedule,
    enabled: row.enabled === 1,
    lastRunAt: row.last_run_at ?? undefined,
    lastRunStatus: (row.last_run_status as AutomationRunStatus) ?? undefined,
    lastRunSessionId: row.last_run_session_id ?? undefined,
    nextRunAt: row.next_run_at ?? undefined,
    ...(row.bot_id ? { botId: row.bot_id, runTarget: row.run_target === 'home' ? 'home' as const : 'isolated' as const } : {}),
    ...(row.bot_id && row.bot_prompt ? { botPrompt: row.bot_prompt } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export interface AutomationStore {
  listForProject(projectId: string, projectPath: string): AutomationRecord[]
  get(id: string): (AutomationRecord & { projectId: string }) | undefined
  create(projectId: string, projectPath: string, data: CreateAutomationRequest, bot?: AutomationBotFields): AutomationRecord
  update(id: string, data: UpdateAutomationRequest, bot?: Partial<AutomationBotFields>): AutomationRecord | undefined
  delete(id: string): boolean
  listDue(nowIso: string): AutomationRecord[]
  updateRunStatus(
    id: string,
    status: AutomationRunStatus,
    sessionId?: string,
    nextRunAt?: string | null,
  ): void
  clearStaleRunning?(): number
  nextRunAfter(afterIso: string): string | undefined
  onChange(listener: () => void): () => void
}

/**
 * Resolve project path for an automation row.
 * When joining projects fails, pass empty path (listDue uses projects join).
 */
export function createAutomationStore(
  db: SqliteDatabase,
  resolveProjectPath: (projectId: string) => string | null,
): AutomationStore {
  const changes = createChangeSignal()
  return {
    listForProject(projectId, projectPath) {
      const rows = db
        .prepare('SELECT * FROM automations WHERE project_id = ? ORDER BY created_at DESC')
        .all(projectId) as DbAutomationRow[]
      return rows.map((r) => toRecord(r, projectPath))
    },

    get(id) {
      const row = db.prepare('SELECT * FROM automations WHERE id = ?').get(id) as
        | DbAutomationRow
        | undefined
      if (!row) return undefined
      const path = resolveProjectPath(row.project_id) ?? ''
      return { ...toRecord(row, path), projectId: row.project_id }
    },

    create(projectId, projectPath, data, bot) {
      const id = randomUUID()
      const now = new Date().toISOString()
      const nextRunAt = computeNextRunAt(data.schedule)
      db.prepare(
        `INSERT INTO automations
         (id, project_id, name, prompt, agent_config_json, schedule_json, enabled, next_run_at, created_at, updated_at, bot_id, run_target, bot_prompt)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        projectId,
        data.name,
        data.prompt,
        JSON.stringify(data.agentConfig),
        JSON.stringify(data.schedule),
        nextRunAt ?? null,
        now,
        now,
        bot?.botId ?? null,
        bot ? bot.runTarget : null,
        bot?.botPrompt ?? null,
      )
      changes.emit()
      return this.get(id)! as AutomationRecord
    },

    update(id, data, bot) {
      const existing = this.get(id)
      if (!existing) return undefined
      if (existing.botId && bot && (bot.runTarget !== undefined || bot.botPrompt !== undefined)) {
        db.prepare('UPDATE automations SET run_target = COALESCE(?, run_target), bot_prompt = COALESCE(?, bot_prompt) WHERE id = ?')
          .run(bot.runTarget ?? null, bot.botPrompt ?? null, id)
      }
      const now = new Date().toISOString()
      const name = data.name ?? existing.name
      const prompt = data.prompt ?? existing.prompt
      const agentConfig = data.agentConfig ?? existing.agentConfig
      const schedule = data.schedule ?? existing.schedule
      const enabled = data.enabled ?? (data.schedule ? true : existing.enabled)
      const nextRunAt = data.schedule ? computeNextRunAt(schedule) : existing.nextRunAt

      db.prepare(
        `UPDATE automations SET
          name = ?, prompt = ?, agent_config_json = ?, schedule_json = ?,
          enabled = ?, next_run_at = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        name,
        prompt,
        JSON.stringify(agentConfig),
        JSON.stringify(schedule),
        enabled ? 1 : 0,
        nextRunAt ?? null,
        now,
        id,
      )
      changes.emit()
      return this.get(id)
    },

    delete(id) {
      const deleted = db.prepare('DELETE FROM automations WHERE id = ?').run(id).changes > 0
      if (deleted) changes.emit()
      return deleted
    },

    listDue(nowIso) {
      // Treat long-running as reclaimable: if last_run_at (or updated_at when
      // status flipped to running without last_run_at) is older than the
      // reclaim window, allow re-schedule after a process crash.
      const reclaimBefore = new Date(Date.parse(nowIso) - 30 * 60 * 1000).toISOString()
      const rows = db
        .prepare(
          `SELECT * FROM automations
           WHERE enabled = 1
             AND next_run_at IS NOT NULL
             AND next_run_at <= ?
             AND (
               last_run_status IS NULL
               OR last_run_status != 'running'
               OR COALESCE(last_run_at, updated_at) < ?
             )`,
        )
        .all(nowIso, reclaimBefore) as DbAutomationRow[]
      return rows.map((r) => {
        const path = resolveProjectPath(r.project_id) ?? ''
        return toRecord(r, path)
      })
    },

    updateRunStatus(id, status, sessionId, nextRunAt) {
      const now = new Date().toISOString()
      if (status === 'running') {
        db.prepare('UPDATE automations SET last_run_status = ?, updated_at = ? WHERE id = ?').run(
          status,
          now,
          id,
        )
      } else {
        db.prepare(
          `UPDATE automations SET
            last_run_at = ?, last_run_status = ?, last_run_session_id = ?,
            next_run_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(now, status, sessionId ?? null, nextRunAt ?? null, now, id)
        changes.emit()
      }
    },

    clearStaleRunning() {
      const now = new Date().toISOString()
      return db
        .prepare("UPDATE automations SET last_run_status = 'error', updated_at = ? WHERE last_run_status = 'running'")
        .run(now).changes
    },

    nextRunAfter(afterIso) {
      const row = db
        .prepare('SELECT MIN(next_run_at) AS next FROM automations WHERE enabled = 1 AND next_run_at > ?')
        .get(afterIso) as { next: string | null } | undefined
      return row?.next ?? undefined
    },

    onChange: changes.subscribe,
  }
}
