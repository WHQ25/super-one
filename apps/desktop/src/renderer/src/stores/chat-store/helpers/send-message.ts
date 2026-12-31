import { claimFirstSendDraft, consumeDraftForSession } from './draft-promote'
import { createSendWriteScope } from './send-write-scope'
import { HARNESS_STRATEGIES } from '@/harness-ui/strategies'
import { codexAccountId, isCodexAccountProvider } from '@superone/shared/codex-accounts'
import { isCompactSlashSend } from '@superone/shared/compact-boundary'
import { isRecapSlashSend } from '@superone/shared/recap-row'
import type { ChatMessage, ContentBlock, ImageAttachment } from '@superone/shared/agent-types'
import { composerBorderReminder, type ComposerBorderReminder } from '@superone/shared/composer-mode'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { pendingSlashCommandFrom } from '@superone/chat-core'
import { deliverUserSend } from './send-replay'
import { newMessageId } from '@superone/shared/message-id'
import { browserAnnotationContext, buildBrowserAnnotationText } from './browser-annotation'
import { imageEditContexts, imageEditToSend } from './image-edit'
import { miniAppContextText, quotedSelectionsText, replyCommentsText } from '@superone/shared/message-context-text'
import { createDefaultPerSessionState, createSessionId } from '../defaults'
import { createLocalTextUserMessage, formatCodexLoginStart, parseCodexCommand, resolveSessionCodexSelection, type CodexCommand } from './codex-helpers'
import { resetLock, type ChatStoreSet } from './lifecycle'
import { _getEffectiveSessionId } from './persistence'
import { applyCachedCodexPermissionPreset } from './prefs-cache'
import { commitPerSession, getProject, getScopedPerSession } from './store-helpers'
import { useQueuedSteeringStore } from '../../queued-steering'
import { isControlledElsewhere } from './remote-control'
import { CLAUDE_INTERCEPTED_COMMANDS, isRemoteSession } from '../index'
import type { ChatProvider, ChatStore, InputSegment, Mention, SendMessageOptions, SessionWriteTarget } from '../types'
import { callSession, hostTakesDesktopChoices, resetHostSession } from '@/lib/session-client'
import { formatEnvironmentMentionReminder } from '@superone/shared/environment-mention'
import { environmentIdForProjectKey } from '@superone/shared/session-location'
import { expandPathRefTagsForAgent, formatSessionMentionLine } from '@superone/shared/miniapp-prompt-tags'
import { imageEditTagIds } from '@superone/shared/image-edit-tags'
import { attachmentBlock, composerTextParts, joinComposerTextSegments } from '@superone/shared/user-message-parts'
import { isBuiltinCapabilityId } from '@superone/shared/capability-prompt-tags'
import { extensionBrowserForBundle, formatChromiumBrowserMentionReminder, isChromiumBrowserBundle } from '@superone/shared/chrome-browser-apps'
import { sendStartsStreaming, shouldQueueUserSend } from './session-send-request'
import { isAcpProtocolHarness, isAntigravityAcpAgent } from '@superone/shared/acp-brand'
import { resolveProvider } from './provider-routing'
import { sessionHasHostedTurn } from './session-liveness'
import { nodePrefsReady } from './agent-defaults'
import { applyPendingWorktree, deliverSessionTurn, ensureHostSession, sessionTurnRequest } from './session-turn'
import { botIdFromHomeSessionId, refreshBotHomeSession } from './bot-home-session'
import { resolveEffectiveProviderId } from '@/lib/provider-resolve'

async function isOfficialCodexProvider(apiProviderId: string | null): Promise<boolean> {
  if (isCodexAccountProvider(apiProviderId)) return true
  if (apiProviderId) return false
  // Settings imports the chat store, so resolve it lazily to avoid a module-init cycle.
  const { useSettingsStore } = await import('../../settings')
  const { platforms, credentials, bindings } = useSettingsStore.getState()
  return resolveEffectiveProviderId(
    platforms,
    credentials,
    bindings,
    'chat:codex',
    apiProviderId,
  ) === null
}

/**
 * Body of useChatStore.sendMessage extracted as a free-standing helper so
 * the store action stays a one-line dispatcher. Drives one full send turn:
 * - worktree activation when a pending base-branch is queued
 * - context/quote/miniapp-reminder suffix assembly
 * - provider resolution (claude vs codex) + codex slash-command parsing
 * - rotate SuperOne session id when first switching an empty draft to codex
 * - utility codex commands (reset/login/logout/plan) routed to the popup
 * - intercepted slash commands (/provider, /clear, /mcp, Grok /recap)
 * - user message appended (or queued during a claude streaming turn)
 * - the session made real on its host, then the turn sent through
 *   `window.environment` in every environment
 *
 * Optional `target` pins the send to a mosaic-tile (or other scoped) session so a
 * project-active pointer that has not yet flipped cannot steal the turn.
 *
 * Returns void; a send the host refuses is marked on its bubble with a replay
 * kept for Resend (see `deliverUserSend`), not re-thrown.
 */
export async function sendMessageImpl(
  set: ChatStoreSet,
  get: () => ChatStore,
  content: string,
  segments?: InputSegment[],
  explicitMentions?: Mention[],
  explicitAttachments?: ImageAttachment[],
  target?: SessionWriteTarget,
  options?: SendMessageOptions,
): Promise<void> {
  const projectPath = target?.projectPath ?? get().activeProject
  if (!projectPath) return

  const sessionId = target?.sessionId ?? getProject(get(), projectPath)._activeSessionId
  if (sessionId && getProject(get(), projectPath)._sessions[sessionId]?.interruptPending) return
  const writeScope = createSendWriteScope(set, get, projectPath, sessionId ? { projectPath, sessionId } : target)
  const resolveWriteSid = writeScope.sessionId
  const patchSession = writeScope.patch

  const handleCodexAccountCommand = async (
    command: 'login' | 'logout',
    apiProviderId: string | null,
  ): Promise<void> => {
    patchSession(() => ({ _pendingSlashCommand: '' }))
    try {
      const isOfficial = await isOfficialCodexProvider(apiProviderId)
      let popupContent: string
      if (!isOfficial) {
        popupContent = `/${command} is only available with the official OpenAI provider.`
      } else if (command === 'login') {
        popupContent = formatCodexLoginStart(
          await window.app.codexStartAccountLogin(projectPath, codexAccountId(apiProviderId) ?? undefined),
        )
      } else {
        await window.app.codexLogoutAccount(projectPath, apiProviderId)
        popupContent = 'Signed out of ChatGPT.'
      }
      patchSession(() => ({ slashCommandOutput: { command, content: popupContent } }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      patchSession((session) => ({
        messages: [...session.messages, {
          id: `slash-error-${Date.now()}`,
          role: 'assistant',
          content: [{ type: 'text', text: `Error: ${message}` }],
          status: 'error',
          createdAt: new Date().toISOString(),
          providerId: 'codex',
        }],
      }))
    }
  }

  // Mobile remote-control lock (another device owns the desktop session) — not node env.
  if (isRemoteSession(get(), projectPath, resolveWriteSid())) return
  // Another computer drives it (main or the node rejects the send); the composer is read-only.
  if (isControlledElsewhere(getScopedPerSession(get(), writeScope.target))) return

  const initialSession = getScopedPerSession(get(), writeScope.target)
  const initialProvider = resolveProvider(initialSession)
  const initialCodexCommand = initialProvider === 'codex'
    ? parseCodexCommand(content.trim())
    : null
  if (initialCodexCommand?.kind === 'login' || initialCodexCommand?.kind === 'logout') {
    await handleCodexAccountCommand(initialCodexCommand.kind, initialSession.apiProviderId)
    return
  }

  {
    const project = getProject(get(), projectPath)
    const session = getScopedPerSession(get(), writeScope.target)
    window.app.trace?.('session.lifecycle', 'sendMessage', {
      activeSid: project._activeSessionId,
      writeSid: resolveWriteSid(),
      status: session.status,
      provider: session.sessionProvider,
      msgCount: session.messages.length,
      knownSids: Object.keys(project._sessions),
    })
  }

  const isBotHomeTurn = Boolean(botIdFromHomeSessionId(resolveWriteSid()))
  const stageBeforeWorktree = initialSession.messages.length === 0
  if (!isBotHomeTurn && !stageBeforeWorktree && !await applyPendingWorktree(projectPath, writeScope)) return

  const session = getScopedPerSession(get(), writeScope.target)
  const annotations = session.browserAnnotations ?? []
  const annotationImages: ImageAttachment[] = annotations
    .filter((a) => a.screenshot)
    .map((a) => ({ mimeType: 'image/png', base64: a.screenshot as string, name: `annotation-${a.id}.png` }))
  // Prefer the doc-ordered attachments the composer collected from its editor
  // nodes; fall back to session state for non-editor callers (e.g. remote commands).
  const userAttachments = explicitAttachments ?? session.attachments
  const attachments: ImageAttachment[] = [...userAttachments, ...annotationImages]
  const annotationSuffix = annotations.map((a) => `\n\n${buildBrowserAnnotationText(a)}`).join('')
  // An edit goes with the changes the text still mentions (deleting a chip drops its change), or alone with its original.
  const mentionedEdits = new Set(imageEditTagIds(content))
  const attachmentIds = new Set(userAttachments.flatMap((attachment) => (attachment.id ? [attachment.id] : [])))
  const imageEditChips = (session.imageEdits ?? [])
    .flatMap((edit) => imageEditToSend(edit, mentionedEdits, attachmentIds) ?? [])
    .flatMap(imageEditContexts)
  const imageEditSuffix = imageEditChips.map((ctx) => `\n\n${ctx.content}`).join('')
  const mentions: Mention[] = explicitMentions ?? session.mentions

  const rawContent = content.trim()
  // When the composer supplies ordered segments, interleave text and attachment
  // blocks so the sent message preserves each chip's inline position. Browser
  // annotation screenshots have no inline anchor, so they trail at the end.
  const hasInlineAttachments = !!segments?.some((s) => 'attachmentId' in s)
  let userContent: ContentBlock[] = hasInlineAttachments
    ? [
        ...segments!.flatMap((seg): ContentBlock[] => {
          if ('attachmentId' in seg) {
            const att = userAttachments.find((a) => a.id === seg.attachmentId)
            return att ? [attachmentBlock(att)] : []
          }
          return seg.text ? [{ type: 'text' as const, text: seg.text, isPaste: seg.isPaste }] : []
        }),
        ...annotationImages.map(attachmentBlock),
      ]
    : [
        ...attachments.map(attachmentBlock),
        ...(segments && segments.length > 0
          ? segments.flatMap((s) => ('attachmentId' in s ? [] : [{ type: 'text' as const, text: s.text, isPaste: s.isPaste }]))
          : rawContent ? [{ type: 'text' as const, text: rawContent }] : []),
      ]

  const activeContexts = Object.values(session.miniAppContexts).filter(
    (slot) => slot.mode === 'inject' || slot.checked,
  )
  // A Resend rebuilds these blocks from the bubble with `messageContextSuffix`; keep the two in step.
  const contextSuffix = activeContexts.map((ctx) => `\n\n${miniAppContextText(ctx)}`).join('')
  const userSelections = session.userSelections
  const replyToEntryId = session.replyToEntryId ?? undefined
  const quoteText = session.replyToQuoteText ?? userSelections[0] ?? undefined
  const quoteSuffix = userSelections.length > 0 ? `\n\n${quotedSelectionsText(userSelections)}` : ''
  const replyComments = session.replyComments
  const replyCommentSuffix = replyComments.length > 0 ? `\n\n${replyCommentsText(replyComments)}` : ''
  const messageReplyComments = replyComments.map(({ quote, text }) => ({ quote, text }))
  const effectiveProvider: ChatProvider = resolveProvider(session)
  // @codex / @grok — the agent id is already decided, so the reminder pins it
  // and tells the model to skip session_collab_list_agents entirely.
  let agentReminderSuffix = ''
  const agentMentions = mentions.filter((m) => m.kind === 'agent-profile' && m.value)
  if (agentMentions.length > 0) {
    const { formatAgentMentionReminder } = await import('@superone/shared/agent-mention-tags')
    agentReminderSuffix = formatAgentMentionReminder(agentMentions)
  }

  const miniAppMentions = mentions.filter((m) => m.kind === 'miniapp')
  let sessionReminderSuffix = ''
  const sessionMentions = mentions.filter((m) => m.kind === 'session' && m.value)
  if (sessionMentions.length > 0 || session.continuesFrom) {
    const lines: string[] = [
      'User @-mentioned SuperOne session(s). Use SuperOne sessionId (NOT provider/harness session ids).',
      '',
      'Archive (read-only):',
      '- session_read({ sessionId, environmentId?, view: "meta" | "user" | "assistant" | "text" | "tools" })',
      '- session_search / session_list when you need to locate messages first',
      'Prefer progressive views; do not dump entire transcripts into context.',
      '',
      'Live collaboration with an existing session (requires user approval):',
      '- session_collab_request({ launches: [{ mode: "link", sessionId, environmentId?, summary, task? }] })',
      '- You MUST pass sessionId from the list below; never invent ids.',
      '- After approval: session_collab_start → session_collab_send / session_collab_retrieve.',
      '- Do NOT use mode "spawn" or "handoff" for an already-existing session (both create a new session).',
      '',
      'Mentioned sessions:',
    ]
    const seen = new Set<string>()
    for (const m of sessionMentions) {
      if (!m.value || seen.has(m.value)) continue
      seen.add(m.value)
      lines.push(formatSessionMentionLine(m))
    }
    if (session.continuesFrom && !seen.has(session.continuesFrom)) {
      seen.add(session.continuesFrom)
      lines.push(formatSessionMentionLine({
        value: session.continuesFrom,
        displayName: session.continuesFrom,
        environmentId: environmentIdForProjectKey(projectPath),
      }))
    }
    if (session.continuesFrom) {
      lines.push(
        '',
        `This session continues ${session.continuesFrom} in a fresh context. It took over that session's collaboration`
        + ' channels: its parent, children and linked peers now reach this session. Call session_collab_retrieve to list them.',
      )
    }
    sessionReminderSuffix = `\n\n<superone-session-reminder>\n${lines.join('\n')}\n</superone-session-reminder>`
  }
  const environmentReminderSuffix = formatEnvironmentMentionReminder(
    mentions.filter((m) => m.kind === 'environment' && m.value),
  )
  let capabilityReminderSuffix = ''
  // Attachments between words keep their place in the agent's text by name.
  let agentContent = expandPathRefTagsForAgent(hasInlineAttachments ? joinComposerTextSegments(composerTextParts(userContent)).trim() : rawContent)
  if (
    /^\/workflow\s+\S+/i.test(agentContent) &&
    !(isAcpProtocolHarness(effectiveProvider) && isAntigravityAcpAgent(session.acpAgentId))
  ) {
    const { rewriteWorkflowCommandForAgent } = await import(
      '../../../lib/workflow/workflow-cli-args'
    )
    const { getWorkflowArgSpecs } = await import(
      '../../../lib/workflow/workflow-arg-specs-cache'
    )
    agentContent = rewriteWorkflowCommandForAgent(agentContent, getWorkflowArgSpecs)
  }
  const capabilityMentions = mentions.filter((m) => isBuiltinCapabilityId(m.kind))
  const desktopAppMentions = mentions.filter((m) => m.kind === 'desktop-app')
  if (capabilityMentions.length > 0) {
    const {
      CAPABILITY_TAG_REGEX,
      getBuiltinCapability,
      wrapCapabilityMention,
      formatCapabilityReminderLine,
      isBuiltinCapabilityId,
    } = await import('@superone/shared/capability-prompt-tags')
    // Agent-facing payload always uses English capability labels, even when the
    // user bubble keeps a localized chip name in the stored user message.
    agentContent = agentContent.replace(CAPABILITY_TAG_REGEX, (full, _name, id) => {
      const capId = String(id).trim()
      if (!isBuiltinCapabilityId(capId)) return full
      return wrapCapabilityMention(capId)
    })
    const lines: string[] = [
      'User mentioned built-in capabilities; prefer these MCP tools when relevant:',
    ]
    // Dedupe by kind — selecting the same chip twice should not double the hint.
    const seen = new Set<string>()
    for (const m of capabilityMentions) {
      if (seen.has(m.kind)) continue
      seen.add(m.kind)
      const cap = getBuiltinCapability(m.kind)
      if (!cap) continue
      lines.push(formatCapabilityReminderLine(cap, effectiveProvider === 'codex' ? 'codex' : 'claude'))
    }
    capabilityReminderSuffix = `\n\n<superone-capability-reminder>\n${lines.join('\n')}\n</superone-capability-reminder>`
  }
  const desktopAppReminder = (mentions: Mention[]) => {
    if (mentions.length === 0) return ''
    const lines: string[] = [
      'User @-mentioned these installed desktop apps. Computer Use is temporarily authorized for them for this session — do NOT request another grant for these bundle ids.',
      'Prefer computer_* tools when interacting with them:',
    ]
    const seen = new Set<string>()
    for (const m of mentions) {
      if (!m.value || seen.has(m.value)) continue
      seen.add(m.value)
      lines.push(`- "${m.displayName || m.value}" (bundleId: ${m.value})`)
    }
    if (seen.size === 0) return ''
    if (!capabilityMentions.some((m) => m.kind === 'computer')) {
      lines.push(
        'Tools start with "mcp__superone__computer_" (Claude) or "mcp__superone.computer_" (Codex).',
      )
    }
    return `\n\n<superone-desktop-app-reminder>\n${lines.join('\n')}\n</superone-desktop-app-reminder>`
  }
  // MCP server items: the host reads their text now so the model need not call a tool for it.
  // No session yet means no server answered a search either, so there is nothing to read.
  const mcpMentionSid = resolveWriteSid()
  const readMcpResources = async () => mcpMentionSid && mentions.some((m) => m.kind === 'mcp-resource')
    ? import('../../../lib/mcp-apps/mention-content').then(({ mcpMentionContentForModel }) =>
      mcpMentionContentForModel(projectPath, mcpMentionSid, mentions))
    : ''
  // Desktop-app and Chrome-extension reminders are appended after the host says which path each app took.
  let finalContent =
    agentContent +
    contextSuffix +
    quoteSuffix +
    replyCommentSuffix +
    sessionReminderSuffix +
    environmentReminderSuffix +
    agentReminderSuffix +
    capabilityReminderSuffix +
    annotationSuffix +
    imageEditSuffix
  const codexCommand = parseCodexCommand(rawContent)
  // Note: codex command is re-built after grant if a desktop-app or browser reminder is added.
  let resolvedCodexCommand: CodexCommand | null = effectiveProvider === 'codex'
    ? (codexCommand ?? { kind: 'run', prompt: finalContent })
    : null
  const isRunSend = !resolvedCodexCommand || resolvedCodexCommand.kind === 'run'
  const isQueuedSend = shouldQueueUserSend(effectiveProvider, session.status, isRunSend)
  const startsStreaming = sendStartsStreaming(effectiveProvider, isQueuedSend)


  if (!session.sessionProvider) {
    patchSession(() => ({
      sessionProvider: effectiveProvider,
      preferredProvider: effectiveProvider,
    }))
  }

  // Promote empty drafts to Codex in place (same SuperOne sid). Main dispose+
  // recreate on send/prewarm handles harness mismatch. Only mint a new sid when
  // carrying a non-empty non-Codex transcript into a Codex first turn.
  if (effectiveProvider === 'codex' && session.sessionProvider !== 'codex') {
    const previousSid = resolveWriteSid()
    const currentSess = previousSid
      ? getProject(get(), projectPath)._sessions[previousSid]
      : null
    if (currentSess && currentSess.messages.length === 0) {
      set((s) => {
        const proj = getProject(s, projectPath)
        const sid = previousSid
        if (!sid || !proj._sessions[sid]) return {}
        return {
          projectSessions: {
            ...s.projectSessions,
            [projectPath]: {
              ...proj,
              _sessions: {
                ...proj._sessions,
                [sid]: {
                  ...proj._sessions[sid],
                  sessionProvider: 'codex',
                  preferredProvider: 'codex',
                  _providerSessionId: null,
                },
              },
            },
          },
        }
      })
    } else {
      const nextSid = createSessionId()
      set((s) => {
        const proj = getProject(s, projectPath)
        const currentSid = previousSid
        const nextSessions = { ...proj._sessions }
        nextSessions[nextSid] = {
          ...applyCachedCodexPermissionPreset(projectPath, createDefaultPerSessionState()),
          cwd: currentSess?.cwd ?? '',
          sessionProvider: 'codex',
          preferredProvider: 'codex',
        }
        const nextActive = currentSid && proj._activeSessionId === currentSid
          ? nextSid
          : proj._activeSessionId
        return {
          projectSessions: {
            ...s.projectSessions,
            [projectPath]: {
              ...proj,
              _activeSessionId: nextActive,
              _sessions: nextSessions,
            },
          },
        }
      })
      if (writeScope.target && previousSid) {
        writeScope.target = { projectPath, sessionId: nextSid }
        void import('@/stores/mosaic').then(({ useMosaicStore }) => {
          useMosaicStore.getState().replaceTileSession(projectPath, previousSid, nextSid)
        }).catch(() => {})
      } else if (writeScope.target) {
        writeScope.target = { projectPath, sessionId: nextSid }
      }
    }
  }

  patchSession(() => ({ _pendingSlashCommand: pendingSlashCommandFrom(finalContent) }))

  const codexSessionId = resolvedCodexCommand
    ? (writeScope.target?.sessionId ?? _getEffectiveSessionId(getProject(get(), projectPath)))
    : null

  // Utility codex commands → popup (no chat messages); errors fall through to in-chat assistant error message
  if (resolvedCodexCommand) {
    const utilityKind = resolvedCodexCommand.kind
    if (utilityKind === 'reset' || utilityKind === 'login' || utilityKind === 'logout' || utilityKind === 'plan' || utilityKind === 'review-picker') {
      patchSession(() => ({ _pendingSlashCommand: '' }))
      try {
        let popupContent: string
        if (utilityKind === 'review-picker') {
          get().setShowReviewPanel(true, resolvedCodexCommand.mode)
          return
        } else if (utilityKind === 'reset') {
          if (codexSessionId) await resetHostSession(projectPath, codexSessionId)
          popupContent = 'Codex thread has been reset.'
        } else if (utilityKind === 'login' || utilityKind === 'logout') {
          await handleCodexAccountCommand(utilityKind, session.apiProviderId)
          return
        } else if (utilityKind === 'plan') {
          get().setSelectedCodexCollaborationMode('plan')
          return
        }
        patchSession(() => ({
          slashCommandOutput: { command: utilityKind, content: popupContent },
        }))
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        const errorMsg: ChatMessage = {
          id: `slash-error-${Date.now()}`,
          role: 'assistant',
          content: [{ type: 'text', text: `Error: ${msg}` }],
          status: 'error',
          createdAt: new Date().toISOString(),
          providerId: 'codex',
        }
        patchSession((sess) => ({
          messages: [...sess.messages, errorMsg],
        }))
      }
      return
    }
  }

  // /provider command retired — provider selection moved into the model selector (kept for reference)
  // {
  //   const providerMatch = rawContent.match(/^\/provider$/)
  //   if (providerMatch) {
  //     patchSession(() => ({ _pendingSlashCommand: '' }))
  //     useChatStore.getState().openProviderPopup()
  //     return
  //   }
  // }

  const slashName = rawContent.match(/^\/(\S+)$/)?.[1]
  if (slashName) {
    const slash = HARNESS_STRATEGIES[effectiveProvider].slash
    const isBlockedWorkflow =
      slashName === 'workflows' && isAcpProtocolHarness(effectiveProvider) && isAntigravityAcpAgent(session.acpAgentId)
    const hostCommand =
      !isBlockedWorkflow && slash.hostCommands.includes(slashName)
        ? CLAUDE_INTERCEPTED_COMMANDS[slashName]
        : undefined
    if (hostCommand) {
      patchSession(() => ({ _pendingSlashCommand: '' }))
      await hostCommand()
      return
    }
    const ran = await slash.run?.(slashName, {
      session,
      projectPath,
      sessionId: resolveWriteSid(),
      patch: (update) => patchSession(() => update),
    })
    if (ran) return
  }

  const userMessageId = options?.clientMessageId || newMessageId('user')
  // Annotations and image edits ride along as contexts so the bubble shows them even when nothing was typed.
  const sentContexts = [
    ...activeContexts.map((ctx) => ({ appId: ctx.appId, appName: ctx.appName, summary: ctx.summary, content: ctx.content, color: ctx.color })),
    ...annotations.map(browserAnnotationContext),
    ...imageEditChips,
  ]
  const messageContexts = sentContexts.length > 0 ? sentContexts : undefined
  const userMessage: ChatMessage = {
    ...createLocalTextUserMessage(userMessageId, rawContent),
    content: userContent,
    attachments: attachments.length > 0 ? attachments : undefined,
    contexts: messageContexts,
    userSelections: userSelections.length > 0 ? userSelections : undefined,
    replyToEntryId,
    quoteText: replyToEntryId ? quoteText : undefined,
    replyComments: messageReplyComments.length > 0 ? messageReplyComments : undefined,
  }
  const isCompactSlash = isCompactSlashSend(effectiveProvider, finalContent)
  const isRecapSlash = !isQueuedSend && isRecapSlashSend(effectiveProvider, finalContent)
  const awaitsReply = !isQueuedSend && !isCompactSlash && !isRecapSlash
  const caps = HARNESS_CAPABILITIES[effectiveProvider]
  const promotedBorderTurn: ComposerBorderReminder | null = (() => {
    if (!awaitsReply || !session.composerBorderArmed) return null
    const codexReasoningEffort = caps.supportsPersistentEffort && isRunSend
      ? resolveSessionCodexSelection(
          projectPath,
          getProject(get(), projectPath).codexModels,
          session.selectedCodexModel,
          session.selectedCodexReasoningEffort,
        ).reasoningEffort
      : null
    return session.composerBorderArmed === composerBorderReminder({
      promptKeywords: caps.promptKeywords,
      ultracode: session.ultracode,
      codexReasoningEffort,
    })
      ? session.composerBorderArmed
      : null
  })()
  const sendingSid = resolveWriteSid()
  const firstSendDraft = stageBeforeWorktree && sendingSid
    ? claimFirstSendDraft(projectPath, sendingSid, session.draftId)
    : undefined
  const steersQueued = isQueuedSend && Boolean(options?.steer)
  if (steersQueued) useQueuedSteeringStore.getState().mark(userMessageId)
  set((s) => ({
    ...commitPerSession(s, writeScope.target, (sess) => ({
      ...(!isQueuedSend ? { messages: [...sess.messages, userMessage] } : {}),
      ...(!isQueuedSend && rawContent && !sess.messages.some((message) => message.role === 'user')
        ? { _animateInitialTitle: true } : {}),
      ...(isQueuedSend ? { queuedMessages: [...sess.queuedMessages, userMessage] } : {}),
      attachments: [],
      browserAnnotations: [],
      imageEdits: [],
      mentions: [],
      miniAppContexts: {},
      userSelections: [],
      replyToEntryId: null,
      replyToQuoteText: null,
      replyComments: [],
      codexPlanRejectHintActive: false,
      additionalDirsDirty: false,
      draftId: null,
      ...(firstSendDraft ? { firstSendDraft } : {}),
      ...(isCompactSlash ? { _pendingCompactUserId: userMessageId } : {}),
      ...(isRecapSlash ? { isRecapping: true } : {}),
      ...(awaitsReply ? { awaitingAssistantReply: true } : {}),
      ...(startsStreaming ? { status: 'streaming' as const } : {}),
      ...(promotedBorderTurn ? { composerBorderTurn: promotedBorderTurn, composerBorderArmed: null } : {}),
    })),
    isOpen: true,
  }))
  // A first turn paints before worktree or host round trips. Keep that row
  // when worktree activation resets the transcript, and write to this pane.
  const retryState = () => ({
    ...(awaitsReply ? { awaitingAssistantReply: true } : {}),
    ...(startsStreaming ? { status: 'streaming' as const } : {}),
    ...(promotedBorderTurn ? { composerBorderTurn: promotedBorderTurn, composerBorderArmed: null } : {}),
  })
  const failureState = () => ({
    _pendingSlashCommand: '',
    ...(startsStreaming ? { status: 'idle' as const } : {}),
    ...(promotedBorderTurn ? { composerBorderTurn: null, composerBorderArmed: promotedBorderTurn } : {}),
  })
  const prepareSession = async () => {
    if (isBotHomeTurn) {
      const turnChoices = getScopedPerSession(get(), writeScope.target)
      const mcpResourceSuffix = await readMcpResources()
      if (mcpResourceSuffix) {
        finalContent += mcpResourceSuffix
        userContent = [...userContent, { type: 'text', text: mcpResourceSuffix.trim() }]
        patchSession(s => ({
          messages: s.messages.map(message => message.id === userMessageId ? { ...message, content: userContent } : message),
          queuedMessages: s.queuedMessages.map(message => message.id === userMessageId ? { ...message, content: userContent } : message),
        }))
      }
      if (firstSendDraft) patchSession(() => ({ firstSendDraft: undefined }))
      return turnChoices
    }
    if (stageBeforeWorktree) {
      await applyPendingWorktree(projectPath, writeScope, { stagedMessageId: userMessageId })
    }
    // A remote draft is re-seeded from its node's defaults first, so the turn
    // runs with what the node session is created with.
    if (!sessionHasHostedTurn(getScopedPerSession(get(), writeScope.target))) await nodePrefsReady(projectPath)
    // Activation can replay an older host selection. Keep this turn's choices,
    // including the worktree it just prepared, before activating the host.
    const turnChoices = getScopedPerSession(get(), writeScope.target)
    const mcpResourceSuffix = await readMcpResources()
    const hostSid = await ensureHostSession(set, get, projectPath, writeScope)
    if (mcpResourceSuffix) {
      finalContent += mcpResourceSuffix
      userContent = [...userContent, { type: 'text', text: mcpResourceSuffix.trim() }]
      patchSession(s => ({
        messages: s.messages.map(message => message.id === userMessageId ? { ...message, content: userContent } : message),
        queuedMessages: s.queuedMessages.map(message => message.id === userMessageId ? { ...message, content: userContent } : message),
      }))
    }
    void consumeDraftForSession(projectPath, hostSid)
    if (firstSendDraft) patchSession(() => ({ firstSendDraft: undefined }))
    return turnChoices
  }

  const sendPreparedTurn = async (turnChoices: typeof session) => {
    if (activeContexts.length > 0) {
      const consumedAppIds = activeContexts.map((c) => c.appId)
      window.dispatchEvent(new CustomEvent('miniapp-context-consumed', { detail: { appIds: consumedAppIds } }))
    }

    if (resetLock.current) await resetLock.current

    // Follow any draft-to-host or Codex id rotation before authorizing tools.
    const resolvedSessionId = writeScope.target?.sessionId
      ?? getProject(get(), projectPath)._activeSessionId
      ?? undefined

    // Authorize @-mentioned mini-app tools for this session BEFORE dispatching the turn.
    const desktopAppGrants = mentions
      .filter((m) => m.kind === 'desktop-app' && m.value)
      .map((m) => ({ app: m.displayName || m.value, bundleId: m.value }))
    const remoteMentionApps = !hostTakesDesktopChoices(projectPath)
    let hostAppGrants: { miniappIds: string[]; desktopAppsGranted: boolean; chromeBrowserBundleIds?: string[] } | null = null
    if (remoteMentionApps && resolvedSessionId && (miniAppMentions.length || desktopAppGrants.length)) {
      try {
        hostAppGrants = await callSession(projectPath, resolvedSessionId, 'session.authorizeMentionApps', {
          miniappIds: miniAppMentions.map(m => m.value), desktopApps: desktopAppGrants,
        })
      } catch (error) {
        console.warn('[sendMessage] host mention app grants unavailable:', error)
      }
    }
    const chromeBundleIds = new Set<string>()
    if (remoteMentionApps) {
      for (const bundleId of hostAppGrants?.chromeBrowserBundleIds ?? []) chromeBundleIds.add(bundleId)
    } else if (desktopAppGrants.some((app) => isChromiumBrowserBundle(app.bundleId))) {
      try {
        const status = await window.app?.getChromeBridgeStatus?.()
        const connected = new Set(status?.browsers ?? [])
        for (const app of desktopAppGrants) {
          const browser = extensionBrowserForBundle(app.bundleId)
          if (browser && connected.has(browser)) chromeBundleIds.add(app.bundleId)
        }
      } catch (error) {
        console.warn('[sendMessage] chrome bridge status unavailable:', error)
      }
    }
    const computerAppGrants = desktopAppGrants.filter((app) => !chromeBundleIds.has(app.bundleId))
    const miniAppAuthorizations = miniAppMentions.map((m) => m.value)
    if (miniAppAuthorizations.length > 0 && resolvedSessionId) {
      try {
        const granted = new Set(remoteMentionApps ? hostAppGrants?.miniappIds ?? [] : await window.miniapp.authorize(miniAppAuthorizations, projectPath, resolvedSessionId))
        if (granted.size > 0) {
          const { useMiniAppStore } = await import('../../miniapp')
          const apps = remoteMentionApps ? [] : useMiniAppStore.getState().apps
          const lines: string[] = [
            'User mentioned these mini-app(s); their MCP tools are authorized — prefer them when relevant:',
          ]
          for (const m of miniAppMentions.filter((mention) => granted.has(mention.value))) {
            const app = apps.find((a) => a.id === m.value)
            const manifest = app?.manifest
            const name = manifest?.name ?? m.displayName
            const appId = app?.id ?? m.value
            const tools = manifest?.tools ?? []
            // Fixed surface: miniapp_list / miniapp_call. Agents discover tools via miniapp_list.
            if (getScopedPerSession(get(), writeScope.target).sessionProvider === 'codex') {
              const toolNames = tools.map((t) => t.name).join(', ')
              lines.push(
                `- "${name}" (appId="${appId}"): call mcp__superone.miniapp_call ${toolNames ? `with tool in [${toolNames}]` : 'after miniapp_list discovers its tools'} (use miniapp_list first if unsure)`,
              )
            } else {
              lines.push(
                `- "${name}" (appId="${appId}"): use mcp__superone__miniapp_call with this appId; call miniapp_list for tool names/schemas`,
              )
            }
          }
          finalContent += `\n\n<superone-miniapp-reminder>\n${lines.join('\n')}\n</superone-miniapp-reminder>`
        }
      } catch (err) {
        console.error('[sendMessage] miniapp authorize failed:', err)
      }
    }

    const appendModelReminder = (reminder: string) => {
      if (!reminder) return
      finalContent += reminder
      if (effectiveProvider === 'codex' && resolvedCodexCommand?.kind === 'run') {
        resolvedCodexCommand = { kind: 'run', prompt: finalContent }
      }
    }
    if (chromeBundleIds.size > 0) {
      appendModelReminder(formatChromiumBrowserMentionReminder(
        desktopAppMentions
          .filter((mention) => mention.value && chromeBundleIds.has(mention.value))
          .map((mention) => ({ name: mention.displayName || mention.value, bundleId: mention.value })),
        effectiveProvider,
      ))
    }
    // Temporary Computer Use grants from @ desktop-app mentions (session-scoped, no HITL).
    // A connected browser extension keeps Chromium browsers on browser tools instead.
    if (computerAppGrants.length > 0 && resolvedSessionId && (remoteMentionApps || window.app?.grantComputerUseSessionApps)) {
      try {
        const ok = remoteMentionApps ? hostAppGrants?.desktopAppsGranted : await window.app.grantComputerUseSessionApps(
          resolvedSessionId,
          computerAppGrants,
        )
        if (ok) {
          appendModelReminder(desktopAppReminder(
            desktopAppMentions.filter((mention) => mention.value && computerAppGrants.some((app) => app.bundleId === mention.value)),
          ))
        }
      } catch (err) {
        console.error('[sendMessage] computer-use session grant failed:', err)
      }
    }


    if (!resolvedSessionId) return
    if (!isCompactSlash && !isRecapSlash && (!resolvedCodexCommand || resolvedCodexCommand.kind === 'run')) {
      const { mcpAppToolsContentForModel } = await import('../../../lib/mcp-apps/mention-content')
      const appToolsSuffix = await mcpAppToolsContentForModel(projectPath, resolvedSessionId)
      if (appToolsSuffix) {
        finalContent += appToolsSuffix
        if (resolvedCodexCommand?.kind === 'run') {
          resolvedCodexCommand = { kind: 'run', prompt: finalContent }
        }
      }
    }
    // A Codex review or compact names its turn kind; everything else is a run.
    const codexTurn = resolvedCodexCommand?.kind === 'review'
      ? { turnKind: 'review' as const, reviewTarget: resolvedCodexCommand.target }
      : resolvedCodexCommand?.kind === 'compact' ? { turnKind: 'compact' as const } : {}
    await deliverSessionTurn(set, writeScope, {
      projectPath,
      request: {
        ...sessionTurnRequest(get(), projectPath, resolvedSessionId, {
          text: finalContent,
          clientMessageId: userMessageId,
          images: attachments,
          userMessageContent: userContent,
          contexts: messageContexts,
          userSelections: userSelections.length > 0 ? userSelections : undefined,
          replyToEntryId,
          quoteText: replyToEntryId ? quoteText : undefined,
          replyComments: messageReplyComments.length > 0 ? messageReplyComments : undefined,
          queued: isQueuedSend,
          steer: options?.steer,
          firstTurn: session.messages.length === 0,
          ...codexTurn,
        }, turnChoices),
        clientMessageId: userMessageId,
      },
      titleText: rawContent || finalContent,
      retryState,
      failureState,
      ...(isBotHomeTurn ? { onDelivered: () => refreshBotHomeSession(set, get, projectPath, resolvedSessionId) } : {}),
    })
  }

  try {
    await deliverUserSend({
      messageId: userMessageId,
      patchSession,
      retryState,
      failureState,
      deliver: prepareSession,
      onDelivered: sendPreparedTurn,
    })
  } finally {
    // The host replies after trying the steer and keeps a refused one queued.
    if (steersQueued && getScopedPerSession(get(), writeScope.target).queuedMessages.some((m) => m.id === userMessageId)) {
      useQueuedSteeringStore.getState().clear(userMessageId)
    }
  }
}
