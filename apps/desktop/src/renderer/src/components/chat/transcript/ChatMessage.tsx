import type { ChatMessage as ChatMessageType, AgentStatus, ContentBlock, ModelOption } from '@superone/shared/agent-types'
import { ModMessageScope } from '@superone/chat-view/mod-ui'
import { useMemo, memo, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { listProjectAutomations } from '@/lib/automation-client'
import { openEditAutomation } from '@/lib/automation-composer-actions'
import { openWebhooksTab } from '@/lib/activity/activity-panel-api'
import { Pencil } from 'lucide-react'
import { ToolBlock } from '../tool-blocks/ToolBlock'
import { ToolGroup } from '../tool-blocks/ToolGroup'
import { AppToolGroup } from '../tool-blocks/AppToolGroup'
import { parseToolInput, isHiddenToolBlock, collectGeneratedMedia } from '@superone/chat-view/presenters/tool-display'
import {
  isClaudePinnedSegment,
} from './compact-chat-mode'
import { summarizeClaudeProcess } from '@superone/chat-view/presenters/turn-process-stats'
import { TurnDetailSection } from '@superone/chat-view/TurnDetailSection'
import { useMiniAppStore } from '@/stores/miniapp'
import { SubagentBlock } from '../subagent/SubagentBlock'
import { WorkflowBlock } from '../workflow/WorkflowBlock'
import { DesktopTranscriptFold } from './DesktopTranscriptFold'
import { buildCompactTurn, turnDisplayContent } from '@superone/chat-view/presenters/turn-content'
import { useTurnPlanApproval } from '../plan/use-turn-plan-approval'
import { GeneratedMediaGalleryBlock } from './GeneratedMediaGalleryBlock'
import { FileIcon } from '@superone/ui/components/icons/file-icon'
import { getActiveSessionView, useActiveSession, useChatStore, useSessionScope } from '@/stores/chat'
import { codexAsyncAnswerCopyText, codexAsyncAnswerQuestions, codexAsyncReplyText, isCodexAsyncAnswer, isDismissedCodexAsyncAnswer } from '@superone/shared/codex-async-question'
import { useAppStore } from '@/stores/app'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { getAssistantCopyText } from '@superone/chat-view/presenters/getAssistantCopyText'
import { resolveMarkdownFileLinks } from '../chat-shared'
import { RewindButton } from './RewindButton'
import { SendFailureResendButton } from '@superone/chat-view/presenters/SendFailureResendButton'
import { CopyableMarkdown, InsightBlock } from '../markdown/CopyableMarkdown'
import { CollabTaskBubble } from './CollabTaskBubble'
import { CopyButton, useCopyFeedback } from './chat-message/copy-button'
import { userCopyHtml } from './chat-message/user-copy-html'
import { messageContextsAbove, userMessageHasBubbleContent, userMessageParts } from '@superone/shared/user-message-parts'
import { tryCopy, tryCopyRich } from '@/lib/clipboard'
import { fileLinkComponents } from '../markdown/chat-markdown-components'
import { DesktopReasoning } from './ReasoningBlock'
import { promptKeywordsIn } from '@superone/shared/prompt-keywords'
import { UserMessageContentPresenter } from '@superone/chat-view/presenters/UserMessageContent'
import { MessageContextChips } from '@superone/chat-view/presenters/MessageContextChips'
import { MessageTimestamp } from '@superone/chat-view/presenters/MessageTime'
import { DesktopUserBubblePorts } from './user-bubble-ports'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { useActiveHarness } from '@/hooks/useHarnessTheme'
import { replaceMiniAppTagsWithMention } from '@superone/shared/miniapp-prompt-tags'
import { TurnSummaryAboveFooter } from '@superone/chat-view/presenters/ChatMessageIndicators'
import type { PendingTurnPhase, TurnRetryInfo } from '@superone/chat-view/presenters/turn-footer-model'
import { DurationFooter } from './ChatMessageFooter'
import { VirtualTurnSegment } from './VirtualTranscriptBlock'
import { collaborationLabelKey, isModelOnlyWakeMessage } from '@superone/chat-view/presenters/collaboration-label'
import { goalMessageObjective } from '@superone/shared/session-goal'
import { parseRealtimeDelegation } from '@superone/shared/realtime-timeline'
import { RealtimeDelegationBody } from '@superone/chat-view/presenters/RealtimeDelegationBody'
import { useCodexRealtimeViewStore } from '@/stores/codex-realtime-view'
import { ChatMessagePresenter } from '@superone/chat-view/presenters/ChatMessage'
import {
  TurnBlockPresenter,
  TurnBodyPresenter,
  type TurnDocumentPresenterProps,
  type TurnBodyPresenterParts,
  type TurnBodyPresenterRuntime,
  type TurnTextPresenterProps,
} from '@superone/chat-view/presenters/TurnBody'
import { PlanBlock } from '../plan/PlanBlock'
import {
  groupContent,
  useGroupedContent,
} from './chat-message/groupContent'

export { groupContent }
export * from '@superone/chat-view/presenters/ChatMessageIndicators'

interface ChatMessageProps {
  message: ChatMessageType
  sourceMessage?: ChatMessageType
  followingMessage?: ChatMessageType
  segmentId?: string
  showFooter?: boolean
  pendingTurn?: PendingTurnPhase
  apiRetry?: TurnRetryInfo | null
  onRetry?: () => void
  sessionStatus: AgentStatus
  isLastAssistant: boolean
  hideUserActions?: boolean
  hideCopyActions?: boolean
  /** Transcript segments opening inside this row (see `transcriptView`). */
  anchors?: ReadonlyMap<ContentBlock, string>
  attachedNotices?: readonly ChatMessageType[]
  modelCatalog?: readonly ModelOption[]
  compactError?: string | null
  onDismissCompactError?: () => void
}

// Keep file-link resolution and parsed media rendering scoped to this text block.
function TextBlock({ text, isStreaming, projectPath, afterThinking, anchorId }: TurnTextPresenterProps) {
  const resolved = projectPath ? resolveMarkdownFileLinks(text, projectPath) : text
  // An opened segment is a navigation target, addressed like the transcript rows.
  return (
    <div data-message-id={anchorId} className={afterThinking ? 'mt-1 after-thinking' : undefined}>
      <CopyableMarkdown projectPath={projectPath} text={resolved} isStreaming={isStreaming} components={fileLinkComponents} />
    </div>
  )
}

function DesktopDocumentIcon({ name }: TurnDocumentPresenterProps) {
  return <FileIcon name={name} size={14} />
}

const TURN_PARTS: TurnBodyPresenterParts = {
  Text: TextBlock,
  Insight: InsightBlock,
  Document: DesktopDocumentIcon,
  Tool: ToolBlock,
  Reasoning: DesktopReasoning,
  Subagent: SubagentBlock,
  Workflow: WorkflowBlock,
  Plan: PlanBlock,
  ToolGroup,
  AppToolGroup,
  TurnDetail: TurnDetailSection,
  Fold: DesktopTranscriptFold,
}

const LONG_CONTENT_BLOCK_TURN_PARTS: TurnBodyPresenterParts = {
  ...TURN_PARTS, Segment: VirtualTurnSegment,
}

const TURN_RUNTIME: TurnBodyPresenterRuntime = {
  isBackgroundTool(block) {
    if (block.toolName === 'Monitor') return true
    if (block.toolName !== 'Bash') return false
    if (block.runInBackground === true) return true
    const params = parseToolInput(block.input, block.toolName)
    return params.run_in_background === true || params.background === true
  },
  isPinnedSegment: isClaudePinnedSegment,
  isHiddenTool: isHiddenToolBlock,
  summarizeProcess: summarizeClaudeProcess,
}

/** A tool call a user message carries, drawn like one in an assistant turn. */
function UserContentBlock({ block, index }: { block: ContentBlock; index: number }) {
  return <TurnBlockPresenter block={block} index={index} isStreaming={false} parts={TURN_PARTS} runtime={TURN_RUNTIME} />
}

export const ChatMessage = memo(function ChatMessage({
  message,
  sourceMessage = message,
  followingMessage,
  segmentId = message.id,
  showFooter = true,
  pendingTurn,
  apiRetry,
  onRetry,
  sessionStatus,
  isLastAssistant,
  hideUserActions,
  hideCopyActions,
  anchors,
  attachedNotices,
  modelCatalog,
  compactError,
  onDismissCompactError,
}: ChatMessageProps) {
  const { t } = useTranslation()
  const scope = useSessionScope()
  const activeProject = useChatStore((s) => s.activeProject)
  const projectPath = scope?.projectPath ?? activeProject
  const detailChatMode = useAppStore((s) => s.detailChatMode)
  const isUser = message.role === 'user'
  const asyncQuestions = useActiveSession(session => codexAsyncAnswerQuestions(message, session.messages))
  const isStreaming = !!pendingTurn || (message.status === 'streaming' && sessionStatus === 'streaming' && isLastAssistant)
  const collabLabelKey = isUser ? collaborationLabelKey(message) : null
  const isCollab = collabLabelKey != null
  const webhookTrigger = isUser ? message.metadata?.webhookTrigger : undefined
  const automationTrigger = isUser ? message.metadata?.automationTrigger : undefined
  const automationMeta = webhookTrigger ?? automationTrigger
  const isInitialTask = (isCollab && message.metadata?.collaboration?.kind === 'initial_task') || Boolean(automationMeta)
  const openAutomation = useCallback(() => {
    if (!automationMeta || !projectPath) return
    void listProjectAutomations(projectPath).then((items) => {
      const target = items.find((item) => item.id === automationMeta.automationId)
      if (!target) {
        toast.error(t('resources.automation.webhookNotFound'))
        return
      }
      openEditAutomation({ automation: target, mode: 'view' })
    }).catch(() => {
      toast.error(t('resources.automation.webhookNotFound'))
    })
  }, [automationMeta, projectPath, t])
  const openWebhook = useCallback(() => {
    if (!webhookTrigger?.webhookId) return
    openWebhooksTab(webhookTrigger.webhookId)
  }, [webhookTrigger])
  const openSource = webhookTrigger
    ? (webhookTrigger.webhookId ? openWebhook : undefined)
    : (automationTrigger ? openAutomation : undefined)
  const assistantCopyText = useMemo(
    () => (isStreaming || hideCopyActions ? undefined : getAssistantCopyText(sourceMessage)),
    [isStreaming, hideCopyActions, sourceMessage],
  )

  const apps = useMiniAppStore((s) => s.apps)
  const { content: messageContent, status: messageStatus } = message
  const turnContent = useMemo(
    () => isUser ? null : turnDisplayContent({ content: messageContent, status: messageStatus }),
    [isUser, messageContent, messageStatus],
  )
  const grouped = useGroupedContent(turnContent, apps)
  const compactTurn = useMemo(() => isUser ? undefined : buildCompactTurn(
    { source: sourceMessage, following: followingMessage, id: segmentId },
    content => groupContent(content, apps),
  ), [isUser, sourceMessage, followingMessage, segmentId, apps])
  const generatedMedia = useMemo(
    () => (!message.metadata?.botHome && grouped && turnContent ? collectGeneratedMedia(turnContent, grouped.toolResultMap) : []),
    [grouped, message.metadata?.botHome, turnContent],
  )
  const planApproval = useTurnPlanApproval(message, isStreaming, isLastAssistant)

  const userText = useMemo(
    () => (isUser
      ? replaceMiniAppTagsWithMention(message.content.filter((b) => b.type === 'text').map((b) => b.type === 'text' ? b.text : '').join('\n'))
      : ''),
    [isUser, message.content],
  )
  // A sent `/goal …` reads as the objective under a Goal label, not as a slash line.
  const goalObjective = isUser && !isCodexAsyncAnswer(message) ? goalMessageObjective(userText) : null
  // The keywords this session's harness acted on; a goal shows its objective
  // without the `/goal` the harness saw, so scan the whole sent text.
  const harness = useActiveHarness()
  const promptKeywords = useMemo(
    () => (isUser ? promptKeywordsIn(userText, HARNESS_CAPABILITIES[harness].promptKeywords) : []),
    [isUser, harness, userText],
  )
  // A `<realtime_delegation>` envelope is what the voice agent asked Codex to do:
  // an ordinary user bubble under a Voice label, linking back to the spoken turn.
  const delegation = isUser && !isCodexAsyncAnswer(message) ? parseRealtimeDelegation(userText) : null
  // Resolve the voice navigation target on click, within this pane's session.
  const jumpToVoiceTurn = () => {
    const sessionId = scope?.sessionId ?? getActiveSessionView(scope)._activeSessionId
    if (!sessionId) return
    const turnId = message.metadata?.codexTimeline?.turnId
    useCodexRealtimeViewStore.getState().jumpTo(sessionId, {
      view: 'realtime',
      ...(turnId ? { turnId } : { messageId: message.id }),
    })
  }
  // Text, images, mentions and paste chips in message order: the copy's HTML
  // flavour keeps each chip where it sat, so pasting restores the message.
  const userCopyParts = useMemo(() => (isUser ? userMessageParts(message) : []), [isUser, message])
  const contextsAbove = useMemo(() => messageContextsAbove(message), [message])
  const hasUserImages = userCopyParts.some((part) => 'attachment' in part && part.attachment.mimeType.startsWith('image/'))
  const hasUserChips = hasUserImages || userCopyParts.some((part) => 'mention' in part || 'paste' in part)
  const { copied: userCopied, run: runUserCopy } = useCopyFeedback()
  const asyncCopyText = asyncQuestions ? codexAsyncAnswerCopyText(asyncQuestions, codexAsyncReplyText(message) ?? '') : null
  const copyUserMessage = () => runUserCopy(() => (asyncCopyText ? tryCopy(asyncCopyText) : hasUserChips
    ? tryCopyRich(userText, userCopyHtml(userCopyParts))
    : tryCopy(userText)))
  const assistantFooter = !isUser && showFooter ? (
    <DurationFooter
      message={message}
      sourceMessage={sourceMessage}
      attachedNotices={attachedNotices}
      models={modelCatalog}
      compactError={compactError}
      onDismissCompactError={onDismissCompactError}
      copyText={assistantCopyText}
      parentIsStreaming={isStreaming}
      pendingTurn={pendingTurn}
      apiRetry={apiRetry}
      onRetry={onRetry}
      className={message.metadata?.turnSummary ? 'mt-1' : undefined}
    />
  ) : null
  const body = delegation ? (
    <RealtimeDelegationBody delegation={delegation} />
  ) : isUser ? (
    userMessageHasBubbleContent(message)
      ? <UserMessageContentPresenter message={message} text={goalObjective} promptKeywords={promptKeywords} Block={UserContentBlock} asyncQuestions={asyncQuestions} />
      : null
  ) : (
    <ModMessageScope messageId={message.id}>
      <TurnBodyPresenter
        grouped={grouped!}
        isStreaming={isStreaming}
        detailChatMode={detailChatMode}
        projectPath={projectPath}
        parts={(grouped!.segments.length >= 80 || sourceMessage.content.length >= 80) ? LONG_CONTENT_BLOCK_TURN_PARTS : TURN_PARTS}
        runtime={TURN_RUNTIME}
        planApproval={planApproval}
        anchors={anchors}
        compactTurn={compactTurn}
      />
    </ModMessageScope>
  )
  const sendFailure = isUser ? message.metadata?.sendFailure : undefined
  const userActions = isUser && !hideCopyActions && (
    (!isCollab && !hideUserActions) || (isCollab && userText.length > 0)
  ) ? (
    <div data-user-actions className="relative z-30 flex items-center gap-1 pt-1 opacity-0 group-hover/copy:opacity-100 group-focus-within/copy:opacity-100">
      <MessageTimestamp iso={message.createdAt} className="mr-1 text-xs" />
      {!isCollab && !isCodexAsyncAnswer(message) && message.checkpointId && (
        <RewindButton
          checkpointId={message.checkpointId}
          rewound={message.rewound}
          className="opacity-100"
        />
      )}
      {(userText.length > 0 || hasUserImages) && (
        <CopyButton
          copied={userCopied}
          onClick={() => void copyUserMessage()}
          className="opacity-100"
        />
      )}
      {sendFailure && (
        <button
          type="button"
          title={t('chat.sendFailure.edit')}
          aria-label={t('chat.sendFailure.edit')}
          onClick={() => useChatStore.getState().editFailedMessage(message.id, scope ?? undefined)}
          className="cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
        >
          <Pencil className="size-3" />
        </button>
      )}
    </div>
  ) : undefined

  if (isModelOnlyWakeMessage(message) || isDismissedCodexAsyncAnswer(message)) return null

  return (
    <DesktopUserBubblePorts>
      <ChatMessagePresenter
        isUser={isUser}
        isCollaboration={isCollab}
        collaborationLabel={collabLabelKey ? t(collabLabelKey) : undefined}
        goalLabel={goalObjective ? t('chat.goal.label') : undefined}
        voiceLabel={delegation ? t('chat.realtimeVoice.delegation.label') : undefined}
        onVoiceLabelClick={delegation ? jumpToVoiceTurn : undefined}
        initialTask={isInitialTask
          ? (
            <CollabTaskBubble
              text={userText}
              from={message.metadata?.collaboration}
              automationTrigger={automationTrigger}
              webhookTrigger={webhookTrigger}
              onOpenAutomation={openSource}
              actions={userActions}
            />
          )
          : undefined}
        body={body}
        mediaGallery={generatedMedia.length > 0
          ? <GeneratedMediaGalleryBlock items={generatedMedia} projectPath={projectPath} />
          : undefined}
        interrupted={message.status === 'interrupted'}
        interruptedLabel={t('chat.interrupted')}
        turnSummary={showFooter && message.metadata?.turnSummary
          ? <TurnSummaryAboveFooter summary={message.metadata.turnSummary} />
          : undefined}
        assistantFooter={assistantFooter}
        contexts={contextsAbove.length > 0
          ? <MessageContextChips contexts={contextsAbove} />
          : undefined}
        sendFailure={sendFailure
          ? (
            <SendFailureResendButton
              error={sendFailure.error}
              showTransportError={!!projectPath && !!parseRemoteProjectKey(projectPath)}
              onResend={() => { void useChatStore.getState().resendFailedMessage(message.id, scope ?? undefined) }}
            />
          )
          : undefined}
        userActions={userActions}
      />
    </DesktopUserBubblePorts>
  )
})
