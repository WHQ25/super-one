import { SESSION_BOT_ROLES, type NodeSessionRecord, type SessionBotOwner, type SessionExternalLink, type SessionExternalParent, type SessionMailboxHost } from './types'
import type { SessionStore } from './ports'
import type { SqliteDatabase } from '../sqlite'

/** Parse durable settings blob (settings_json) into flat session fields. */
function parseSettingsJson(raw: string | null | undefined): {
  permissionMode: string | null
  sandboxMode: string | null
  claudeFastMode: boolean | null
  model: string | null
  effort: string | null
  agent: string | null
  apiProviderId: string | null
  permissionPreset: string | null
  serviceTier?: string | null
  externalParent: SessionExternalParent | null
  externalLinks: SessionExternalLink[]
  mailboxHost: SessionMailboxHost | null
  botOwner: SessionBotOwner | null
} {
  const empty = {
    permissionMode: null as string | null,
    sandboxMode: null as string | null,
    claudeFastMode: null as boolean | null,
    model: null as string | null,
    effort: null as string | null,
    agent: null as string | null,
    apiProviderId: null as string | null,
    permissionPreset: null as string | null,
    externalParent: null as SessionExternalParent | null,
    externalLinks: [] as SessionExternalLink[],
    mailboxHost: null as SessionMailboxHost | null,
    botOwner: null as SessionBotOwner | null,
  }
  if (!raw) return empty
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>
    const str = (key: string): string | null => {
      const v = obj[key]
      if (typeof v !== 'string') return null
      const t = v.trim()
      return t.length > 0 ? t : null
    }
    return {
      permissionMode: str('permissionMode'),
      sandboxMode: str('sandboxMode'),
      claudeFastMode: typeof obj.claudeFastMode === 'boolean' ? obj.claudeFastMode : null,
      model: str('model'),
      effort: str('effort'),
      agent: str('agent'),
      apiProviderId: str('apiProviderId'),
      permissionPreset: str('permissionPreset'),
      serviceTier: Object.hasOwn(obj, 'serviceTier') ? str('serviceTier') : undefined,
      externalParent: externalParentOf(obj.externalParent),
      externalLinks: externalLinksOf(obj.externalLinks),
      mailboxHost: mailboxHostOf(obj.mailboxHost),
      botOwner: botOwnerOf(obj.botOwner),
    }
  } catch {
    return empty
  }
}

function externalParentOf(raw: unknown): SessionExternalParent | null {
  const sessionId = (raw as { sessionId?: unknown } | null)?.sessionId
  if (typeof sessionId !== 'string' || !sessionId) return null
  const grantId = (raw as { grantId?: unknown } | null)?.grantId
  return {
    sessionId,
    ...(typeof grantId === 'string' && grantId.trim() ? { grantId: grantId.trim() } : {}),
  }
}

function mailboxHostOf(raw: unknown): SessionMailboxHost | null {
  const { clientSessionId, forwardedLaunchIds } = (raw ?? {}) as { clientSessionId?: unknown; forwardedLaunchIds?: unknown }
  if (typeof clientSessionId !== 'string' || !clientSessionId) return null
  const launchIds = Array.isArray(forwardedLaunchIds)
    ? forwardedLaunchIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : []
  return { clientSessionId, ...(launchIds.length > 0 ? { forwardedLaunchIds: launchIds } : {}) }
}

function externalLinksOf(raw: unknown): SessionExternalLink[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item) => {
    const { sessionId, grantId } = (item ?? {}) as { sessionId?: unknown; grantId?: unknown }
    return typeof sessionId === 'string' && sessionId && typeof grantId === 'string' && grantId
      ? [{ sessionId, grantId }]
      : []
  })
}

export function botOwnerOf(raw: unknown): SessionBotOwner | null {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null
  const botId = typeof record?.botId === 'string' ? record.botId.trim() : ''
  const role = record?.role as SessionBotOwner['role']
  if (!botId || botId.length > 200 || !SESSION_BOT_ROLES.includes(role)) return null
  const promptAppend = typeof record?.promptAppend === 'string' && record.promptAppend.trim() ? record.promptAppend : undefined
  return { botId, role, ...(promptAppend ? { promptAppend } : {}) }
}

function serializeSettingsJson(session: NodeSessionRecord): string {
  return JSON.stringify({
    permissionMode: session.permissionMode ?? null,
    sandboxMode: session.sandboxMode ?? null,
    claudeFastMode: session.claudeFastMode ?? null,
    model: session.model ?? null,
    effort: session.effort ?? null,
    ...(session.harnessId === 'opencode' ? { agent: session.agent ?? null } : {}),
    apiProviderId: session.apiProviderId ?? null,
    ...(session.harnessId === 'codex' && session.permissionPreset ? { permissionPreset: session.permissionPreset } : {}),
    ...(session.harnessId === 'codex' ? { serviceTier: session.serviceTier } : {}),
    ...(session.externalParent ? { externalParent: session.externalParent } : {}),
    ...(session.externalLinks?.length ? { externalLinks: session.externalLinks } : {}),
    ...(session.mailboxHost ? { mailboxHost: session.mailboxHost } : {}),
    ...(session.botOwner ? { botOwner: session.botOwner } : {}),
  })
}

/** SQLite-backed SessionStore (better-sqlite3 compatible). */
export function createSqliteSessionStore(db: SqliteDatabase): SessionStore {
  return {
    loadAll(): NodeSessionRecord[] {
      const rows = db
        .prepare(
          `SELECT session_id, project_id, harness_id, provider_id, title, status, transcript_json,
                  pending_interaction_json, provider_resume, cwd, created_at, updated_at,
                  COALESCE(is_pinned, 0) AS is_pinned, COALESCE(is_hidden, 0) AS is_hidden,
                  COALESCE(is_settled, 0) AS is_settled,
                  COALESCE(is_user_renamed, 0) AS is_user_renamed,
                  controller_client_session_id, COALESCE(host_action_capability_version, 0) AS host_action_capability_version,
                  COALESCE(host_action_tool_groups_json, '[]') AS host_action_tool_groups_json,
                  COALESCE(always_allowed_tools_json, '[]') AS always_allowed_tools_json,
                  settings_json,
                  COALESCE(is_automation, 0) AS is_automation,
                  automation_id,
                  COALESCE(tags_json, '[]') AS tags_json,
                  (SELECT parent_session_id FROM session_collaboration_grants
                    WHERE child_session_id = sessions.session_id
                      AND COALESCE(kind, 'spawn') = 'spawn'
                    LIMIT 1) AS spawn_parent_session_id,
                  (SELECT from_session_id FROM session_continuations
                    WHERE to_session_id = sessions.session_id
                    LIMIT 1) AS continued_from,
                  (SELECT to_session_id FROM session_continuations
                    WHERE from_session_id = sessions.session_id
                    LIMIT 1) AS continued_in
           FROM sessions`,
        )
        .all() as Array<{
        session_id: string
        project_id: string
        harness_id: string
        provider_id: string
        title: string | null
        status: NodeSessionRecord['status']
        transcript_json: string
        pending_interaction_json: string | null
        provider_resume: string | null
        cwd: string | null
        created_at: number
        updated_at: number
        is_pinned: number
        is_hidden: number
        is_settled: number
        is_user_renamed: number
        controller_client_session_id: string | null
        host_action_capability_version: number
        host_action_tool_groups_json: string
        always_allowed_tools_json: string
        settings_json: string | null
        is_automation: number
        automation_id: string | null
        tags_json: string
        spawn_parent_session_id: string | null
        continued_from: string | null
        continued_in: string | null
      }>
      const parseStringArray = (raw: string | null | undefined): string[] => {
        try {
          const parsed = JSON.parse(raw || '[]') as unknown
          return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
        } catch {
          return []
        }
      }
      return rows.map((r) => {
        const settings = parseSettingsJson(r.settings_json)
        return {
          sessionId: r.session_id,
          projectId: r.project_id,
          harnessId: r.harness_id,
          providerId: r.provider_id,
          title: r.title,
          status: r.status,
          transcript: JSON.parse(r.transcript_json) as NodeSessionRecord['transcript'],
          pendingInteraction: r.pending_interaction_json
            ? (JSON.parse(r.pending_interaction_json) as NodeSessionRecord['pendingInteraction'])
            : null,
          providerResume: r.provider_resume,
          cwd: r.cwd ?? null,
          permissionMode: settings.permissionMode,
          sandboxMode: settings.sandboxMode,
          claudeFastMode: settings.claudeFastMode,
          model: settings.model,
          effort: settings.effort,
          ...(r.harness_id === 'opencode' ? { agent: settings.agent } : {}),
          apiProviderId: settings.apiProviderId,
          ...(settings.permissionPreset ? { permissionPreset: settings.permissionPreset } : {}),
          ...(r.harness_id === 'codex' && settings.serviceTier !== undefined ? { serviceTier: settings.serviceTier } : {}),
          ...(r.spawn_parent_session_id ? { parentSessionId: r.spawn_parent_session_id } : {}),
          ...(r.continued_from ? { continuedFrom: r.continued_from } : {}),
          ...(r.continued_in ? { continuedIn: r.continued_in } : {}),
          ...(settings.externalParent ? { externalParent: settings.externalParent } : {}),
          ...(settings.externalLinks.length ? { externalLinks: settings.externalLinks } : {}),
          ...(settings.mailboxHost ? { mailboxHost: settings.mailboxHost } : {}),
          ...(settings.botOwner ? { botOwner: settings.botOwner } : {}),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
          isPinned: r.is_pinned === 1,
          isHidden: r.is_hidden === 1,
          ...(r.is_settled === 1 ? { isSettled: true } : {}),
          isUserRenamed: r.is_user_renamed === 1,
          controllerClientSessionId: r.controller_client_session_id ?? null,
          hostActionCapabilityVersion: r.host_action_capability_version ?? 0,
          hostActionToolGroups: parseStringArray(r.host_action_tool_groups_json),
          alwaysAllowedTools: parseStringArray(r.always_allowed_tools_json),
          isAutomation: r.is_automation === 1,
          automationId: r.automation_id ?? null,
          tags: parseStringArray(r.tags_json),
        }
      })
    },

    save(session: NodeSessionRecord): void {
      db.prepare(
        `INSERT INTO sessions
         (session_id, project_id, harness_id, provider_id, title, status, transcript_json,
          pending_interaction_json, provider_resume, cwd, created_at, updated_at, is_pinned, is_hidden, is_settled,
          is_user_renamed,
          controller_client_session_id, host_action_capability_version, host_action_tool_groups_json,
          always_allowed_tools_json, settings_json, is_automation, automation_id, tags_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           title = excluded.title,
           status = excluded.status,
           transcript_json = excluded.transcript_json,
           pending_interaction_json = excluded.pending_interaction_json,
           provider_resume = excluded.provider_resume,
           cwd = excluded.cwd,
           updated_at = excluded.updated_at,
           is_pinned = excluded.is_pinned,
           is_hidden = excluded.is_hidden,
           is_settled = excluded.is_settled,
           is_user_renamed = excluded.is_user_renamed,
           controller_client_session_id = excluded.controller_client_session_id,
           host_action_capability_version = excluded.host_action_capability_version,
           host_action_tool_groups_json = excluded.host_action_tool_groups_json,
           always_allowed_tools_json = excluded.always_allowed_tools_json,
           settings_json = excluded.settings_json,
           is_automation = excluded.is_automation,
           automation_id = excluded.automation_id,
           tags_json = excluded.tags_json`,
      ).run(
        session.sessionId,
        session.projectId,
        session.harnessId,
        session.providerId,
        session.title,
        session.status,
        JSON.stringify(session.transcript),
        session.pendingInteraction ? JSON.stringify(session.pendingInteraction) : null,
        session.providerResume,
        session.cwd,
        session.createdAt,
        session.updatedAt,
        session.isPinned ? 1 : 0,
        session.isHidden ? 1 : 0,
        session.isSettled ? 1 : 0,
        session.isUserRenamed ? 1 : 0,
        session.controllerClientSessionId,
        session.hostActionCapabilityVersion,
        JSON.stringify(session.hostActionToolGroups ?? []),
        JSON.stringify(session.alwaysAllowedTools ?? []),
        serializeSettingsJson(session),
        session.isAutomation ? 1 : 0,
        session.automationId ?? null,
        JSON.stringify(session.tags ?? []),
      )
    },

    delete(sessionId: string): void {
      db.prepare(`DELETE FROM sessions WHERE session_id = ?`).run(sessionId)
    },

    spawnChildSessionIds(parentSessionId: string): string[] {
      const rows = db.prepare(`
        SELECT child_session_id AS id FROM session_collaboration_grants
        WHERE parent_session_id = ?
          AND child_session_id IS NOT NULL
          AND COALESCE(kind, 'spawn') = 'spawn'
      `).all(parentSessionId) as Array<{ id: string }>
      return rows.map((row) => row.id).filter((id) => id && id !== parentSessionId)
    },
  }
}
