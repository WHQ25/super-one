import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Copy, Forward, ListChecks, Quote } from 'lucide-react'
import type { AgentStatus, ChatMessage, ContentBlock } from '@superone/shared/agent-types'
import type { BotSummary } from '@superone/shared/bot'
import { parseNativeWidgetResult } from '@superone/shared/generative-ui/native-widgets'
import type { MiniAppEntry } from '@superone/shared/miniapp-types'
import type { PromptKeyword } from '@superone/shared/prompt-keywords'
import {
  BotBubbleWithReactions,
  BotChatBotBubble,
  BotChatMessageBubble,
  BotChatUserBubble,
  splitMarkdownProseSegments,
} from '@superone/chat-view/presenters/BotChatTranscript'
import { MCP_APP_MCP_TOOL_NAMES } from '@superone/chat-view/presenters/McpAppToolsBlock'
import { MessageErrorBadge } from '@superone/chat-view/presenters/MessageErrorBadge'
import { MessageTimestamp } from '@superone/chat-view/presenters/MessageTime'
import { UserMessageContentPresenter } from '@superone/chat-view/presenters/UserMessageContent'
import { isWidgetShowTool } from '@superone/chat-view/presenters/media-generation'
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
import { groupContent } from '../chat-message/groupContent'
import { parseMcpToolName } from '@superone/chat-view/presenters/tool-display'
import { DesktopUserBubblePorts } from '../user-bubble-ports'
import { BotStickerReactions } from './BotStickerReactions'
import { useBotMessageReactions } from './bot-reactions-store'
import { useBotSelectionStore } from './bot-selection-store'

const EMPTY_KEYWORDS: readonly PromptKeyword[] = []

function EmptyUserBlock() {
  return null
}

function isRichUiToolBlock(
  block: Extract<ContentBlock, { type: 'tool_use' }>,
  toolAppMap: ReadonlyMap<string, unknown>,
  apps: MiniAppEntry[],
  toolResultMap: ReadonlyMap<string, string>,
): boolean {
  if (isWidgetShowTool(block.toolName)) {
    const result = block.toolUseId ? toolResultMap.get(block.toolUseId) : undefined
    const nativeWidget = parseNativeWidgetResult(result)
    if (!nativeWidget) return true
    return (
      nativeWidget.nativeType !== 'add-to-gallery' &&
      nativeWidget.nativeType !== 'image-gallery' &&
      nativeWidget.nativeType !== 'video-gallery'
    )
  }
  if (block.app || (block.toolUseId && toolAppMap.has(block.toolUseId))) return true
  const mcp = parseMcpToolName(block.toolName)
  if (mcp && MCP_APP_MCP_TOOL_NAMES.has(mcp.mcpToolName)) return true
  if (mcp && mcp.serverName === 'superone' && apps.length > 0) {
    try {
      const parsed = JSON.parse(block.input)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (resolveMiniAppToolIdentity(mcp.mcpToolName, parsed as Record<string, unknown>, apps)) return true
      }
    } catch {}
  }
  return false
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

export function hasBotDmVisibleContent(
  message: ChatMessage,
  apps: MiniAppEntry[] = [],
): boolean {
  if (message.role === 'user') return true
  if (message.metadata?.errorInfo) return true
  if (extractTextBlocks(message.content).length > 0) return true
  const grouped = groupContent(message.content, apps)
  for (const block of message.content) {
    if (block.type !== 'tool_use') continue
    if (isRichUiToolBlock(block, grouped.toolAppMap, apps, grouped.toolResultMap)) return true
  }
  return false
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
    (isUser ? selectionMode : isStreaming || selectionMode) ? null : effectiveSessionId,
    message.id,
  )
  const hasReactions = reactions.length > 0

  const grouped = useMemo(
    () => (isUser ? null : groupContent(message.content, apps)),
    [isUser, message.content, apps],
  )
  const textBlocks = useMemo(
    () => extractTextBlocks(message.content),
    [message.content],
  )
  const renderItems = useMemo(() => {
    if (isUser || !grouped) return []
    const items: Array<
      | {
          kind: 'markdown'
          key: string
          segment: ReturnType<typeof splitMarkdownProseSegments>[number]
        }
      | {
          kind: 'tool'
          key: string
          block: Extract<ContentBlock, { type: 'tool_use' }>
        }
    > = []
    let pendingTexts: string[] = []
    let textRunIndex = 0

    const flushTexts = () => {
      if (pendingTexts.length === 0) return
      const merged = pendingTexts.join('\n\n')
      pendingTexts = []
      const resolved = projectPath ? resolveMarkdownFileLinks(merged, projectPath) : merged
      const segments = splitMarkdownProseSegments(resolved)
      const runIndex = textRunIndex++
      segments.forEach((segment, segIndex) => {
        items.push({
          kind: 'markdown',
          key: `md-${runIndex}-${segIndex}`,
          segment,
        })
      })
    }

    message.content.forEach((block, blockIndex) => {
      if (block.type === 'text') {
        if (block.text.trim()) {
          pendingTexts.push(block.text)
        }
        return
      }
      if (block.type === 'tool_use' && isRichUiToolBlock(block, grouped.toolAppMap, apps, grouped.toolResultMap)) {
        flushTexts()
        items.push({
          kind: 'tool',
          key: block.toolUseId ?? `tool-${blockIndex}`,
          block,
        })
      }
    })

    flushTexts()
    return items
  }, [isUser, grouped, message.content, apps, projectPath])

  const copyText = useMemo(() => textBlocks.join('\n\n'), [textBlocks])
  const selectionCheckbox = (
    <AnimatePresence initial={false}>
      {selectionMode && (
        <motion.div
          initial={{ width: 0, opacity: 0, scale: 0.7 }}
          animate={{ width: 32, opacity: 1, scale: 1 }}
          exit={{ width: 0, opacity: 0, scale: 0.7 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          className="flex shrink-0 items-center justify-start overflow-hidden"
        >
          <button
            type="button"
            data-bot-select-checkbox=""
            aria-pressed={isSelected}
            aria-label={t('bots.forward.select')}
            onClick={(e) => {
              e.stopPropagation()
              toggleSelection(effectiveSessionId, message.id)
            }}
            className={cn(
              'flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full border-[1.5px] transition-colors',
              isSelected
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-muted-foreground/45 bg-transparent hover:border-primary/70',
            )}
          >
            {isSelected && <Check className="size-2.5 stroke-[2.5]" />}
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  )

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
          {selectionCheckbox}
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
  const stickerReactions = (
    <BotStickerReactions
      botId={bot.id}
      sessionId={effectiveSessionId}
      messageId={message.id}
      messageExcerpt={copyText}
      disabled={isStreaming || selectionMode}
    />
  )

  let lastProseIndex = -1
  let lastMarkdownIndex = -1
  for (let i = renderItems.length - 1; i >= 0; i--) {
    const item = renderItems[i]!
    if (item.kind === 'markdown') {
      if (lastMarkdownIndex === -1) lastMarkdownIndex = i
      if (lastProseIndex === -1 && item.segment.kind === 'prose') {
        lastProseIndex = i
      }
    }
    if (lastProseIndex !== -1 && lastMarkdownIndex !== -1) break
  }

  return (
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
      {selectionCheckbox}
      <div className={cn('min-w-0 flex-1', selectionMode && 'pointer-events-none select-none')}>
        <BotChatMessageBubble bot={bot} state={isStreaming ? 'working' : 'idle'} hideAvatar>
        <div className="relative space-y-1 [&>*:first-child]:!mt-0">
          {lastProseIndex === -1 && stickerReactions}
          {renderItems.map((item, index) => {
            if (item.kind === 'tool') {
              const block = item.block
              const result = block.toolUseId ? grouped?.toolResultMap.get(block.toolUseId) : undefined
              const toolIsStreaming = isStreaming && result === undefined
              return (
                <ToolBlock
                  key={item.key}
                  toolName={block.toolName}
                  toolUseId={block.toolUseId}
                  input={block.input}
                  toolSummary={block.toolSummary}
                  status={toolIsStreaming ? 'streaming' : 'complete'}
                  elapsedSeconds={block.elapsedSeconds}
                  result={result}
                  isTimedOut={Boolean(block.toolUseId && grouped?.timedOutToolIds.has(block.toolUseId))}
                  isError={Boolean(block.toolUseId && grouped?.errorToolIds.has(block.toolUseId))}
                  resultOutputPath={block.toolUseId ? grouped?.outputPathMap.get(block.toolUseId) : undefined}
                  bashEditDiff={block.toolUseId ? grouped?.bashEditDiffMap.get(block.toolUseId) : undefined}
                  app={block.app ?? (block.toolUseId ? grouped?.toolAppMap.get(block.toolUseId) : undefined)}
                  exitCode={block.toolUseId ? grouped?.exitCodeMap.get(block.toolUseId) : undefined}
                  resultTitle={block.toolUseId ? grouped?.resultTitleMap.get(block.toolUseId) : undefined}
                  resourceLinks={block.toolUseId ? grouped?.resourceLinksMap.get(block.toolUseId) : undefined}
                />
              )
            }
            const markdown = (
              <CopyableMarkdown
                projectPath={projectPath ?? undefined}
                text={item.segment.text}
                isStreaming={isStreaming && index === lastMarkdownIndex}
                components={fileLinkComponents}
              />
            )
            if (item.segment.kind !== 'prose') {
              return <div key={item.key} data-bot-standalone-block="" className="min-w-0 max-w-full">{markdown}</div>
            }
            if (index === lastProseIndex) {
              return (
                <BotBubbleWithReactions
                  key={item.key}
                  reactions={stickerReactions}
                >
                  <BotChatBotBubble className="max-w-full">{markdown}</BotChatBotBubble>
                </BotBubbleWithReactions>
              )
            }
            return <BotChatBotBubble key={item.key}>{markdown}</BotChatBotBubble>
          })}
          {agentError && <MessageErrorBadge info={agentError} onCopy={tryCopy} />}
          {!isStreaming && !selectionMode && (
            <div
              data-bot-message-actions=""
              className="!mt-0.5 flex h-3.5 flex-nowrap items-center gap-1.5 text-xs leading-none text-muted-foreground opacity-0 transition-opacity group-hover/bot-msg:opacity-100 group-focus-within/bot-msg:opacity-100"
            >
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
              {copyText && <SpeakReplyButton messageId={message.id} text={copyText} />}
              {copyText && (
                <button
                  type="button"
                  aria-label={t('chat.selectionMenu.addToChat')}
                  title={t('chat.selectionMenu.addToChat')}
                  onClick={() => addUserSelection(copyText, sessionScope ?? undefined)}
                  className="cursor-pointer transition-colors hover:text-foreground"
                >
                  <Quote className="size-3" />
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
                  aria-label={t('bots.forward.forward')}
                  onClick={() => openSingleForward(effectiveSessionId, message.id)}
                  className="cursor-pointer transition-colors hover:text-foreground"
                >
                  <Forward className="size-3" />
                </button>
              )}
              {replyTimestamp && <MessageTimestamp iso={replyTimestamp} className="inline-flex h-3.5 items-center" />}
            </div>
          )}
        </div>
      </BotChatMessageBubble>
      </div>
    </motion.div>
  )
}
