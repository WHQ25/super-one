import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { motion } from 'motion/react'
import { Check, Copy, Forward, ListChecks, Quote } from 'lucide-react'
import type { AgentStatus, ChatMessage, ContentBlock } from '@superone/shared/agent-types'
import type { BotSummary } from '@superone/shared/bot'
import type { MiniAppEntry } from '@superone/shared/miniapp-types'
import type { PromptKeyword } from '@superone/shared/prompt-keywords'
import {
  BotBubbleWithReactions,
  BotChatBotBubble,
  BotChatMessageBubble,
  BotChatUserBubble,
  BotSelectionCheckbox,
} from '@superone/chat-view/presenters/BotChatTranscript'
import {
  buildBotDmSegments,
  type BotSegmentItem,
  type MiniAppToolResolution,
} from '@superone/chat-view/presenters/bot-segments'
import { MessageErrorBadge } from '@superone/chat-view/presenters/MessageErrorBadge'
import { MessageTimestamp } from '@superone/chat-view/presenters/MessageTime'
import { UserMessageContentPresenter } from '@superone/chat-view/presenters/UserMessageContent'
import { cn } from '@superone/ui/lib/utils'
import { tryCopy } from '@/lib/clipboard'
import { resolveMiniAppToolIdentity } from '@/lib/miniapp-tool-identity'
import { useChatStore, useSessionScope } from '@/stores/chat'
import { useMiniAppStore } from '@/stores/miniapp'
import { CopyableMarkdown } from '../../markdown/CopyableMarkdown'
import { SpeakReplyButton } from '../SpeakReplyButton'
import { ToolBlock } from '../../tool-blocks/ToolBlock'
import { fileLinkComponents } from '../../markdown/chat-markdown-components'
import { useCopyText } from '../chat-message/copy-button'
import { resolveMarkdownFileLinks } from '../../chat-shared'
import { groupContent, type GroupContentResult } from '../chat-message/groupContent'
import { DesktopUserBubblePorts } from '../user-bubble-ports'
import { BotStickerReactions } from './BotStickerReactions'
import { useBotMessageReactions } from './bot-reactions-store'
import { useBotSelectionStore } from './bot-selection-store'

const EMPTY_KEYWORDS: readonly PromptKeyword[] = []

function EmptyUserBlock() {
  return null
}

function extractTextBlocks(content: readonly ContentBlock[]): string[] {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text' && block.text.trim()) {
      parts.push(block.text)
    }
  }
  return parts
}

function createMiniAppToolResolver(apps: MiniAppEntry[]) {
  if (apps.length === 0) return undefined
  return (mcpToolName: string, params: Record<string, unknown>): MiniAppToolResolution | null => {
    const resolved = resolveMiniAppToolIdentity(mcpToolName, params, apps)
    if (!resolved) return null
    return { appName: resolved.app.manifest.name, toolName: resolved.toolName }
  }
}

export function buildDesktopBotDmSegments(
  message: ChatMessage,
  apps: MiniAppEntry[] = [],
  projectPath?: string | null,
  grouped?: GroupContentResult,
): BotSegmentItem[] {
  if (message.role === 'user') return []
  const resolvedGrouped = grouped ?? groupContent(message.content, apps)
  return buildBotDmSegments({
    messageId: message.id,
    content: message.content,
    grouped: resolvedGrouped,
    resolveMarkdown: projectPath ? (text) => resolveMarkdownFileLinks(text, projectPath) : undefined,
    resolveMiniAppTool: createMiniAppToolResolver(apps),
  })
}

export function hasBotDmVisibleContent(
  message: ChatMessage,
  apps: MiniAppEntry[] = [],
): boolean {
  if (message.role === 'user') return true
  if (message.metadata?.errorInfo) return true
  return buildDesktopBotDmSegments(message, apps).length > 0
}

export function botDmExecutionStatus(
  messages: readonly ChatMessage[],
  sessionStatus: AgentStatus,
  awaitingAssistantReply: boolean,
  t: TFunction,
  hasPendingDecision = false,
): string | null {
  if (hasPendingDecision) return null
  if (sessionStatus !== 'streaming' && !awaitingAssistantReply) return null
  const last = messages[messages.length - 1]
  if (!last || last.role !== 'assistant') return t('bots.chat.thinking')
  const content = last.content
  for (let i = content.length - 1; i >= 0; i--) {
    const block = content[i]!
    if (block.type === 'text' && block.text.trim()) return null
    if (block.type === 'thinking' || block.type === 'tool_use') return t('bots.chat.thinking')
  }
  return t('bots.chat.thinking')
}

function BotDmSegmentRow({
  botId,
  sessionId,
  segment,
  grouped,
  projectPath,
  isStreaming,
  isLastMarkdown,
  selectionMode,
  isSelected,
  replyTimestamp,
  onToggleSelect,
  onStartSelect,
  onSingleForward,
  onQuote,
}: {
  botId: string
  sessionId: string
  segment: BotSegmentItem
  grouped: GroupContentResult
  projectPath?: string | null
  isStreaming: boolean
  isLastMarkdown: boolean
  selectionMode: boolean
  isSelected: boolean
  replyTimestamp?: string
  onToggleSelect: (id: string) => void
  onStartSelect: (id: string) => void
  onSingleForward: (id: string) => void
  onQuote: (text: string) => void
}) {
  const { t } = useTranslation()
  const { copied, copy } = useCopyText()
  const reactions = useBotMessageReactions(
    isStreaming || selectionMode ? null : sessionId,
    segment.segmentId,
    segment.legacyMessageId,
  )
  const hasReactions = reactions.length > 0

  const stickerReactions = (
    <BotStickerReactions
      botId={botId}
      sessionId={sessionId}
      messageId={segment.segmentId}
      legacyMessageId={segment.legacyMessageId}
      messageExcerpt={segment.excerpt}
      disabled={isStreaming || selectionMode}
    />
  )

  let body: React.ReactNode
  let fullWidthBubble = false
  if (segment.kind === 'tool') {
    const block = segment.block
    const result = block.toolUseId ? grouped.toolResultMap.get(block.toolUseId) : undefined
    const toolIsStreaming = isStreaming && result === undefined
    fullWidthBubble = true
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
    if (segment.segment.kind === 'prose') {
      body = <BotChatBotBubble className="max-w-full">{markdown}</BotChatBotBubble>
    } else {
      fullWidthBubble = true
      body = <div data-bot-standalone-block="" className="min-w-0 max-w-full">{markdown}</div>
    }
  }

  return (
    <motion.div
      initial={false}
      animate={{ paddingTop: hasReactions ? 14 : 0 }}
      transition={{ type: 'spring', stiffness: 420, damping: 28 }}
      data-bot-reaction-headroom={hasReactions ? 'true' : undefined}
      data-bot-segment-id={segment.segmentId}
      className={cn(
        'group/bot-segment flex items-center',
        selectionMode && !isStreaming && '-mx-2 -my-1 cursor-pointer rounded-xl px-2 py-1 transition-colors hover:bg-muted/40',
      )}
      onClick={selectionMode && !isStreaming ? () => onToggleSelect(segment.segmentId) : undefined}
    >
      <BotSelectionCheckbox
        visible={selectionMode && !isStreaming}
        selected={isSelected}
        label={t('bots.forward.select')}
        onToggle={() => onToggleSelect(segment.segmentId)}
      />
      <div className={cn('flex min-w-0 flex-1 flex-col items-start gap-0.5', selectionMode && !isStreaming && 'pointer-events-none select-none')}>
        <BotBubbleWithReactions
          reactions={stickerReactions}
          className={fullWidthBubble ? 'w-full max-w-full' : undefined}
        >
          {body}
        </BotBubbleWithReactions>
        {!isStreaming && !selectionMode && (
          <div
            data-bot-message-actions=""
            className="!mt-0.5 flex h-3.5 flex-nowrap items-center gap-1.5 text-xs leading-none text-muted-foreground opacity-0 transition-opacity group-hover/bot-segment:opacity-100 group-focus-within/bot-segment:opacity-100"
          >
            {segment.copyText && (
              <button
                type="button"
                aria-label={t('chat.messageMenu.copy')}
                onClick={() => void copy(segment.copyText)}
                className="cursor-pointer transition-colors hover:text-foreground"
              >
                {copied ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
              </button>
            )}
            {segment.speakText && <SpeakReplyButton messageId={segment.segmentId} text={segment.speakText} />}
            {segment.quoteText && (
              <button
                type="button"
                aria-label={t('chat.selectionMenu.addToChat')}
                title={t('chat.selectionMenu.addToChat')}
                onClick={() => onQuote(segment.quoteText)}
                className="cursor-pointer transition-colors hover:text-foreground"
              >
                <Quote className="size-3" />
              </button>
            )}
            <button
              type="button"
              aria-label={t('bots.forward.select')}
              onClick={() => onStartSelect(segment.segmentId)}
              className="cursor-pointer transition-colors hover:text-foreground"
            >
              <ListChecks className="size-3" />
            </button>
            {segment.forwardContent && (
              <button
                type="button"
                aria-label={t('bots.forward.forward')}
                onClick={() => onSingleForward(segment.segmentId)}
                className="cursor-pointer transition-colors hover:text-foreground"
              >
                <Forward className="size-3" />
              </button>
            )}
            {replyTimestamp && <MessageTimestamp iso={replyTimestamp} className="inline-flex h-3.5 items-center" />}
          </div>
        )}
      </div>
    </motion.div>
  )
}

export function BotDmMessageRow({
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
  const selectionScope = useBotSelectionStore((s) => s.activeScopeId)
  const selectedIds = useBotSelectionStore((s) => s.selectedIds)
  const startSelection = useBotSelectionStore((s) => s.startSelection)
  const toggleSelection = useBotSelectionStore((s) => s.toggleSelection)
  const openSingleForward = useBotSelectionStore((s) => s.openSingleForward)
  const sessionScope = useSessionScope()
  const addUserSelection = useChatStore((s) => s.addUserSelection)
  const selectionMode = selectionScope === effectiveSessionId
  const isSelected = selectionMode && selectedIds.includes(message.id)
  const { copied, copy } = useCopyText()
  const reactions = useBotMessageReactions(
    isUser && !selectionMode ? effectiveSessionId : null,
    message.id,
  )
  const hasReactions = reactions.length > 0

  const grouped = useMemo(
    () => (isUser ? null : groupContent(message.content, apps)),
    [isUser, message.content, apps],
  )
  const textBlocks = useMemo(
    () => (isUser ? extractTextBlocks(message.content) : []),
    [isUser, message.content],
  )
  const segments = useMemo(
    () => (isUser || !grouped ? [] : buildDesktopBotDmSegments(message, apps, projectPath, grouped)),
    [isUser, grouped, message, apps, projectPath],
  )

  const copyText = useMemo(() => textBlocks.join('\n\n'), [textBlocks])

  if (isUser) {
    return (
      <DesktopUserBubblePorts>
        <motion.div
          initial={false}
          animate={{ paddingTop: hasReactions ? 14 : 0 }}
          transition={{ type: 'spring', stiffness: 420, damping: 28 }}
          data-bot-reaction-headroom={hasReactions ? 'true' : undefined}
          className={cn(
            'group/bot-msg flex items-center',
            selectionMode && '-mx-2 -my-1 cursor-pointer rounded-xl px-2 py-1 transition-colors hover:bg-muted/40',
          )}
          onClick={selectionMode ? () => toggleSelection(effectiveSessionId, message.id) : undefined}
        >
          <BotSelectionCheckbox
            visible={selectionMode}
            selected={isSelected}
            label={t('bots.forward.select')}
            onToggle={() => toggleSelection(effectiveSessionId, message.id)}
          />
          <div className={cn('flex min-w-0 flex-1 flex-col items-end gap-0.5', selectionMode && 'pointer-events-none select-none')}>
            <BotBubbleWithReactions
              reactions={(
                <BotStickerReactions
                  botId={bot.id}
                  sessionId={effectiveSessionId}
                  messageId={message.id}
                  messageExcerpt={copyText}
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
                    onClick={() => openSingleForward(effectiveSessionId, message.id)}
                    className="cursor-pointer transition-colors hover:text-foreground"
                  >
                    <Forward className="size-3" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={t('bots.forward.select')}
                  onClick={() => startSelection(effectiveSessionId, message.id)}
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
        </motion.div>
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

  return (
    <div className="min-w-0">
      <BotChatMessageBubble bot={bot} state={isStreaming ? 'working' : 'idle'} hideAvatar>
        <div className="space-y-1 [&>*:first-child]:!mt-0">
          {grouped && segments.map((segment, index) => (
            <BotDmSegmentRow
              key={segment.key}
              botId={bot.id}
              sessionId={effectiveSessionId}
              segment={segment}
              grouped={grouped}
              projectPath={projectPath}
              isStreaming={isStreaming}
              isLastMarkdown={index === lastMarkdownIndex}
              selectionMode={selectionMode}
              isSelected={selectionMode && selectedIds.includes(segment.segmentId)}
              replyTimestamp={replyTimestamp}
              onToggleSelect={(id) => toggleSelection(effectiveSessionId, id)}
              onStartSelect={(id) => startSelection(effectiveSessionId, id)}
              onSingleForward={(id) => openSingleForward(effectiveSessionId, id)}
              onQuote={(text) => addUserSelection(text, sessionScope ?? undefined)}
            />
          ))}
          {agentError && <MessageErrorBadge info={agentError} onCopy={tryCopy} />}
        </div>
      </BotChatMessageBubble>
    </div>
  )
}
