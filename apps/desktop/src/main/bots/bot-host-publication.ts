import { behaviorPostInput, publishBotHomePost, type PreparePublication } from './bot-home-publication'
import { botHomeIdFor, type BotHomeAppViewRef } from '@superone/shared/bot-home'
import { findMcpAppAttachment } from '@superone/shared/mcp-apps-state'
import { getDb } from '../db/database'
import { getBotSessionRole } from '../db/db-bot-home'
import { botForNodeSession, getBotRow, getBotSessionControl } from '../db/db-bots'
import { getEnvironmentHost } from '../environment/environment-host'
import { spawnParentOf } from '../session/collaboration-mailbox'
import type { SessionManager } from '../session/types'
import { isBotCheckoutPath } from './bot-checkouts'
import { botPostTemplates } from './bot-widget-templates'
import { prepareBotHomePost } from './bot-home-post-prep'
import type { BotHomeService } from './bot-home-service'
import type { BotRouterBotMeta } from './bot-router-runtime'
import type { BotService } from './bot-service'

export function createBotHostPublication(deps: {
  bots: BotService
  sessions: SessionManager
  home: BotHomeService
  resolveBotMeta: (botId: string) => BotRouterBotMeta | null
  isReview: (botId: string, sessionId: string) => boolean
}) {
  const isAuthorizedOwnedSession = (botId: string, environmentId: string, sessionId: string): boolean => {
    if (environmentId === 'local') {
      const owner = deps.bots.sessionBot(sessionId)
      const binding = getBotSessionRole(getDb(), sessionId)
      if (!owner && !binding) return false
      if (deps.isReview(botId, sessionId)) return false
      if (owner && (owner.bot.id !== botId || owner.review || (owner.role !== 'home' && owner.role !== 'work'))) return false
      if (binding && (binding.botId !== botId || (binding.role !== 'home' && binding.role !== 'work'))) return false
      if (binding?.accessScope && binding.accessScope !== 'local') return false
      // The stored supervisor survives user takeover so handback can find it.
      // Only a current spawn grant confers publication rights.
      if (binding?.role === 'work' || owner?.role === 'work') {
        if (getBotSessionControl(sessionId) !== 'bot' || binding?.settledAt) return false
        const parent = spawnParentOf(sessionId)
        return !!parent && (!binding?.supervisingParentSessionId || binding.supervisingParentSessionId === parent)
      }
      return true
    }
    const ref = botForNodeSession(environmentId, sessionId)
    return Boolean(ref && ref.botId === botId && ref.role === 'home')
  }

  const isAuthorizedDelegatedSession = (
    botId: string,
    environmentId: string,
    parentSessionId: string,
    targetSessionId: string,
  ): boolean => {
    if (!isAuthorizedOwnedSession(botId, environmentId, targetSessionId)) return false
    return environmentId === 'local'
      && getBotSessionControl(targetSessionId) === 'bot'
      && spawnParentOf(targetSessionId) === parentSessionId
  }

  const resolveOwnedAppView = async (input: {
    botId: string
    environmentId: string
    sessionId: string
    viewId: string
    appId: string
    resourceUri: string
  }): Promise<BotHomeAppViewRef | null> => {
    if (!isAuthorizedOwnedSession(input.botId, input.environmentId, input.sessionId)) return null
    if (input.environmentId === 'local') {
      const live = deps.sessions.getSession(input.sessionId)
        ?? await Promise.resolve(deps.sessions.resumeSession(input.sessionId, { passive: true })).catch(() => null)
      if (!live?.snapshot?.messages?.length) return null
      const found = findMcpAppAttachment(live.snapshot.messages, input.viewId)
      if (!found) return null
      const app = found.app
      if (
        app.appInstanceId !== input.viewId
        || app.binding.node !== 'local'
        || app.binding.session !== input.sessionId
        || app.binding.server !== input.appId
        || app.resourceUri !== input.resourceUri
        || app.status === 'error'
        || app.status === 'cancelled'
      ) {
        return null
      }
      return {
        viewId: app.appInstanceId,
        appId: app.binding.server,
        resourceUri: app.resourceUri,
        environmentId: 'local',
        sessionId: input.sessionId,
        configGeneration: app.binding.configGeneration,
        configFingerprint: app.binding.configFingerprint,
        toolName: app.toolName,
        ...(app.toolInput ? { input: app.toolInput } : {}),
        ...(app.presentation?.toolTitle ? { title: app.presentation.toolTitle } : {}),
        state: 'available',
      }
    }
    try {
      const resolved = await getEnvironmentHost().resolveMcpAppAttachment(input.environmentId, {
        sessionId: input.sessionId,
        appInstanceId: input.viewId,
      })
      if (!resolved.ok || !resolved.value?.app) return null
      const app = resolved.value.app
      if (
        app.appInstanceId !== input.viewId
        || (app.binding.node !== input.environmentId && app.binding.node !== 'local')
        || app.binding.session !== input.sessionId
        || app.binding.server !== input.appId
        || app.resourceUri !== input.resourceUri
        || app.status === 'error'
        || app.status === 'cancelled'
      ) {
        return null
      }
      return {
        viewId: app.appInstanceId,
        appId: app.binding.server,
        resourceUri: app.resourceUri,
        environmentId: input.environmentId,
        sessionId: input.sessionId,
        configGeneration: app.binding.configGeneration,
        configFingerprint: app.binding.configFingerprint,
        toolName: app.toolName,
        ...(app.toolInput ? { input: app.toolInput } : {}),
        ...(app.presentation?.toolTitle ? { title: app.presentation.toolTitle } : {}),
        state: 'available',
      }
    } catch {
      return null
    }
  }

  const preparePostForBot: PreparePublication = async (input) => {
    const meta = deps.resolveBotMeta(input.botId)
    const row = getBotRow(input.botId)
    const environmentId = input.environmentId ?? meta?.environmentId ?? 'local'
    const result = await prepareBotHomePost(
      {
        widget: input.widget,
        widgets: input.widgets,
        appView: input.appView,
        artifacts: input.artifacts,
      },
      {
        botId: input.botId,
        homeId: botHomeIdFor(input.botId),
        environmentId,
        homePath: environmentId === 'local' ? meta?.homePath : undefined,
        sessionId: input.sessionId,
        requestId: input.requestId,
        replyToEntryId: input.replyToEntryId,
        text: input.text,
        postKey: input.postKey,
        readyToSettle: input.readyToSettle,
        ...(environmentId === 'local' && row ? { isAuthorizedFile: (filePath: string) => isBotCheckoutPath(row, filePath) } : {}),
        resolveTemplates: async (id) => {
          if (!row || (input.sessionId && !isAuthorizedOwnedSession(row.id, environmentId, input.sessionId))) {
            throw new Error('Unauthorized Bot template source.')
          }
          const dir = environmentId === 'local' && input.sessionId ? deps.sessions.getSession(input.sessionId)?.projectPath : undefined
          return botPostTemplates(row, environmentId, input.sessionId, dir, id)
        },
        isAuthorizedDelegatedSession: (parentId, targetId) =>
          isAuthorizedDelegatedSession(input.botId, environmentId, parentId, targetId),
        isAuthorizedOwnedSession: (targetId) =>
          isAuthorizedOwnedSession(input.botId, environmentId, targetId),
        lookupExistingByPostKey: (key) => deps.home.lookupPostByKey(input.botId, key),
        resolveOwnedAppView,
      },
    )
    // A user may take over a worker while a view or file is loading.
    const checkSource = () => {
      const targets = [result.prepared?.appView?.sessionId, ...(result.prepared?.artifacts ?? []).map((a) => a.sessionId)]
      for (const id of targets) {
        if (!id) continue
        const allowed = input.sessionId && id !== input.sessionId
          ? isAuthorizedDelegatedSession(input.botId, environmentId, input.sessionId, id)
          : isAuthorizedOwnedSession(input.botId, environmentId, id)
        if (!allowed) throw new Error('Publication source is no longer authorized.')
      }
    }
    return { ...result, checkSource }
  }

  const commitBehaviorHomePost = async (
    botId: string,
    payload: unknown,
    options?: { suppressPostedEvent?: boolean; sessionId?: string },
  ) => {
    const environmentId = deps.resolveBotMeta(botId)?.environmentId ?? 'local'
    const committed = await publishBotHomePost(
      deps.home,
      { ...behaviorPostInput(botId, environmentId, payload), sessionId: options?.sessionId },
      preparePostForBot,
      { suppressPostedEvent: options?.suppressPostedEvent },
    )
    const suggestionId = committed.entry.widgets?.[0]?.suggestionId
    return {
      entryId: committed.entry.entryId,
      deduplicated: committed.deduplicated,
      ...(suggestionId ? { suggestionId } : {}),
    }
  }

  return {
    isAuthorizedOwnedSession,
    isAuthorizedDelegatedSession,
    resolveOwnedAppView,
    preparePostForBot,
    commitBehaviorHomePost,
  }
}
