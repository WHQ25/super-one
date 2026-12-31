import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import { getBotSessionRole, saveBotSessionRole } from '../db/db-bot-home'
import { getBotRow, markBotSession, seedBotSessionLaunch } from '../db/db-bots'
import { createSession as insertSessionRow } from '../db/db-sessions'
import { harnessRegistry } from '../session/harness-registry'
import { getSessionProvider } from '../session/session-provider-repo'
import { getSessionRecord } from '../session/session-repo'
import type { ForkContext, Session, SessionManager } from '../session/types'
import type { EffectiveBotRuntime } from './bot-router-runtime'

export const BOT_HOME_FORK_PREAMBLE = [
  '# Forked Bot Home session',
  '',
  'You are running in a new, independent Bot Home session forked from a sibling Home session.',
  'The transcript above is context only. Do not continue, modify, or take over any in-progress task, plan, todo list, or worker session shown above — those belong to the source session.',
  'Answer only the new user request directed to this session. Publish every user-facing message via bot_home_post.',
].join('\n')

export type BotHomeForkResult =
  | { ok: true; session: Session; sessionId: string; forkSourceSessionId: string }
  | { ok: false; reason: string; unsupported: boolean }

export async function forkBotHomeSession(input: {
  db: Database.Database
  sessions: Pick<SessionManager, 'getSession' | 'createSession' | 'disposeSession'>
  botId: string
  homePath: string
  environmentId: string
  sourceSessionId: string
  runtime: EffectiveBotRuntime
  title?: string
}): Promise<BotHomeForkResult> {
  const { db, sessions, botId, homePath, environmentId, sourceSessionId, runtime } = input
  const sourceRole = getBotSessionRole(db, sourceSessionId)
  if (sourceRole && (sourceRole.botId !== botId || sourceRole.role !== 'home' || sourceRole.settledAt)) {
    return { ok: false, reason: `Source session ${sourceSessionId} is not an eligible Home session.`, unsupported: false }
  }
  const botRow = getBotRow(botId)
  if (!botRow?.spec) {
    return { ok: false, reason: `Bot not found: ${botId}`, unsupported: false }
  }

  const live = sessions.getSession(sourceSessionId)
  const record = getSessionRecord(sourceSessionId)
  if (!live && !record) {
    return { ok: false, reason: `Source session ${sourceSessionId} not found.`, unsupported: false }
  }

  const providerId = live?.snapshot.providerId
    ?? record?.providerId
    ?? baseSessionProviderId(runtime.harnessId, runtime.acpAgentId)
  const provider = getSessionProvider(providerId)
  const harnessId = provider?.harnessId ?? runtime.harnessId
  if (!HARNESS_CAPABILITIES[harnessId]?.supportsFork) {
    return {
      ok: false,
      reason: `${HARNESS_CAPABILITIES[harnessId]?.displayName ?? harnessId} does not support durable session forks.`,
      unsupported: true,
    }
  }
  const harness = harnessRegistry.get(harnessId)
  const providerSessionId = live?.snapshot.providerSessionId ?? record?.providerSessionId ?? null
  if (!harness?.forkTranscript || !providerSessionId) {
    return {
      ok: false,
      reason: `Source session ${sourceSessionId} has no forkable provider transcript boundary yet.`,
      unsupported: true,
    }
  }

  const cwd = live?.cwd ?? homePath
  const ctx: ForkContext = { messages: [] }
  let forkedProviderSessionId: string
  try {
    forkedProviderSessionId = await harness.forkTranscript(
      {
        providerSessionId,
        ...(harness.id === 'opencode' ? { sessionId: sourceSessionId } : {}),
        projectPath: homePath,
        cwd,
        providerConfig: provider?.config,
        apiProviderId: runtime.providerId ?? live?.snapshot.apiProviderId ?? record?.apiProviderId ?? null,
        acpAgentId: runtime.acpAgentId ?? live?.snapshot.acpAgentId ?? record?.acpAgentId ?? null,
      },
      cwd,
      ctx,
    )
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
      unsupported: true,
    }
  }

  const sessionId = randomUUID()
  insertSessionRow(homePath, sessionId, input.title ?? `${botRow.name} (branch)`, false, undefined, undefined, providerId)
  markBotSession(sessionId, { botId, role: 'home' })
  seedBotSessionLaunch(sessionId, botRow.spec.runtime)

  const session = sessions.createSession({
    id: sessionId,
    projectPath: homePath,
    cwd,
    providerId,
    botId,
    ephemeral: false,
    providerSessionId: forkedProviderSessionId,
    firstTurnPreamble: BOT_HOME_FORK_PREAMBLE,
    ...(runtime.acpAgentId ? { acpAgentId: runtime.acpAgentId } : {}),
    ...(runtime.providerId ? { apiProviderId: runtime.providerId } : {}),
    ...(runtime.model ? { model: runtime.model } : {}),
    ...(runtime.effort ? { effort: runtime.effort as never } : {}),
    ...(runtime.permissionMode ? { permissionMode: runtime.permissionMode as never } : {}),
    ...(runtime.sandboxMode ? { sandboxMode: runtime.sandboxMode as never } : {}),
  })

  saveBotSessionRole(db, {
    sessionId,
    botId,
    role: 'home',
    forkSourceSessionId: sourceSessionId,
    runtimeConfigId: runtime.runtimeConfigId,
    runtimeRevision: runtime.runtimeRevision,
    harnessId: runtime.harnessId,
    providerId: runtime.providerId,
    modelId: runtime.model,
    accessScope: environmentId,
    title: input.title ?? `${botRow.name} (branch)`,
    createdAt: new Date().toISOString(),
  })

  return { ok: true, session, sessionId, forkSourceSessionId: sourceSessionId }
}
