import { memo, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Copy, Forward, ListChecks, Quote } from 'lucide-react'
import { TranscriptStateScope } from '@superone/ui/lib/chat/transcript-state'
import type { ChatMessage } from '@superone/shared/agent-types'
import type { BotSummary } from '@superone/shared/bot'
import type { PromptKeyword } from '@superone/shared/prompt-keywords'
import {
  BotBubbleWithReactions,
  BotChatBotBubble,
  BotChatMessageBubble,
  BotChatUserBubble,
  BotSelectionCheckbox,
} from '@superone/chat-view/presenters/BotChatTranscript'
import type { BotSegmentItem } from '@superone/chat-view/presenters/bot-segments'
import { MessageErrorBadge } from '@superone/chat-view/presenters/MessageErrorBadge'
import { MessageTimestamp } from '@superone/chat-view/presenters/MessageTime'
import { useLiveHomeMessage } from '@superone/chat-view/presenters/use-live-reveal'
import { UserMessageContentPresenter } from '@superone/chat-view/presenters/UserMessageContent'
import { cn } from '@superone/ui/lib/utils'
import { tryCopy } from '@/lib/clipboard'
import { useChatStore, useSessionScope } from '@/stores/chat'
import { useMiniAppStore } from '@/stores/miniapp'
import { CopyableMarkdown } from '../../markdown/CopyableMarkdown'
import { SpeakReplyButton } from '../SpeakReplyButton'
import { ToolBlock } from '../../tool-blocks/ToolBlock'
import { fileLinkComponents } from '../../markdown/chat-markdown-components'
import { useCopyText } from '../chat-message/copy-button'
import { groupContent, type GroupContentResult } from '../chat-message/groupContent'
import { DesktopUserBubblePorts } from '../user-bubble-ports'
import { VirtualTranscriptBlock } from '../VirtualTranscriptBlock'
import {
  botDmExecutionStatus,
  buildDesktopBotDmSegments,
  extractTextBlocks,
  hasBotDmVisibleContent,
} from './bot-dm-segments'
import { BotStickerReactions } from './BotStickerReactions'
import { useBotMessageReactions } from './bot-reactions-store'
import { useBotSelectionStore } from './bot-selection-store'

export { botDmExecutionStatus, buildDesktopBotDmSegments, hasBotDmVisibleContent }

const EMPTY_KEYWORDS: readonly PromptKeyword[] = []
const BOT_VIRTUAL_SEGMENT_THRESHOLD = 8

function EmptyUserBlock() {
  return null
}

const BotDmSegmentRow = memo(function BotDmSegmentRow({
  segment,
  grouped,
  projectPath,
  isStreaming,
  isLastMarkdown,
}: {
  segment: BotSegmentItem
  grouped: GroupContentResult
  projectPath?: string | null
  isStreaming: boolean
  isLastMarkdown: boolean
}) {
  let body: React.ReactNode
  if (segment.kind === 'tool') {
    const block = segment.block
    const result = block.toolUseId ? grouped.toolResultMap.get(block.toolUseId) : undefined
    const toolIsStreaming = isStreaming && result === undefined
    body = (
      <ToolBlock
        toolName={block.toolName}
        toolUseId={block.toolUseId}
        input={block.input}
        toolSummary={block.toolSummary}
        status={toolIsStreaming ? 'streaming' : 'complete'}
        elapsedSeconds={block.elapsedSeconds}
        result={result}
        isTimedOut={Boolean(block.toolUseId && grouped.timedOutToolIds.has(block.toolUseId))}
        isError={Boolean(block.toolUseId && grouped.errorToolIds.has(block.toolUseId))}
        resultOutputPath={block.toolUseId ? grouped.outputPathMap.get(block.toolUseId) : undefined}
        bashEditDiff={block.toolUseId ? grouped.bashEditDiffMap.get(block.toolUseId) : undefined}
        app={block.app ?? (block.toolUseId ? grouped.toolAppMap.get(block.toolUseId) : undefined)}
        exitCode={block.toolUseId ? grouped.exitCodeMap.get(block.toolUseId) : undefined}
        resultTitle={block.toolUseId ? grouped.resultTitleMap.get(block.toolUseId) : undefined}
        resourceLinks={block.toolUseId ? grouped.resourceLinksMap.get(block.toolUseId) : undefined}
      />
    )
  } else {
    const markdown = (
      <CopyableMarkdown
        projectPath={projectPath ?? undefined}
        text={segment.segment.text}
        isStreaming={isStreaming && isLastMarkdown}
        components={fileLinkComponents}
      />
    )
    body = segment.segment.kind === 'prose'
      ? <BotChatBotBubble className="max-w-full">{markdown}</BotChatBotBubble>
      : <div data-bot-standalone-block="" className="min-w-0 max-w-full">{markdown}</div>
  }

  return (
    <div data-bot-segment-id={segment.segmentId} className="min-w-0 max-w-full">
      {body}
    </div>
  )
})

function joinSegmentText(parts: readonly (string | undefined)[]): string {
  return parts.map((part) => part?.trim()).filter(Boolean).join('\n\n')
}

export const BotDmMessageRow = memo(function BotDmMessageRow({
  bot,
  message,
  sessionId,
  projectPath,
  isStreaming,
}: {
  bot: BotSummary
  message: ChatMessage
  sessionId?: string | null
  projectPath?: string | null
  isStreaming: boolean
}) {
  const { t } = useTranslation()
  const apps = useMiniAppStore((s) => s.apps)
  const isUser = message.role === 'user'
  const effectiveSessionId = sessionId ?? bot.id
  const selectionMode = useBotSelectionStore((s) => s.activeScopeId === effectiveSessionId)
  const selectedIds = useBotSelectionStore((s) => (s.activeScopeId === effectiveSessionId ? s.selectedIds : null))
  const startSelection = useBotSelectionStore((s) => s.startSelection)
  const toggleSelection = useBotSelectionStore((s) => s.toggleSelection)
  const openSingleForward = useBotSelectionStore((s) => s.openSingleForward)
  const sessionScope = useSessionScope()
  const addUserSelection = useChatStore((s) => s.addUserSelection)
  const selectedSet = useMemo(() => (selectedIds ? new Set(selectedIds) : null), [selectedIds])
  const isSelected = Boolean(selectionMode && selectedSet?.has(message.id))
  const { copied, copy } = useCopyText()
  const reactions = useBotMessageReactions(
    selectionMode || (!isUser && isStreaming) ? null : effectiveSessionId,
    message.id,
  )
  const hasReactions = reactions.length > 0

  const handleToggleSelect = useCallback(
    (id: string) => toggleSelection(effectiveSessionId, id),
    [effectiveSessionId, toggleSelection],
  )
  const handleStartSelect = useCallback(
    (id: string) => startSelection(effectiveSessionId, id),
    [effectiveSessionId, startSelection],
  )
  const handleSingleForward = useCallback(
    (id: string) => openSingleForward(effectiveSessionId, id),
    [effectiveSessionId, openSingleForward],
  )
  const handleQuote = useCallback(
    (text: string) => addUserSelection(text, sessionScope ?? undefined, { replyToEntryId: message.id }),
    [addUserSelection, message.id, sessionScope],
  )

  const visibleMessage = useLiveHomeMessage(message)
  const grouped = useMemo(
    () => (isUser ? null : groupContent(visibleMessage.content, apps)),
    [isUser, visibleMessage.content, apps],
  )
  const textBlocks = useMemo(
    () => (isUser ? extractTextBlocks(message.content) : []),
    [isUser, message.content],
  )
  const segments = useMemo(
    () => (isUser || !grouped ? [] : buildDesktopBotDmSegments(visibleMessage, apps, projectPath, grouped)),
    [isUser, grouped, visibleMessage, apps, projectPath],
  )

  const copyText = useMemo(() => textBlocks.join('\n\n'), [textBlocks])
  const replyCopyText = useMemo(() => joinSegmentText(segments.map((segment) => segment.copyText)), [segments])
  const replySpeakText = useMemo(() => joinSegmentText(segments.map((segment) => segment.speakText)), [segments])
  const replyQuoteText = useMemo(() => joinSegmentText(segments.map((segment) => segment.quoteText)), [segments])
  const replyForwardText = useMemo(() => joinSegmentText(segments.map((segment) => segment.forwardContent)), [segments])

  if (isUser) {
    return (
      <DesktopUserBubblePorts homeBotId={message.metadata?.botHome ? bot.id : undefined}>
        <div
          style={{ paddingTop: hasReactions ? 14 : 0 }}
          data-bot-reaction-headroom={hasReactions ? 'true' : undefined}
          className={cn(
            'group/bot-msg flex items-center transition-[padding] duration-200 ease-out',
            selectionMode && '-mx-2 -my-1 cursor-pointer rounded-xl px-2 py-1 transition-colors hover:bg-muted/40',
          )}
          onClick={selectionMode ? () => handleToggleSelect(message.id) : undefined}
        >
          <BotSelectionCheckbox
            visible={selectionMode}
            selected={isSelected}
            label={t('bots.forward.select')}
            onToggle={() => handleToggleSelect(message.id)}
          />
          <div className={cn('flex min-w-0 flex-1 flex-col items-end gap-0.5', selectionMode && 'pointer-events-none select-none')}>
            <BotBubbleWithReactions
              reactions={(
                <BotStickerReactions
                  botId={bot.id}
                  sessionId={effectiveSessionId}
                  messageId={message.id}
                  messageExcerpt={copyText}
                  reactions={reactions}
                  canUserReact={false}
                  disabled={selectionMode}
                  placement="top-right"
                />
              )}
            >
              <BotChatUserBubble className="max-w-full">
                <UserMessageContentPresenter
                  message={message}
                  promptKeywords={EMPTY_KEYWORDS}
                  Block={EmptyUserBlock}
                />
              </BotChatUserBubble>
            </BotBubbleWithReactions>
            {!selectionMode && (
              <div className="flex h-3.5 items-center gap-1.5 text-xs leading-none text-muted-foreground opacity-0 transition-opacity group-hover/bot-msg:opacity-100 group-focus-within/bot-msg:opacity-100">
                {message.createdAt && <MessageTimestamp iso={message.createdAt} />}
                {copyText && (
                  <button
                    type="button"
                    aria-label={t('bots.forward.forward')}
                    onClick={() => handleSingleForward(message.id)}
                    className="cursor-pointer transition-colors hover:text-foreground"
                  >
                    <Forward className="size-3" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={t('bots.forward.select')}
                  onClick={() => handleStartSelect(message.id)}
                  className="cursor-pointer transition-colors hover:text-foreground"
                >
                  <ListChecks className="size-3" />
                </button>
                {copyText && (
                  <button
                    type="button"
                    aria-label={t('chat.messageMenu.copy')}
                    onClick={() => void copy(copyText)}
                    className="cursor-pointer transition-colors hover:text-foreground"
                  >
                    {copied ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </DesktopUserBubblePorts>
    )
  }

  const agentError = message.metadata?.errorInfo
  const replyTimestamp = message.metadata?.completedAt ?? message.createdAt
  let lastMarkdownIndex = -1
  for (let i = segments.length - 1; i >= 0; i--) {
    if (segments[i]!.kind === 'markdown') {
      lastMarkdownIndex = i
      break
    }
  }
  const virtualizeSegments = segments.length >= BOT_VIRTUAL_SEGMENT_THRESHOLD

  const showReplyChrome = segments.length > 0 && !isStreaming && !selectionMode

  return (
    <div className="min-w-0">
      <BotChatMessageBubble bot={bot} state={isStreaming ? 'working' : 'idle'} hideAvatar>
        <div
          style={{ paddingTop: hasReactions ? 14 : 0 }}
          data-bot-reaction-headroom={hasReactions ? 'true' : undefined}
          className={cn(
            'group/bot-msg flex items-center transition-[padding] duration-200 ease-out',
            selectionMode && !isStreaming && '-mx-2 -my-1 cursor-pointer rounded-xl px-2 py-1 transition-colors hover:bg-muted/40',
          )}
          onClick={selectionMode && !isStreaming ? () => handleToggleSelect(message.id) : undefined}
        >
          <BotSelectionCheckbox
            visible={selectionMode && !isStreaming}
            selected={isSelected}
            label={t('bots.forward.select')}
            onToggle={() => handleToggleSelect(message.id)}
          />
          <div className={cn('flex min-w-0 flex-1 flex-col items-start gap-0.5', selectionMode && !isStreaming && 'pointer-events-none select-none')}>
            <div
              data-bot-reply-anchor=""
              className={cn(
              'relative min-w-0',
              segments.some((segment) => segment.kind === 'tool' || (segment.kind === 'markdown' && segment.segment.kind !== 'prose'))
                ? 'w-full max-w-full'
                : 'w-fit max-w-[90%]',
            )}>
            <div className="space-y-1 [&>*:first-child]:!mt-0">
              {grouped && segments.map((segment, index) => {
                const row = (
                  <BotDmSegmentRow
                    segment={segment}
                    grouped={grouped}
                    projectPath={projectPath}
                    isStreaming={isStreaming}
                    isLastMarkdown={index === lastMarkdownIndex}
                  />
                )
                const scoped = (
                  <TranscriptStateScope key={segment.key} id={segment.key}>
                    {row}
                  </TranscriptStateScope>
                )
                if (!virtualizeSegments || (isStreaming && index === segments.length - 1)) {
                  return scoped
                }
                return (
                  <VirtualTranscriptBlock
                    key={segment.key}
                    cacheKey={`bot-seg-${segment.key}`}
                    estimate={segment.kind === 'tool' ? 120 : 88}
                    id={segment.segmentId}
                  >
                    {scoped}
                  </VirtualTranscriptBlock>
                )
              })}
              {agentError && <MessageErrorBadge info={agentError} onCopy={tryCopy} />}
            </div>
            {showReplyChrome && (
              <BotStickerReactions
                botId={bot.id}
                sessionId={effectiveSessionId}
                messageId={message.id}
                messageExcerpt={replyCopyText}
                reactions={reactions}
              />
            )}
            </div>
            {showReplyChrome && (
              <div
                data-bot-message-actions=""
                className="!mt-0.5 flex h-3.5 flex-nowrap items-center gap-1.5 text-xs leading-none text-muted-foreground opacity-0 transition-opacity group-hover/bot-msg:opacity-100 group-focus-within/bot-msg:opacity-100"
              >
                {replyCopyText && (
                  <button
                    type="button"
                    aria-label={t('chat.messageMenu.copy')}
                    onClick={() => void copy(replyCopyText)}
                    className="cursor-pointer transition-colors hover:text-foreground"
                  >
                    {copied ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
                  </button>
                )}
                {replySpeakText && <SpeakReplyButton messageId={message.id} text={replySpeakText} />}
                {replyQuoteText && (
                  <button
                    type="button"
                    aria-label={t('chat.selectionMenu.addToChat')}
                    title={t('chat.selectionMenu.addToChat')}
                    onClick={() => handleQuote(replyQuoteText)}
                    className="cursor-pointer transition-colors hover:text-foreground"
                  >
                    <Quote className="size-3" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={t('bots.forward.select')}
                  onClick={() => handleStartSelect(message.id)}
                  className="cursor-pointer transition-colors hover:text-foreground"
                >
                  <ListChecks className="size-3" />
                </button>
                {replyForwardText && (
                  <button
                    type="button"
                    aria-label={t('bots.forward.forward')}
                    onClick={() => handleSingleForward(message.id)}
                    className="cursor-pointer transition-colors hover:text-foreground"
                  >
                    <Forward className="size-3" />
                  </button>
                )}
                {replyTimestamp && <MessageTimestamp iso={replyTimestamp} className="inline-flex h-3.5 items-center" />}
              </div>
            )}
          </div>
        </div>
      </BotChatMessageBubble>
    </div>
  )
})
