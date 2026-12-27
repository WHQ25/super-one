import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { extname, basename } from 'node:path'
import type { ImageAttachment } from '@superone/shared/agent-types'
import type { BotSpec } from '@superone/shared/bot'
import {createBotLearning} from './bot-learning'
import {redactText,readRecentReactionSummaries} from './bot-learning-context'
import { BOT_CHANNELS } from '@superone/shared/bot-management'
import {
  botHomeIdFor,
  type BotHomeAttachmentRef,
  type BotHomePrincipal,
} from '@superone/shared/bot-home'
import type { BotUsageSnapshot } from '@superone/shared/bot-program'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import { estimateCacheState, setBehaviorGitPathResolver } from '@superone/runtime/bot'
import { botMachineFile, botUserFile } from '@superone/runtime/fs/bot-home'
import { getDb } from '../db/database'
import { getBotSessionRole, listBotSessionRoles } from '../db/db-bot-home'
import { getBotRow, getDeletedBotRow, incrementBotUnread, newestBotSessionId, resetBotHomeUnread } from '../db/db-bots'
import { notifyBotList } from '../session/session-list-watch'
import {formatPendingContext,listPendingContextForSession,migrateLegacyBotHome} from './bot-home-context'
export {migrateLegacyBotHome} from './bot-home-context'
import { pinnedDesktopLayoutCall } from '../browser/browser-automation-bridge'
import { createDecisionClient, readProbability, validateChoice } from '../decision/decide'
import { createDecisionModel } from '../decision/model'
import { resolveDecisionProvider, resolveDecisionProviderFor } from '../decision/provider'
import { DECISION_LIMITS } from '../decision/wires'
import { getEnvironmentHost } from '../environment/environment-host'
import { getHarnessManager } from '../harness/service'
import { setBotActionToolRuntime } from '../mcp/bot-action-tools'
import { setBotBehaviorToolRuntime } from '../mcp/bot-behavior-tools'
import { executeSuperoneMcpTool } from '../mcp/superone-mcp-tool-surface'
import type { SessionManager } from '../session/types'
import {deliverNodeHostTurn} from './bot-node-turns'
import { botNodeId, ensureBotNodeSession,resolveBotNode } from './bot-node'
import { BotHomeRouter, isSessionCompatibleForReuse, resolveEffectiveRuntime } from './bot-home-router'
import { BotHomeService } from './bot-home-service'
import { BotBehaviorsService } from './bot-behaviors-service'
import type { BotService } from './bot-service'
import { ensureShellPath } from '../shell-path'
import log from '../logger'

export interface BotRuntimeHost {
  home: BotHomeService
  router: BotHomeRouter
  behaviors: BotBehaviorsService
  recordEvidence: ReturnType<typeof createBotLearning>['evidence']
  resumeLearning: () => void
  notifySessionSettled: (input: {
    botId: string
    sessionId: string
    role: 'home' | 'work'
    status: 'completed' | 'failed' | 'cancelled' | 'rotated'
    summary?: string
  }) => Promise<void>
  dispose: () => void
}

let instance: BotRuntimeHost | null = null

export function getBotRuntimeHost(): BotRuntimeHost | null {
  return instance
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

function prepareAttachmentsForSession(
  text: string,
  attachments?: BotHomeAttachmentRef[],
): { content: string; images?: ImageAttachment[] } {
  if (!attachments?.length) return { content: text }
  const images: ImageAttachment[] = []
  const fileNotes: string[] = []
  for (const att of attachments) {
    const ext = att.path ? extname(att.path).toLowerCase() : ''
    const mime = att.mimeType || IMAGE_MIME_BY_EXT[ext]
    if (att.path && mime?.startsWith('image/') && existsSync(att.path)) {
      try {
        const base64 = readFileSync(att.path).toString('base64')
        images.push({
          id: att.id ?? randomUUID(),
          name: att.name ?? basename(att.path),
          mimeType: mime,
          base64,
          originalPath: att.path,
        })
        continue
      } catch { /* Fall back to an attachment label. */ }
    }
    const label = att.path ?? att.name ?? att.id ?? 'attachment'
    fileNotes.push(`[Attachment: ${label}]`)
  }
  const merged = [text.trim(), ...fileNotes].filter(Boolean).join('\n')
  return {
    content: merged || (images.length > 0 ? '[Image attachment]' : text),
    ...(images.length > 0 ? { images } : {}),
  }
}

export function initBotRuntimeHost(deps: {
  bots: BotService
  sessions: SessionManager
  sendIpc: (channel: string, ...args: unknown[]) => void
  wakeSession?: (sessionId: string, notificationId: string, text: string) => void
  cancelSessionWakes?: (sessionId: string, prefix: string) => void
}): BotRuntimeHost {
  setBehaviorGitPathResolver(() => ensureShellPath())
  const sessionTurnQueues = new Map<string, Promise<unknown>>()
  const serializeSessionTurn = <T>(sessionId: string, fn: () => Promise<T>): Promise<T> => {
    const prev = sessionTurnQueues.get(sessionId) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(fn)
    sessionTurnQueues.set(sessionId, next)
    const cleanup = () => {
      if (sessionTurnQueues.get(sessionId) === next) sessionTurnQueues.delete(sessionId)
    }
    next.then(cleanup, cleanup)
    return next
  }

  const resolveBotMeta = (botId: string) => {
    const row = getBotRow(botId)
    if (!row?.spec || !row.homePath) return null
    const envId = botNodeId(row) ?? 'local'
    return {
      botId: row.id,
      homePath: row.homePath,
      environmentId: envId,
      spec: row.spec,
      reviewEnabled: row.reviewEnabled,
      paused: Boolean(row.pausedAt),
    }
  }

  let routerRef: BotHomeRouter | null = null
  let behaviorsRef: BotBehaviorsService | null = null

  const runDecisionChoose = async (
    bot: { spec: BotSpec },
    input: { prompt: string; choices: string[]; context?: string },
  ) => {
    const selected = bot.spec.decisionModel ?? bot.spec.decisionModels?.[0]
    const provider = selected
      ? resolveDecisionProviderFor(selected)
      : resolveDecisionProvider()
    if (!provider || input.choices.length === 0) return { choice: null, unresolved: true }
    try {
      const client = createDecisionClient({
        model: createDecisionModel(provider),
        limits: DECISION_LIMITS[provider.protocol],
        label: provider.modelId,
      })
      const criteria = Object.fromEntries(input.choices.map((c) => [c, '']))
      const response = await client.ask({
        state: { text: input.context ?? input.prompt },
        questions: { pick: { type: 'choice', instructions: input.prompt, criteria } },
      })
      const validated = validateChoice(response.answers.pick, input.choices)
      return validated ? { choice: validated.choice, unresolved: false } : { choice: null, unresolved: true }
    } catch {
      return { choice: null, unresolved: true }
    }
  }

  const runDecisionBoolean = async (
    bot: { spec: BotSpec },
    input: { prompt: string; context?: string },
  ) => {
    const selected = bot.spec.decisionModel ?? bot.spec.decisionModels?.[0]
    const provider = selected
      ? resolveDecisionProviderFor(selected)
      : resolveDecisionProvider()
    if (!provider) return { answer: null, unresolved: true }
    try {
      const client = createDecisionClient({
        model: createDecisionModel(provider),
        limits: DECISION_LIMITS[provider.protocol],
        label: provider.modelId,
      })
      const response = await client.ask({
        state: { text: input.context ?? input.prompt },
        questions: { yn: { type: 'boolean', instructions: input.prompt } },
      })
      const prob = readProbability(response.answers.yn)
      return prob === null ? { answer: null, unresolved: true } : { answer: prob >= 0.5, unresolved: false }
    } catch {
      return { answer: null, unresolved: true }
    }
  }
  const home = new BotHomeService({
    db: getDb,
    resolveBot: (botId) => {
      const row = getBotRow(botId)
      if (row?.spec && row.homePath) {
        const summary = deps.bots.get(botId)
        return {
          botId: row.id,
          projectPath: row.homePath,
          environmentId: botNodeId(row) ?? 'local',
          runtime: row.spec.runtime,
          paused: Boolean(row.pausedAt),
          deleted: false,
          legacySessionId: summary?.homeSessionId ?? null,
        }
      }
      const deleted = getDeletedBotRow(botId)
      if (deleted) {
        return {
          botId: deleted.id,
          projectPath: deleted.homePath ?? '',
          environmentId: 'local',
          deleted: true,
        }
      }
      return null
    },
    authorize: (principal, botId, op) => {
      if (!deps.bots.isEnabled()) return false
      if (!principal.principalId) return false
      if (principal.kind === 'desktop_window' || principal.kind === 'host') return true
      if (principal.kind === 'paired_phone' || principal.kind === 'controller_desktop') {
        const row = getBotRow(botId)
        if (!row) return false
        return op === 'read' || Boolean(principal.deviceId || principal.connectionId)
      }
      return false
    },
    verifySessionControl: async ({ interaction }) => {
      const live = deps.sessions.getSession(interaction.ownerId)
      if (!live) {
        throw Object.assign(new Error(`Session ${interaction.ownerId} is unavailable`), { code: 'interaction_unavailable' })
      }
      live.lease.assertMutation()
      return () => {
        const current = deps.sessions.getSession(interaction.ownerId)
        if (!current) {
          throw Object.assign(new Error(`Session ${interaction.ownerId} is no longer active`), { code: 'interaction_unavailable' })
        }
        current.lease.assertMutation()
      }
    },
    onInteractionAnswered: async (interaction) => {
      if (interaction.ownerKind === 'run') {
        const delivered = routerRef?.deliverInteractionAnswer(interaction.questionId, interaction.answer)
        if (delivered) return
        throw Object.assign(new Error(`Run interaction ${interaction.questionId} is no longer pending`), { code: 'stale_interaction' })
      }
      if (interaction.ownerKind === 'session') {
        const live = deps.sessions.getSession(interaction.ownerId)
        if (!live) {
          throw Object.assign(new Error(`Session ${interaction.ownerId} is unavailable`), { code: 'interaction_unavailable' })
        }
        const pending = live.getPendingInteractions().find((p) => {
          if (p.type === 'permission_request' || p.type === 'ask_user_question' || p.type === 'plan_approval') {
            return p.request.requestId === interaction.questionId
          }
          return false
        })
        if (!pending) {
          throw Object.assign(new Error(`Interaction ${interaction.questionId} is no longer pending in session ${interaction.ownerId}`), { code: 'stale_interaction' })
        }
        if (pending.type === 'permission_request') {
          let allow: boolean
          let alwaysAllow = false
          const ans = interaction.answer
          if (ans === true || ans === 'allow' || ans === 'Approve') {
            allow = true
          } else if (ans === 'allow_always') {
            allow = true
            alwaysAllow = true
          } else if (ans === false || ans === 'deny' || ans === 'Deny' || ans === 'Reject') {
            allow = false
          } else if (ans && typeof ans === 'object' && typeof (ans as { decision?: unknown }).decision === 'string') {
            const dec = (ans as { decision: string }).decision
            if (dec === 'allow' || dec === 'allow_always') {
              allow = true
              alwaysAllow = dec === 'allow_always'
            } else if (dec === 'deny') {
              allow = false
            } else {
              throw Object.assign(new Error(`Invalid permission decision: ${dec}`), { code: 'invalid_argument' })
            }
          } else {
            throw Object.assign(new Error('Invalid permission answer format; expected allow, allow_always, deny, or boolean'), { code: 'invalid_argument' })
          }
          const handled = live.respondToPermission(interaction.questionId, allow, alwaysAllow)
          if (!handled) {
            throw Object.assign(new Error(`Session ${interaction.ownerId} rejected permission response ${interaction.questionId}`), { code: 'interaction_unavailable' })
          }
        } else if (pending.type === 'ask_user_question') {
          let answerMap: Record<string, string>
          if (interaction.answer && typeof interaction.answer === 'object' && !Array.isArray(interaction.answer)) {
            answerMap = Object.fromEntries(
              Object.entries(interaction.answer as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]),
            )
          } else if (typeof interaction.answer === 'string' && pending.request.questions.length === 1) {
            answerMap = { [pending.request.questions[0]!.question]: interaction.answer }
          } else {
            throw Object.assign(new Error('Invalid question answer format; expected key-value answers object'), { code: 'invalid_argument' })
          }
          live.respondToQuestion(interaction.questionId, answerMap)
        } else if (pending.type === 'plan_approval') {
          let approved: boolean
          let feedback: string | undefined
          const ans = interaction.answer
          if (ans === true || ans === 'Approve' || ans === 'approve') {
            approved = true
          } else if (ans === false || ans === 'Reject' || ans === 'reject') {
            approved = false
          } else if (ans && typeof ans === 'object' && typeof (ans as { approved?: unknown }).approved === 'boolean') {
            approved = (ans as { approved: boolean }).approved
            if (typeof (ans as { feedback?: unknown }).feedback === 'string') {
              feedback = (ans as { feedback: string }).feedback
            }
          } else {
            throw Object.assign(new Error('Invalid plan approval answer format; expected approve, reject, or boolean'), { code: 'invalid_argument' })
          }
          live.respondToPlanApproval(interaction.questionId, approved, feedback)
        }
      }
    },
    onLegacyMigrate: (botId, service) => {
      try {
        migrateLegacyBotHome(botId, service)
        return true
      } catch (err) {
        log.warn('[bots] legacy Home migration for %s failed: %s', botId, String(err))
        return false
      }
    },
    onRemoteCatchUp: (botId) => {
      void routerRef?.catchUpRemoteBot(botId).catch((err: unknown) =>
        log.warn('[bots] remote catch-up for %s failed: %s', botId, String(err)),
      )
    },
    onChange: (event) => {
      deps.sendIpc(BOT_CHANNELS.homeChanged, event.botId)
      if (event.kind === 'read_position' || (event.kind === 'entry_upsert' && event.entry?.authorKind === 'user')) {
        const homeSessionId = newestBotSessionId(event.botId, 'home')
        if (homeSessionId) deps.bots.markSessionSeen?.(homeSessionId)
        if (resetBotHomeUnread(event.botId)) notifyBotList()
        return
      }
      if (event.kind === 'entry_upsert' && event.entry && event.entry.authorKind !== 'user' && event.entry.status === 'completed') {
        if (!event.entry.sourceRef?.sessionId) {
          const homeSessionId = newestBotSessionId(event.botId, 'home')
          if (homeSessionId) incrementBotUnread(homeSessionId, 1)
        }
        notifyBotList()
        return
      }
      if (event.kind === 'task_upsert' || event.kind === 'interaction_upsert') {
        notifyBotList()
      }
    },
    onCancelWork: async ({ botId, runIds, taskIds, invocationIds, sessionRefs }) => {
      if (routerRef) {
        await routerRef.cancelActiveWork({ botId, runIds, taskIds, invocationIds })
      }
      for (const ref of sessionRefs) {
        if (ref.environmentId === 'local') {
          await deps.sessions.getSession(ref.sessionId)?.interrupt().catch(() => undefined)
        } else {
          await getEnvironmentHost().interruptSession(ref.environmentId, ref.sessionId).catch(() => undefined)
        }
      }
    },
  })

  const learning = createBotLearning({...deps,home, behaviors: () => behaviorsRef!, serializeSessionTurn})
  const notifySessionSettled = learning.queue.enqueue

  const router = new BotHomeRouter({
    db: getDb,
    home,
    resolveBot: resolveBotMeta,
    dispatchToHarness: async (input) => {
      const prepared = prepareAttachmentsForSession(input.event.text, input.event.attachments)
      if (input.bot.environmentId !== 'local') {
        const row = getBotRow(input.bot.botId)
        if (!row) throw Object.assign(new Error(`Bot not found: ${input.bot.botId}`), { code: 'not_found' })
        const thread = await ensureBotNodeSession(row, 'home', {
          superoneHome: deps.bots.superoneHome(),
          fresh: input.newContext,
        })
        const sessionRef = {
          environmentId: thread.environmentId,
          sessionId: thread.sessionId,
          projectPath: thread.projectPath,
        }
        const node=await resolveBotNode(row,thread.environmentId)
        const turn = await deliverNodeHostTurn(node.p,node.env.connectionId,thread.sessionId,thread.projectPath,
          prepared.content,input.event.clientMessageId,2 ** 31 - 1,async ()=>{
          input.onHandoffAccepted?.(sessionRef)
          await getEnvironmentHost().sendSessionMessage(thread.environmentId, {
          sessionId: thread.sessionId,
          text: prepared.content,
          clientMessageId: input.event.clientMessageId,
          projectPath: thread.projectPath,
          ...(prepared.images ? { images: prepared.images } : {}),
          ...(input.runtime.model ? { model: input.runtime.model } : {}),
          ...(input.runtime.effort ? { effort: input.runtime.effort } : {}),
          })
        },input.signal)
        const result=await turn.done
        if (result.outcome !== 'idle') throw new Error('Remote Bot turn '+result.outcome)
        return { sessionRef,text:result.reply, usage: { pricingKnown: false, costUsd: null } }
      }

      const defaultRuntime = resolveEffectiveRuntime(input.bot)
      const needsIsolatedSession = input.runtime.runtimeConfigId !== 'default'
        || input.runtime.runtimeRevision !== defaultRuntime.runtimeRevision
      let sessionId: string
      let projectPath = input.bot.homePath
      let session = null as ReturnType<SessionManager['getSession']>
      if (needsIsolatedSession) {
        if (!input.newContext) {
          const matchingBinding = listBotSessionRoles(getDb(), input.bot.botId).find((b) =>
            isSessionCompatibleForReuse(b, {
              botId: input.bot.botId,
              role: 'home',
              runtime: input.runtime,
              accessScope: input.bot.environmentId,
            }),
          )
          if (matchingBinding) {
            session = deps.sessions.getSession(matchingBinding.sessionId)
            if (!session) {
              try {
                session = await deps.sessions.resumeSession(matchingBinding.sessionId, { passive: true })
              } catch {
                session = null
              }
            }
          }
        }
        if (!session) {
          session = deps.sessions.createSession({
            projectPath: input.bot.homePath,
            providerId: baseSessionProviderId(input.runtime.harnessId, input.runtime.acpAgentId),
            botId: input.bot.botId,
            ...(input.runtime.acpAgentId ? { acpAgentId: input.runtime.acpAgentId } : {}),
            ...(input.runtime.providerId ? { apiProviderId: input.runtime.providerId } : {}),
            ...(input.runtime.model ? { model: input.runtime.model } : {}),
            ...(input.runtime.effort ? { effort: input.runtime.effort as never } : {}),
            ...(input.runtime.harnessId === 'codex' && input.runtime.serviceTier !== undefined
              ? { codexServiceTier: input.runtime.serviceTier }
              : {}),
            ...(input.runtime.permissionMode ? { permissionMode: input.runtime.permissionMode as never } : {}),
            ...(input.runtime.sandboxMode ? { sandboxMode: input.runtime.sandboxMode as never } : {}),
          })
        }
        sessionId = session.id
      } else {
        const thread = input.newContext
          ? deps.bots.rotateHome(input.bot.botId)
          : deps.bots.ensureHomeThread(input.bot.botId)
        sessionId = thread.sessionId
        projectPath = thread.projectPath
        session = deps.sessions.getSession(sessionId)
          ?? await deps.sessions.resumeSession(sessionId, { passive: true })
      }
      if (!session) {
        throw Object.assign(new Error(`Home session unavailable: ${sessionId}`), { code: 'failed_precondition' })
      }

      const activeSession = session
      const sessionRef = {
        environmentId: input.bot.environmentId,
        sessionId,
        projectPath,
      }

      return serializeSessionTurn(sessionId, async () => {
        if (input.signal.aborted || home.getInvocationStatus(input.invocationId) === 'cancelled') {
          throw Object.assign(new Error('Invocation cancelled before execution'), { code: 'cancelled' })
        }
        let collected = ''
        let settled = false
        let streamError: string | null = null
        let inputTokens = 0
        let outputTokens = 0
        let cachedInputTokens = 0
        let costUsd = 0
        let sawKnownCost = false
        let sawUnknownCost = false
        const onAbort = () => {
          void activeSession.interrupt().catch(() => undefined)
        }
        input.signal.addEventListener('abort', onAbort, { once: true })
        const stopListening = deps.sessions.onAny((sid, event, replay) => {
          if (replay || sid !== sessionId || settled) return
          if (event.type === 'content_delta' && event.delta.type === 'text' && typeof event.delta.text === 'string') {
            collected += event.delta.text
            input.onDelta(event.delta.text)
          } else if (event.type === 'permission_request') {
            home.raiseInteraction({
              botId: input.bot.botId,
              taskId: input.taskId,
              ownerKind: 'session',
              ownerId: sessionId,
              ownerRevision: 1,
              replyTarget: sessionId,
              interactionKind: 'permission',
              toolName: event.request.toolName,
              questionId: event.request.requestId,
              prompt: event.request.decisionReason || `Allow ${event.request.toolName}?`,
              options: event.request.allowAlwaysAllow ? ['allow', 'allow_always', 'deny'] : ['allow', 'deny'],
            })
          } else if (event.type === 'ask_user_question') {
            home.raiseInteraction({
              botId: input.bot.botId,
              taskId: input.taskId,
              ownerKind: 'session',
              ownerId: sessionId,
              ownerRevision: 1,
              replyTarget: sessionId,
              interactionKind: 'question',
              questionId: event.request.requestId,
              prompt: event.request.questions.map((q) => q.question).join('\n'),
              options: event.request.questions.length === 1 ? event.request.questions[0]?.options?.map((o) => o.label) : undefined,
              questions: event.request.questions.map((q) => ({
                question: q.question,
                ...(q.header ? { header: q.header } : {}),
                ...(q.options?.length ? { options: q.options.map((o) => ({ label: o.label, ...(o.description ? { description: o.description } : {}) })) } : {}),
                ...(q.multiSelect ? { multiSelect: true } : {}),
              })),
            })
          } else if (event.type === 'plan_approval') {
            home.raiseInteraction({
              botId: input.bot.botId,
              taskId: input.taskId,
              ownerKind: 'session',
              ownerId: sessionId,
              ownerRevision: 1,
              replyTarget: sessionId,
              interactionKind: 'plan_approval',
              questionId: event.request.requestId,
              prompt: event.request.planContent || 'Approve execution plan?',
              options: ['approve', 'reject'],
            })
          } else if (event.type === 'message_usage') {
            if (typeof event.inputTokens === 'number') inputTokens += event.inputTokens
            if (typeof event.outputTokens === 'number') outputTokens += event.outputTokens
            if (typeof event.cacheReadTokens === 'number') cachedInputTokens += event.cacheReadTokens
            if (typeof event.costUsd === 'number' && Number.isFinite(event.costUsd)) {
              costUsd += event.costUsd
              sawKnownCost = true
            } else {
              sawUnknownCost = true
            }
          } else if (event.type === 'message_error') {
            settled = true
            streamError = event.error || 'Harness turn failed'
            input.onError(streamError)
          }
        })
        try {
          if (input.signal.aborted || home.getInvocationStatus(input.invocationId) === 'cancelled') {
            throw Object.assign(new Error('Invocation cancelled before send'), { code: 'cancelled' })
          }
          const contextMode = input.contextMode ?? 'auto'
          const pendingItems = input.newContext || contextMode === 'none'
            ? []
            : listPendingContextForSession({
                botId: input.bot.botId,
                sessionId,
                currentInvocationId: input.invocationId,
                currentEntryId: input.event.entryId,
                currentReplyEntryId: input.replyEntryId,
              })
          const selectedItems = input.contextIds
            ? pendingItems.filter((item) => input.contextIds!.includes(item.id))
            : pendingItems
          const missedContext = formatPendingContext(selectedItems)
          const memory = learning.memoryUpdate(input.bot.botId,sessionId)
          const contentToSend = [memory?.text,missedContext,prepared.content].filter(Boolean).join('\n\n')
          input.onHandoffAccepted?.(sessionRef)
          await activeSession.send({
            content: contentToSend,
            clientMessageId: input.event.clientMessageId,
            ...(prepared.images ? { images: prepared.images } : {}),
            ...(input.runtime.model ? { model: input.runtime.model } : {}),
            ...(input.runtime.effort ? { effort: input.runtime.effort as never } : {}),
          })
          settled = true
          if (streamError !== null) {
            throw Object.assign(new Error(streamError), { code: 'turn_failed' })
          }
          input.signal.throwIfAborted()
          memory?.ack()
          const pricingKnown = sawKnownCost && !sawUnknownCost
          const usage: Partial<BotUsageSnapshot> = {
            inputTokens,
            outputTokens,
            cachedInputTokens,
            costUsd: pricingKnown ? costUsd : null,
            pricingKnown,
          }
          return { sessionRef, ...(collected ? { text: collected } : {}), usage }
        } finally {
          input.signal.removeEventListener('abort', onAbort)
          stopListening()
        }
      })
    },
    runConsultation: async (input) => {
      const existing = input.reuseSessionId ? deps.sessions.getSession(input.reuseSessionId) : null
      const toolsConstraint = input.tools !== undefined
        ? (input.tools.length === 0
            ? 'Consultation tool guidance: do NOT invoke any tools; answer solely from the provided prompt and data.'
            : `Consultation tool guidance: limit tool use to [${input.tools.join(', ')}].`)
        : undefined
      const session = existing ?? deps.sessions.createSession({
        id: input.binding.sessionId,
        projectPath: input.bot.homePath,
        providerId: baseSessionProviderId(input.runtime.harnessId, input.runtime.acpAgentId),
        botId: input.bot.botId,
        ephemeral: !input.reuseSessionId,
        ...(input.runtime.acpAgentId ? { acpAgentId: input.runtime.acpAgentId } : {}),
        ...(toolsConstraint ? { systemPromptAppend: toolsConstraint } : {}),
        ...(input.runtime.providerId ? { apiProviderId: input.runtime.providerId } : {}),
        ...(input.runtime.model ? { model: input.runtime.model } : {}),
        ...(input.runtime.effort ? { effort: input.runtime.effort as never } : {}),
        ...(input.runtime.permissionMode ? { permissionMode: input.runtime.permissionMode as never } : {}),
        ...(input.runtime.sandboxMode ? { sandboxMode: input.runtime.sandboxMode as never } : {}),
      })
      const sid = session.id
      const promptParts = [
        input.prompt,
        ...(input.data !== undefined ? ['', 'Data:', JSON.stringify(input.data)] : []),
        ...(input.artifacts?.length ? ['', 'Artifacts:', JSON.stringify(input.artifacts)] : []),
      ].join('\n')

      return serializeSessionTurn(sid, async () => {
        let collected = ''
        let streamError: string | null = null
        let inputTokens = 0
        let outputTokens = 0
        const stopListening = deps.sessions.onAny((id, event, replay) => {
          if (replay || id !== sid) return
          if (event.type === 'content_delta' && event.delta.type === 'text' && typeof event.delta.text === 'string') {
            collected += event.delta.text
          } else if (event.type === 'message_usage') {
            if (typeof event.inputTokens === 'number') inputTokens += event.inputTokens
            if (typeof event.outputTokens === 'number') outputTokens += event.outputTokens
          } else if (event.type === 'message_error') {
            streamError = event.error || 'Consultation turn failed'
          }
        })
        try {
          await session.send({
            content: promptParts,
            clientMessageId: `consult_${randomUUID()}`,
            ...(input.runtime.model ? { model: input.runtime.model } : {}),
            ...(input.runtime.effort ? { effort: input.runtime.effort as never } : {}),
          })
          if (streamError !== null) {
            throw Object.assign(new Error(streamError), { code: 'turn_failed' })
          }
          return {
            sessionRef: { environmentId: input.bot.environmentId, sessionId: sid, projectPath: input.bot.homePath },
            text: collected,
            usage: { inputTokens, outputTokens, costUsd: null, pricingKnown: false },
          }
        } finally {
          stopListening()
          if (!input.reuseSessionId) {
            await deps.sessions.disposeSession(sid).catch(() => undefined)
          }
        }
      })
    },
    listPendingContext: ({ botId, sessionId, currentInvocationId, limit }) => {
      const targetSessionId = sessionId ?? newestBotSessionId(botId, 'home')
      if (!targetSessionId) return []
      return listPendingContextForSession({
        botId,
        sessionId: targetSessionId,
        currentInvocationId,
        limit,
      })
    },
    inspectSession: async (botId, sessionId) => {
      const targetId = sessionId ?? deps.bots.get(botId)?.homeSessionId
      if (!targetId) return null
      const live = deps.sessions.getSession(targetId)
      if (!live) return null
      const activity = live.activityStatus()
      const contextTokens = live.snapshot.contextTokens ?? 0
      const lastMsg = live.snapshot.messages.at(-1)
      const lastActivityAt = lastMsg?.createdAt ? new Date(lastMsg.createdAt).toISOString() : null
      const cache = estimateCacheState(lastActivityAt)
      return {
        sessionRef: { environmentId: 'local', sessionId: live.id, projectPath: live.projectPath },
        busy: activity !== 'idle' && activity !== 'error',
        hasPendingInteractions: live.getPendingInteractions().length > 0,
        contextTokens,
        contextWindow: null,
        contextRatio: null,
        cacheState: cache.state,
        cacheExpiresAt: cache.expiresAt,
        lastActivityAt,
      }
    },
    isRuntimeAvailable: (bot, runtime) => {
      if (bot.environmentId === 'local') {
        const enabled = getHarnessManager().get(runtime.harnessId).enabled
        if (!enabled) return { available: false, reason: 'disabled' }
      }
      return { available: true, reason: 'ready' }
    },
    listHostCapabilities: (bot) => {
      return bot.environmentId === 'local'
        ? ['files', 'bot_action', 'layout', 'decision']
        : ['files', 'bot_action']
    },
    layoutSnapshot: async (bot) => {
      if (bot.environmentId !== 'local') {
        throw Object.assign(new Error('Layout control is only available for local desktop bots'), { code: 'capability_unavailable' })
      }
      return pinnedDesktopLayoutCall('layoutSnapshot', {})
    },
    layoutAct: async (bot, request, signal) => {
      if (bot.environmentId !== 'local') {
        throw Object.assign(new Error('Layout control is only available for local desktop bots'), { code: 'capability_unavailable' })
      }
      return pinnedDesktopLayoutCall('layoutAct', { request }, { signal })
    },
    callHostTool: async (bot, name, args) => {
      const sessionId = deps.bots.get(bot.botId)?.homeSessionId
      if (!sessionId) {
        throw Object.assign(new Error(`No active session for host tool ${name}`), { code: 'failed_precondition' })
      }
      return executeSuperoneMcpTool(sessionId, name, args)
    },
    decisionChoose: runDecisionChoose,
    decisionBoolean: runDecisionBoolean,
    executeMessagePipeline: async ({ bot, event, homeSend, homeReply, budget, onEffect, onRevision }) => {
      if (!behaviorsRef) {
        return { stopped: false, pipelineError: true, error: 'Bot behaviors service is not initialized.' }
      }
      learning.assertCanRun(bot.botId)
      return behaviorsRef.executePipeline(bot.botId, 'message', { type: 'message', ...event }, {
        homeSend, homeReply, budget, signal: budget.signal, invocationId:event.invocationId, onEffect, onRevision,
      }).catch(error => ({ stopped:false, pipelineError:true, error:redactText(String(error)) }))
    },
    onSessionSettled: async input => {
      await notifySessionSettled(input)
      return learning.queue.revisionOf(input.botId,input.sessionId)
    },
    getCurrentHomeSessionId: (botId) => newestBotSessionId(botId, 'home'),
    onTaskSettled: learning.taskSettled,
  })
  routerRef = router

  const behaviors = new BotBehaviorsService({
    db: getDb,
    resolveBot: (botId) => {
      const meta = resolveBotMeta(botId)
      if (!meta) return null
      if (meta.environmentId !== 'local') throw Object.assign(new Error('Bot programs are unavailable on this execution environment'),{code:'capability_unavailable'})
      const superoneHome = typeof deps.bots.superoneHome === 'function' ? deps.bots.superoneHome() : null
      return {
        botId: meta.botId,
        homePath: meta.homePath,
        reviewEnabled: meta.reviewEnabled,
        spec: meta.spec,
        ...(superoneHome ? {
          userPath: botUserFile(superoneHome),
          machinePath: botMachineFile(superoneHome, meta.spec.computer),
        } : {}),
      }
    },
    decisionChoose: runDecisionChoose,
    decisionBoolean: runDecisionBoolean,
    checkActivation: learning.checkActivation,
    onPublishing: learning.onPublishing,
    onVerification: learning.onVerification,
    homeRead: ({ bot, limit }) => {
      try {
        const page = home.readHome({ botId: bot.botId, limit: limit ?? 12 }, { principalId: `bot:${bot.botId}`, kind: 'host' })
        const entries = page.entries
          .filter((entry) => entry.authorKind !== 'system' && entry.text.trim().length > 0)
          .map((entry) => ({
            role: entry.authorKind === 'user' ? 'user' : 'assistant',
            text: redactText(entry.text.trim()).slice(0, 400),
          }))
        const homeSessionId = botHomeIdFor(bot.botId)
        const reactions = readRecentReactionSummaries(bot.botId, homeSessionId)
        return reactions.length > 0 ? { entries, reactions } : { entries }
      } catch {
        return { entries: [] }
      }
    },
    sessionRead: async ({ bot, sessionId, limit }) => {
      try {
        learning.assertCanRun(bot.botId)
        if (typeof sessionId !== 'string') return null
        const evidence = learning.readEvidence(bot.botId,sessionId)
        if (evidence) return evidence
        const owner = deps.bots.sessionBot(sessionId)
        const binding = getBotSessionRole(getDb(),sessionId)
        if (!owner || owner.bot.id !== bot.botId || owner.review || !['home','work'].includes(owner.role)
          || (binding && (binding.botId !== bot.botId || (binding.accessScope && binding.accessScope !== 'local')))
          || learning.isReview(bot.botId,sessionId)) return null
        const live = deps.sessions.getSession(sessionId) ?? await deps.sessions.resumeSession(sessionId, { passive: true })
        if (!live?.snapshot?.messages?.length) return null
        const role = getBotSessionRole(getDb(), sessionId)?.role
        const messages = live.snapshot.messages
          .filter((msg) => (msg.role === 'user' || msg.role === 'assistant') && msg.providerId !== 'system')
          .slice(-(limit ?? 16))
          .map((msg) => {
            const raw = typeof msg.content === 'string'
              ? msg.content
              : Array.isArray(msg.content)
                ? msg.content.map((part) => (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string' ? part.text : '')).join('\n')
                : ''
            return { role: msg.role, text: redactText(raw.trim()).slice(0, 400) }
          })
          .filter((msg) => msg.text.length > 0)
        if (messages.length === 0) return null
        const reactions = readRecentReactionSummaries(bot.botId, sessionId)
        return {
          sessionId,
          ...(role ? { role } : {}),
          messages,
          ...(reactions.length > 0 ? { reactions } : {}),
        }
      } catch {
        return null
      }
    },
    sessionSpawn: learning.spawn,
    startRebaseSession: async ({ bot, prompt }) => {
      learning.assertCanRun(bot.botId)
      const meta = resolveBotMeta(bot.botId)
      if (!meta) throw Object.assign(new Error(`Bot not found: ${bot.botId}`), { code: 'not_found' })
      const session = deps.sessions.createSession({
        projectPath: meta.homePath,
        providerId: baseSessionProviderId(meta.spec.runtime.harnessId, meta.spec.runtime.acpAgentId),
        botId: meta.botId,
        ...(meta.spec.runtime.acpAgentId ? { acpAgentId: meta.spec.runtime.acpAgentId } : {}),
        ...(meta.spec.runtime.model ? { model: meta.spec.runtime.model } : {}),
      })
      await session.send({ content: prompt, clientMessageId: `rebase_${randomUUID()}` })
      return { sessionId: session.id }
    },
    onChanged: (botId) => {
      deps.sendIpc?.(BOT_CHANNELS.homeChanged, botId)
      notifyBotList()
    },
  })
  behaviorsRef = behaviors

  const resolveBotForSession = (sessionId: string) => {
    const owner = deps.bots.sessionBot(sessionId)
    if (!owner?.bot.homePath || owner.bot.spec?.computer.kind !== "host") return null
    const signal = learning.checkActivation(owner.bot.id, sessionId)
    return { botId: owner.bot.id, homePath: owner.bot.homePath, role: owner.role, signal }
  }

  setBotActionToolRuntime({
    db: getDb,
    resolveBotForSession,
  })
  setBotBehaviorToolRuntime({
    behaviors,
    resolveBotForSession,
  })

  instance = {
    home,
    router,
    behaviors,
    notifySessionSettled,
    resumeLearning:learning.queue.resume,
    recordEvidence:learning.evidence,
    dispose: () => {
      learning.dispose()
      router.dispose()
      setBotActionToolRuntime(null)
      setBotBehaviorToolRuntime(null)
    },
  }

  learning.start()
  for (const pending of home.reconcilePendingDispatches()) {
    const principal: BotHomePrincipal = { principalId: pending.request.principalId, kind: 'host' }
    void router.dispatchHomeSend({
      botId: pending.request.botId,
      requestId: pending.request.requestId,
      invocationId: pending.invocation.invocationId,
      principal,
      newContext: pending.request.newContext === true,
    }).catch((err: unknown) => {
      log.warn('[bots] reconciling pending dispatch %s failed: %s', pending.invocation.invocationId, String(err))
    })
  }

  const remoteBotsToCatchUp = new Set<string>()
  for (const uncertain of home.listUncertainDispatches()) {
    const meta = resolveBotMeta(uncertain.request.botId)
    if (meta && meta.environmentId !== 'local') {
      remoteBotsToCatchUp.add(meta.botId)
    } else if (meta && uncertain.invocation.dispatchPhase === 'effect_uncertain' &&
      uncertain.invocation.bootId !== home.bootId) {
      // A local action may have run even if the process died before its reply.
      const { invocationId, taskId, botId } = uncertain.invocation
      const error = 'Bot execution interrupted. Check completed actions before retrying.'
      getDb().transaction(() => {
        if (!home.completeInvocation(invocationId, 'failed', { error })) return
        const writer = home.beginReply({
          botId, taskId, invocationId, requestId: uncertain.request.requestId, authorKind: 'system',
        })
        home.finishReply({ entryId: writer.entry.entryId, writerToken: writer.writerToken, status: 'failed', text: error })
      })()
    }
  }
  for (const pendingStop of home.listPendingRemoteStops()) {
    const meta = resolveBotMeta(pendingStop.botId)
    if (meta && meta.environmentId !== 'local') {
      remoteBotsToCatchUp.add(meta.botId)
    }
  }
  for (const botId of remoteBotsToCatchUp) {
    void router.catchUpRemoteBot(botId).catch((err: unknown) => {
      log.warn('[bots] startup remote catch-up for %s failed: %s', botId, String(err))
    })
  }

  return instance
}
