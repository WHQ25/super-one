import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SESSION_CONTINUATION_TABLE_DDL } from '@superone/runtime/collaboration'

const db = vi.hoisted(() => ({ current: null as Database.Database | null }))
vi.mock('./database', () => ({ getDb: () => db.current }))

import {
  getDesktopSessionRow,
  getRemoteControlledSession,
  listDesktopSessionRows,
  remoteControllerInfo,
  setSessionRemoteController,
} from './db-remote-controlled-sessions'
import { loadSessionState } from './db-sessions'

beforeEach(() => {
  db.current = new Database(':memory:')
  db.current.exec(SESSION_CONTINUATION_TABLE_DDL)
  db.current.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY, path TEXT UNIQUE, name TEXT, added_at TEXT);
    CREATE TABLE bots (id TEXT PRIMARY KEY, name TEXT NOT NULL, is_main INTEGER NOT NULL DEFAULT 0, spec_json TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, project_id TEXT, title TEXT, created_at TEXT, last_user_message_at TEXT,
      provider TEXT, provider_id TEXT, provider_session_id TEXT, worktree_path TEXT,
      is_pinned INTEGER, is_hidden INTEGER, is_settled INTEGER, is_automation INTEGER, automation_id TEXT,
      is_user_renamed INTEGER, tags_json TEXT NOT NULL DEFAULT '[]',
      remote_controller_json TEXT, seen_completed_message_id TEXT,
      total_cost_usd REAL, context_tokens INTEGER, is_worktree INTEGER, git_branch TEXT, api_provider_id TEXT,
      acp_agent_id TEXT, selected_model TEXT, selected_effort TEXT, codex_service_tier TEXT,
      bot_id TEXT, bot_role TEXT, bot_control TEXT
    );
    CREATE TABLE session_collaboration_grants (
      parent_session_id TEXT, child_session_id TEXT, kind TEXT, config_json TEXT
    );
    CREATE TABLE chat_messages (
      id TEXT, session_id TEXT, sort_order INTEGER, role TEXT, status TEXT, content_json TEXT, created_at TEXT,
      provider_id TEXT, metadata_json TEXT, checkpoint_id TEXT, resume_point_id TEXT
    );
    INSERT INTO projects VALUES ('p1', '/work/app', 'app', '2026-01-01T00:00:00.000Z');
    INSERT INTO sessions (id, project_id, title, created_at) VALUES ('local', 'p1', 'mine', '2026-01-01T00:00:00.000Z');
    INSERT INTO sessions (id, project_id, title, created_at) VALUES ('remote', 'p1', 'child', '2026-01-02T00:00:00.000Z');
  `)
})

describe('remote-controlled sessions', () => {
  it('marks a session with its controller', () => {
    expect(setSessionRemoteController('remote', { clientSessionId: 'c1', label: 'Desktop A', permissionMode: 'acceptEdits' }, 'codex-base')).toBe(true)

    expect(getRemoteControlledSession('local')).toBeNull()
    expect(getRemoteControlledSession('remote')).toMatchObject({
      projectPath: '/work/app',
      harnessId: 'codex',
      providerId: 'codex-base',
      controller: { clientSessionId: 'c1', label: 'Desktop A', permissionMode: 'acceptEdits' },
    })
  })

  it('exposes only the label to the renderer and ignores unreadable markers', () => {
    expect(remoteControllerInfo(JSON.stringify({ clientSessionId: 'c1', label: 'Desktop A', systemPromptAppend: 'x' }))).toEqual({ label: 'Desktop A' })
    expect(remoteControllerInfo('{')).toBeNull()
    expect(remoteControllerInfo(JSON.stringify({ label: 'no id' }))).toBeNull()
    expect(remoteControllerInfo(null)).toBeNull()
  })

  it('nests spawn children with their parent and skips mailbox endpoints', () => {
    db.current!.prepare(`INSERT INTO sessions (id, project_id, title, created_at, last_user_message_at) VALUES
      ('parent', 'p1', 'Parent', '2026-01-03T00:00:00.000Z', '2026-01-03T00:00:00.000Z'),
      ('child', 'p1', 'Child', '2026-01-03T01:00:00.000Z', '2026-01-04T00:00:00.000Z'),
      ('mailbox', 'p1', 'Mailbox', '2026-01-05T00:00:00.000Z', '2026-01-05T00:00:00.000Z')`).run()
    db.current!.prepare(`INSERT INTO session_collaboration_grants (parent_session_id, child_session_id, kind, config_json) VALUES
      ('parent', 'child', 'spawn', '{}'),
      ('parent', 'mailbox', 'spawn', ?)`).run(JSON.stringify({ remote: { environmentId: 'other-machine' } }))

    const listed = listDesktopSessionRows('p1').map((row) => row.sessionId)
    expect(listed.indexOf('parent')).toBeLessThan(listed.indexOf('child'))
    expect(listed).not.toContain('mailbox')
    expect(getDesktopSessionRow('child')?.parentSessionId).toBe('parent')
    expect(getDesktopSessionRow('local')?.parentSessionId).toBeUndefined()
  })

  it('un-nests a detached child but keeps a detached remote child\'s mailbox endpoint out', () => {
    db.current!.prepare(`INSERT INTO sessions (id, project_id, title, created_at, last_user_message_at) VALUES
      ('parent', 'p1', 'Parent', '2026-01-03T00:00:00.000Z', '2026-01-03T00:00:00.000Z'),
      ('freed', 'p1', 'Freed', '2026-01-03T01:00:00.000Z', '2026-01-04T00:00:00.000Z'),
      ('mailbox', 'p1', 'Mailbox', '2026-01-05T00:00:00.000Z', '2026-01-05T00:00:00.000Z')`).run()
    db.current!.prepare(`INSERT INTO session_collaboration_grants (parent_session_id, child_session_id, kind, config_json) VALUES
      ('parent', NULL, 'handoff', ?),
      ('parent', NULL, 'handoff', ?)`).run(
      JSON.stringify({ detachedAt: '2026-01-06T00:00:00.000Z', handoffSessionId: 'freed' }),
      JSON.stringify({ detachedAt: '2026-01-06T00:00:00.000Z', handoffSessionId: 'mailbox', remote: { environmentId: 'other-machine' } }),
    )

    const listed = listDesktopSessionRows('p1').map((row) => row.sessionId)
    expect(listed).toContain('freed')
    expect(listed).not.toContain('mailbox')
    expect(getDesktopSessionRow('freed')?.parentSessionId).toBeUndefined()
  })

  it('carries the controller label into the restored session state', () => {
    setSessionRemoteController('remote', { clientSessionId: 'c1', label: 'Desktop A' })
    expect(loadSessionState('remote')?.remoteController).toEqual({ label: 'Desktop A' })
    expect(loadSessionState('local')?.remoteController).toBeNull()
  })

  it('includes botSource, botControl, and automation metadata for bot work sessions', () => {
    db.current!.prepare(`INSERT INTO bots (id, name, is_main, spec_json) VALUES ('b1', 'CI Bot', 0, ?)`).run(
      JSON.stringify({
        version: 1,
        name: 'CI Bot',
        description: 'ci',
        runtime: { harnessId: 'claude' },
        computer: { kind: 'host' },
        avatar: { preset: 'orb', color: '#10b981' },
      }),
    )
    db.current!.prepare(
      `INSERT INTO sessions (id, project_id, title, created_at, bot_id, bot_role, bot_control, is_automation, automation_id)
       VALUES ('work-1', 'p1', 'Fix CI', '2026-01-05T00:00:00.000Z', 'b1', 'work', 'bot', 1, 'auto-1'),
              ('home-1', 'p1', 'Home', '2026-01-06T00:00:00.000Z', 'b1', 'home', NULL, 0, NULL)`,
    ).run()

    expect(getDesktopSessionRow('work-1')).toMatchObject({
      sessionId: 'work-1',
      botSource: { botId: 'b1', name: 'CI Bot', avatar: { preset: 'orb', color: '#10b981' } },
      botControl: 'bot',
      isAutomation: true,
      automationId: 'auto-1',
    })
    const homeRow = getDesktopSessionRow('home-1')
    expect(homeRow?.botSource).toBeUndefined()
    expect(homeRow?.botControl).toBeUndefined()
    expect(listDesktopSessionRows('p1').find((row) => row.sessionId === 'work-1')?.botControl).toBe('bot')
  })
})
