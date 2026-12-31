import { BotNoticeRow } from './presenters/BotNoticeRow'
import type { PendingTurnPhase, TurnRetryInfo } from './presenters/turn-footer-model'
import { memo, useMemo } from 'react'
import { isCodexAsyncAnswer, isDismissedCodexAsyncAnswer } from '@superone/shared/codex-async-question'
import { useTranslation } from 'react-i18next'
import type { ChatMessage, CodexAsyncUserInputQuestion, ContentBlock } from '@superone/shared/agent-types'
import { CircleStop, Puzzle } from 'lucide-react'
import { ChatMessagePresenter } from './presenters/ChatMessage'
import { TurnSummaryAboveFooter } from './presenters/ChatMessageIndicators'
import { collaborationLabelKey, isModelOnlyWakeMessage } from './presenters/collaboration-label'
import { goalMessageObjective } from '@superone/shared/session-goal'
import { promptKeywordsIn, type PromptKeyword } from '@superone/shared/prompt-keywords'
import { parseRealtimeDelegation } from '@superone/shared/realtime-timeline'
import { RealtimeDelegationBody } from './presenters/RealtimeDelegationBody'
import { getAssistantCopyText } from './presenters/getAssistantCopyText'
import { isPartialMessage, wholeMessage } from './partial-message'
import { ZERO_TURN_TOKENS, type TurnTokenCounts } from './presenters/turn-footer-model'
import { PortableCollabTaskBubble } from './PortableCollabTaskBubble'
import { UserMessageContentPresenter } from './presenters/UserMessageContent'
import { messageContextsAbove, userMessageHasBubbleContent } from '@superone/shared/user-message-parts'
import { MessageContextChips } from './presenters/MessageContextChips'
import { PortableUserBubblePorts } from './portable-user-bubble-ports'
import { PortableToolRow } from './PortableToolRow'
import { PortableTurnFooter } from './PortableTurnFooter'
import {
  PortableTurn,
  PortableTurnProvider,
  portableToolBlocks,
  portableToolResultText,
} from './PortableTurnAdapters'
import { collectGeneratedMedia } from './presenters/tool-display'
import { PortableGeneratedMediaGallery } from './PortableMediaGalleries'
import type { ReductionProjection } from './protocol'
import { useUserMessageMenu } from './use-user-message-menu'
import { SendFailureResendButton } from './presenters/SendFailureResendButton'
import { requestNative } from './bridge'
import { SystemNoticeRow } from './presenters/SystemNoticeRow'
import { OrphanFooterNoticeRow } from './presenters/FooterNoticeBadge'
import { buildPluginErrorFooterItem } from './presenters/footer-notices'
import { ModelFallbackRow } from './presenters/ModelFallbackRow'
import { useLiveHomeMessage } from './presenters/use-live-reveal'

function copyNativeText(text: string): boolean {
  requestNative('copyText', { text })
  return true
}

type PendingPermission = NonNullable<ReductionProjection['pendingPermission']>

const NO_KEYWORDS: readonly PromptKeyword[] = []

function resultsByTool(content: ContentBlock[]): Map<string, { result: string; isError: boolean }> {
  const results = new Map<string, { result: string; isError: boolean }>()
  for (const block of content) {
    if (block.type === 'tool_result') {
      results.set(block.toolUseId, { result: block.summary, isError: Boolean(block.isError) })
    } else if (block.type === 'bash_result' || block.type === 'todo_result') {
      results.set(block.toolUseId, { result: block.summary, isError: false })
    }
  }
  return results
}

/** A tool call a user message carries, as a tool row with the result the message holds for it. */
function UserToolBlock({ block, index, message }: { block: ContentBlock; index: number; message: ChatMessage }) {
  if (!('toolName' in block && 'toolUseId' in block && 'input' in block)) return null
  const result = resultsByTool(message.content).get(block.toolUseId)
  return (
    <PortableToolRow
      key={`${block.toolUseId}-${index}`}
      toolName={block.toolName}
      toolUseId={block.toolUseId}
      input={block.input}
      toolSummary={block.toolSummary}
      status={block.status}
      result={result?.result}
      isError={result?.isError}
      toolDiff={block.toolDiff}
      toolDiffTokens={block.toolDiffTokens}
      toolLineDelta={block.toolLineDelta}
    />
  )
}

/**
 * The turn-end media galleries, the counterpart to hiding a successful
 * generation's tool row (see `isHiddenToolBlock`).
 */
function useGeneratedMedia(message: ChatMessage, isUser: boolean) {
  return useMemo(() => {
    if (isUser || message.metadata?.botHome) return []
    const blocks = portableToolBlocks(message.content)
    const results = portableToolResultText(message.content)
    return collectGeneratedMedia(blocks, results)
  }, [isUser, message.content, message.metadata?.botHome])
}

export const PortableMessage = memo(function PortableMessage({
  message,
  segmentId = message.id,
  anchors,
  sourceMessage = message,
  followingMessage,
  showFooter = true,
  pendingTurn,
  apiRetry,
  onRetry,
  scheme,
  pendingPermission,
  mentionArtwork = {},
  isLastAssistant = false,
  sessionStreaming = false,
  streamingTokens = ZERO_TURN_TOKENS,
  projectPath = null,
  sourceEnvironmentId = null,
  mcpIcons = {},
  hideCopyActions = false,
  promptKeywords = NO_KEYWORDS,
  asyncQuestions,
  attachedNotices,
  compactError,
}: {
  message: ChatMessage
  segmentId?: string
  /** Transcript segments opening inside this row (see `transcriptView`). */
  anchors?: ReadonlyMap<ContentBlock, string>
  sourceMessage?: ChatMessage
  followingMessage?: ChatMessage
  showFooter?: boolean
  pendingTurn?: PendingTurnPhase
  apiRetry?: TurnRetryInfo | null
  onRetry?: () => void
  scheme: 'light' | 'dark'
  pendingPermission: PendingPermission | null
  mentionArtwork?: Record<string, string>
  isLastAssistant?: boolean
  /** The session itself is still producing output (status streaming or background). */
  sessionStreaming?: boolean
  streamingTokens?: TurnTokenCounts
  sourceEnvironmentId?: string | null
  projectPath?: string | null
  mcpIcons?: Record<string, string>
  /** A spoken turn has a synthetic id and nothing to copy or resolve against. */
  hideCopyActions?: boolean
  /** The prompt keywords the session's harness acts on. */
  promptKeywords?: readonly PromptKeyword[]
  asyncQuestions?: CodexAsyncUserInputQuestion[]
  attachedNotices?: readonly ChatMessage[]
  compactError?: string | null
}) {
  const { t } = useTranslation()
  const isUser = message.role === 'user'
  const contextsAbove = useMemo(() => messageContextsAbove(message), [message])
  const generated = useGeneratedMedia(message, isUser)
  // A turn's own `status` is not enough: an interrupt or a dropped connection
  // leaves an older turn marked `streaming` forever, and without the session
  // gate the phone spins on it for the rest of the session. Same three-way test
  // the desktop bubble uses.
  const isStreaming = !!pendingTurn || (message.status === 'streaming' && sessionStreaming && isLastAssistant)
  const collabLabelKey = isUser ? collaborationLabelKey(message) : null
  const isCollaboration = collabLabelKey != null
  // Parent-handed launch task: right-aligned markdown bubble, same as the desktop.
  // Mailbox traffic keeps the left-aligned label + plain-text bubble.
  const webhookTrigger = isUser ? message.metadata?.webhookTrigger : undefined
  const automationTrigger = isUser ? message.metadata?.automationTrigger : undefined
  const isInitialTask = (isCollaboration && message.metadata?.collaboration?.kind === 'initial_task') || Boolean(webhookTrigger || automationTrigger)
  const initialTaskText = useMemo(
    () => (isInitialTask
      ? message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
      : ''),
    [isInitialTask, message.content],
  )
  // A sent `/goal …` reads as the objective under a Goal label, same as desktop;
  // a `<realtime_delegation>` envelope reads as the instruction under a Voice label.
  const userText = useMemo(
    () => (isUser ? message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n') : ''),
    [isUser, message.content],
  )
  const goalObjective = isUser && !isCodexAsyncAnswer(message) ? goalMessageObjective(userText) : null
  // Scanned over the whole sent text: a goal shows its objective without the `/goal` the harness saw.
  const sentKeywords = useMemo(() => promptKeywordsIn(userText, promptKeywords), [userText, promptKeywords])
  const delegation = isUser && !isCodexAsyncAnswer(message) ? parseRealtimeDelegation(userText) : null
  const fallback = message.metadata?.modelFallback
  const pluginNotice = message.metadata?.pluginNotice
  const systemNotice = message.metadata?.systemNotice
  const botNotice = message.metadata?.botNotice
  const effectiveMessage = useLiveHomeMessage(message)
  const body = botNotice
    ? <BotNoticeRow meta={botNotice} />
    : systemNotice
    ? <SystemNoticeRow meta={systemNotice} text={message.content[0]?.type === 'text' ? message.content[0].text : ''} onCopy={copyNativeText} />
    : fallback
    ? <ModelFallbackRow id={message.id} meta={fallback} onCopy={copyNativeText} />
    : pluginNotice
    ? pluginNotice.level === 'error'
      ? (
        <OrphanFooterNoticeRow
          items={[buildPluginErrorFooterItem(message.id, pluginNotice, message.content[0]?.type === 'text' ? message.content[0].text : '', t)]}
          onCopy={copyNativeText}
          dataAttr={{ 'data-plugin-notice': pluginNotice.plugin }}
        />
      )
      : (
        <div className="my-1 flex items-start gap-2 px-0.5 text-xs text-muted-foreground" role="note">
          <Puzzle className="mt-0.5 size-3 shrink-0" />
          <span className="min-w-0 break-words">
            <span className="font-medium">{pluginNotice.plugin}</span>
            {' '}
            {message.content[0]?.type === 'text' ? message.content[0].text : ''}
          </span>
        </div>
      )
    : delegation
      ? <RealtimeDelegationBody delegation={delegation} />
      : isUser
      ? userMessageHasBubbleContent(message)
        ? <UserMessageContentPresenter message={message} text={goalObjective} promptKeywords={sentKeywords} Block={UserToolBlock} asyncQuestions={asyncQuestions} />
        : null
      : <PortableTurn message={effectiveMessage} isStreaming={isStreaming} isLastAssistant={isLastAssistant} anchors={anchors}
          sourceMessage={sourceMessage} followingMessage={followingMessage} segmentId={segmentId} />

  // Copy text is only needed once the turn settles (the button hides while
  // streaming), so skip concatenating the whole turn on every delta.
  const copyText = useMemo(
    () => (isUser || isStreaming || hideCopyActions ? undefined
      : isPartialMessage(sourceMessage) ? () => wholeMessage(sourceMessage).then((whole) => getAssistantCopyText(whole) ?? '')
        : getAssistantCopyText(sourceMessage)),
    [isUser, isStreaming, hideCopyActions, sourceMessage],
  )
  // A collaboration bubble sits on the left, so its menu hugs that edge too;
  // the launch task is the exception and keeps the right edge like user input.
  const userMenu = useUserMessageMenu(message, {
    enabled: isUser && !hideCopyActions && !fallback,
    align: isCollaboration && !isInitialTask ? 'start' : 'end',
  })

  if (isModelOnlyWakeMessage(message) || isDismissedCodexAsyncAnswer(message)) return null

  return (
    <PortableTurnProvider scheme={scheme} pendingPermission={pendingPermission} projectPath={projectPath} sourceEnvironmentId={sourceEnvironmentId} mcpIcons={mcpIcons}>
      <PortableUserBubblePorts mentionArtwork={mentionArtwork}>
      <article data-turn-id={segmentId} data-message-id={message.id} data-message-role={message.role} data-message-status={message.status}>
        <ChatMessagePresenter
          isUser={isUser}
          isCollaboration={isCollaboration}
          collaborationLabel={collabLabelKey ? t(collabLabelKey) : undefined}
          goalLabel={goalObjective ? t('chat.goal.label') : undefined}
          voiceLabel={delegation ? t('chat.realtimeVoice.delegation.label') : undefined}
          initialTask={isInitialTask
            ? (
              <PortableCollabTaskBubble
                text={initialTaskText}
                fromTitle={message.metadata?.collaboration?.fromSessionTitle}
                fromSessionId={message.metadata?.collaboration?.fromSessionId}
                fromEnvironmentId={message.metadata?.collaboration?.fromEnvironmentId}
                fromBot={message.metadata?.collaboration?.fromBot}
                automationTrigger={automationTrigger}
                webhookTrigger={webhookTrigger}
                scheme={scheme}
                bubbleProps={userMenu.bubbleProps}
                menu={userMenu.menu}
              />
            )
            : undefined}
          body={body}
          userBubbleProps={userMenu.bubbleProps}
          userMenu={userMenu.menu}
          mediaGallery={generated.length > 0
            ? <PortableGeneratedMediaGallery items={generated} projectPath={projectPath} />
            : undefined}
          interrupted={message.status === 'interrupted'}
          interruptedLabel={t('chat.interrupted')}
          turnSummary={showFooter && message.metadata?.turnSummary
            ? <TurnSummaryAboveFooter summary={message.metadata.turnSummary} />
            : undefined}
          assistantFooter={isUser || systemNotice || pluginNotice || fallback || botNotice || !showFooter
            ? undefined
            : (
              <PortableTurnFooter
                message={message}
                sourceMessage={sourceMessage}
                attachedNotices={attachedNotices}
                compactError={compactError}
                isStreaming={isStreaming}
                pendingTurn={pendingTurn}
                apiRetry={apiRetry}
                onRetry={onRetry}
                streamingTokens={streamingTokens}
                copyText={copyText}
              />
            )}
          contexts={contextsAbove.length
            ? (
              <MessageContextChips contexts={contextsAbove} />
            )
            : undefined}
          sendFailure={isUser && message.metadata?.sendFailure
            ? (
              <SendFailureResendButton
                error={message.metadata.sendFailure.error}
                onResend={() => requestNative('resendFailedMessage', { messageId: message.id })}
              />
            )
            : undefined}
          userActions={message.status === 'interrupted'
            ? <CircleStop className="mt-1 size-3 text-muted-foreground" />
            : undefined}
        />
      </article>
      </PortableUserBubblePorts>
    </PortableTurnProvider>
  )
})
