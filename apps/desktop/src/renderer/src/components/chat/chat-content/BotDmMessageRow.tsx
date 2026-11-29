import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Copy, ListChecks, Smile, X } from 'lucide-react'
import type { AgentStatus, ChatMessage, ContentBlock } from '@superone/shared/agent-types'
import { BOT_REACTION_EMOJIS, type BotSummary } from '@superone/shared/bot'
import type { MiniAppEntry } from '@superone/shared/miniapp-types'
import type { PromptKeyword } from '@superone/shared/prompt-keywords'
import {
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
import { useMiniAppStore } from '@/stores/miniapp'
import { CopyableMarkdown } from '../CopyableMarkdown'
import { GeneratedMediaGalleryBlock } from '../GeneratedMediaGalleryBlock'
import { SpeakReplyButton } from '../SpeakReplyButton'
import { ToolBlock } from '../ToolBlock'
import { fileLinkComponents } from '../chat-markdown-components'
import { useCopyText } from '../chat-message/copy-button'
import { resolveMarkdownFileLinks } from '../chat-shared'
import { groupContent } from '../chat-message/groupContent'
import { collectGeneratedMedia, parseMcpToolName } from '../tool-display'
import { DesktopUserBubblePorts } from '../user-bubble-ports'
import { useBotMessageReactions, useBotReactionsStore } from './bot-reactions-store'
import { useBotSelectionStore } from './bot-selection-store'

const STICKER_SHADOW =
  'drop-shadow(1px 0 0 #fff) drop-shadow(-1px 0 0 #fff) drop-shadow(0 1px 0 #fff) drop-shadow(0 -1px 0 #fff) drop-shadow(0 1.5px 3px rgba(0,0,0,0.28))'

const RADIAL_FAN_OFFSETS: ReadonlyArray<{ x: number; y: number; rotate: number }> = [
  { x: -33, y: -19, rotate: -10 },
  { x: 0, y: -38, rotate: 0 },
  { x: 33, y: -19, rotate: 10 },
  { x: 33, y: 19, rotate: 10 },
  { x: 0, y: 38, rotate: 0 },
  { x: -33, y: 19, rotate: -10 },
]

const EMPTY_KEYWORDS: readonly PromptKeyword[] = []

function EmptyUserBlock() {
  return null
}

function isRichUiToolBlock(
  block: Extract<ContentBlock, { type: 'tool_use' }>,
  toolAppMap: ReadonlyMap<string, unknown>,
  apps: MiniAppEntry[],
): boolean {
  if (isWidgetShowTool(block.toolName)) return true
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
  isStreamingTurn = false,
  apps: MiniAppEntry[] = [],
): boolean {
  if (message.role === 'user') return true
  if (message.metadata?.errorInfo) return true
  if (extractTextBlocks(message.content).length > 0) return true
  const grouped = groupContent(message.content, apps)
  if (collectGeneratedMedia(message.content, grouped.toolResultMap).length > 0) return true
  for (const block of message.content) {
    if (block.type !== 'tool_use') continue
    if (isRichUiToolBlock(block, grouped.toolAppMap, apps)) return true
    if (isStreamingTurn && (!block.toolUseId || !grouped.toolResultMap.has(block.toolUseId))) return true
  }
  return false
}

export function botDmExecutionStatus(
  messages: readonly ChatMessage[],
  sessionStatus: AgentStatus,
  awaitingAssistantReply: boolean,
  t: TFunction,
): string | null {
  if (sessionStatus !== 'streaming' && !awaitingAssistantReply) return null
  const last = messages[messages.length - 1]
  if (!last || last.role !== 'assistant') return t('bots.chat.thinking')
  const grouped = groupContent(last.content, [])
  for (const block of last.content) {
    if (block.type === 'tool_use' && (!block.toolUseId || !grouped.toolResultMap.has(block.toolUseId))) {
      return null
    }
  }
  const content = last.content
  for (let i = content.length - 1; i >= 0; i--) {
    const block = content[i]!
    if (block.type === 'thinking') return t('bots.chat.thinking')
    if (block.type === 'text' && block.text.trim()) return null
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
  const reactions = useBotMessageReactions(isUser ? null : effectiveSessionId, message.id)
  const toggleReaction = useBotReactionsStore((s) => s.toggleReaction)
  const selectionScope = useBotSelectionStore((s) => s.activeScopeId)
  const selectedIds = useBotSelectionStore((s) => s.selectedIds)
  const startSelection = useBotSelectionStore((s) => s.startSelection)
  const toggleSelection = useBotSelectionStore((s) => s.toggleSelection)
  const selectionMode = selectionScope === effectiveSessionId
  const isSelected = selectionMode && selectedIds.includes(message.id)
  const { copied, copy } = useCopyText()
  const [pickerOpen, setPickerOpen] = useState(false)
  const [hoveredEmoji, setHoveredEmoji] = useState<string | null>(null)
  const flyingOriginRef = useRef<{ x: number; y: number; emoji: string } | null>(null)
  const suppressHoverRef = useRef(false)
  const suppressUntilRef = useRef(0)

  const grouped = useMemo(
    () => (isUser ? null : groupContent(message.content, apps)),
    [isUser, message.content, apps],
  )
  const generatedMedia = useMemo(
    () => (grouped ? collectGeneratedMedia(message.content, grouped.toolResultMap) : []),
    [grouped, message.content],
  )
  const textBlocks = useMemo(
    () => extractTextBlocks(message.content),
    [message.content],
  )
  const toolBlocks = useMemo(() => {
    if (isUser || !grouped) return []
    return message.content.filter((block): block is Extract<ContentBlock, { type: 'tool_use' }> => {
      if (block.type !== 'tool_use') return false
      if (isRichUiToolBlock(block, grouped.toolAppMap, apps)) return true
      return isStreaming && (!block.toolUseId || !grouped.toolResultMap.has(block.toolUseId))
    })
  }, [isUser, grouped, message.content, apps, isStreaming])

  const copyText = useMemo(() => textBlocks.join('\n\n'), [textBlocks])
  const selectionCheckbox = selectionMode ? (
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
        'mt-1.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors',
        isSelected
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-border bg-background hover:border-primary/60',
      )}
    >
      {isSelected && <Check className="size-3" />}
    </button>
  ) : null

  if (isUser) {
    return (
      <DesktopUserBubblePorts>
        <div
          className={cn(
            'group/bot-msg flex items-start gap-2.5 rounded-xl transition-colors',
            selectionMode && 'cursor-pointer px-1.5 py-0.5 hover:bg-muted/35',
            isSelected && 'bg-primary/5',
          )}
          onClick={selectionMode ? () => toggleSelection(effectiveSessionId, message.id) : undefined}
        >
          {selectionCheckbox}
          <div className="flex min-w-0 flex-1 flex-col items-end gap-1">
            <BotChatUserBubble>
              <UserMessageContentPresenter
                message={message}
                promptKeywords={EMPTY_KEYWORDS}
                Block={EmptyUserBlock}
              />
            </BotChatUserBubble>
            {!selectionMode && (
              <div className="flex h-5 items-center gap-1.5 text-xs text-muted-foreground opacity-0 transition-opacity group-hover/bot-msg:opacity-100 group-focus-within/bot-msg:opacity-100">
                {message.createdAt && <MessageTimestamp iso={message.createdAt} />}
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
        </div>
      </DesktopUserBubblePorts>
    )
  }

  const agentError = message.metadata?.errorInfo
  const replyTimestamp = message.metadata?.completedAt ?? message.createdAt
  const activeEmojis = new Set(reactions.map((r) => r.emoji))
  const reactionLabel = (emoji: string | null): string => {
    switch (emoji) {
      case '👍': return t('bots.chat.reactionLabels.good')
      case '❤️': return t('bots.chat.reactionLabels.great')
      case '🎉': return t('bots.chat.reactionLabels.perfect')
      case '😕': return t('bots.chat.reactionLabels.off')
      case '👎': return t('bots.chat.reactionLabels.unsatisfied')
      case '❌': return t('bots.chat.reactionLabels.wrong')
      default: return t('bots.chat.reactionHint')
    }
  }
  const handleSelectReaction = (emoji: string, origin?: { x: number; y: number }) => {
    suppressHoverRef.current = true
    suppressUntilRef.current = Date.now() + 450
    setHoveredEmoji(null)
    setPickerOpen(false)
    if (activeEmojis.has(emoji)) return
    flyingOriginRef.current = origin ? { x: origin.x, y: origin.y, emoji } : null
    void toggleReaction({
      botId: bot.id,
      sessionId: effectiveSessionId,
      messageId: message.id,
      emoji,
      messageExcerpt: copyText || undefined,
    })
  }
  const handleClearReaction = (emoji: string) => {
    suppressHoverRef.current = true
    suppressUntilRef.current = Date.now() + 450
    setHoveredEmoji(null)
    setPickerOpen(false)
    flyingOriginRef.current = null
    void toggleReaction({
      botId: bot.id,
      sessionId: effectiveSessionId,
      messageId: message.id,
      emoji,
      messageExcerpt: copyText || undefined,
    })
  }

  const activeReaction = reactions[0] ?? null
  const stickerReactions = !isStreaming && !selectionMode ? (
    <div
      className="pointer-events-auto absolute -top-2.5 -right-1.5 z-20 flex size-6 items-center justify-center"
      onMouseEnter={() => {
        if (!suppressHoverRef.current && Date.now() >= suppressUntilRef.current) {
          setPickerOpen(true)
        }
      }}
      onMouseLeave={() => {
        if (Date.now() >= suppressUntilRef.current) {
          suppressHoverRef.current = false
        }
        setHoveredEmoji(null)
        setPickerOpen(false)
      }}
    >
      {pickerOpen && <div aria-hidden className="absolute -inset-12 rounded-full" />}
      <AnimatePresence>
        {pickerOpen && (
          <div data-bot-reaction-picker="" className="pointer-events-none absolute inset-0 flex items-center justify-center">
            {BOT_REACTION_EMOJIS.map((emoji, index) => {
              const offset = RADIAL_FAN_OFFSETS[index] ?? { x: -30, y: 0, rotate: 0 }
              return (
                <motion.button
                  key={emoji}
                  type="button"
                  initial={{ x: 0, y: 0, scale: 0.2, opacity: 0, rotate: 0 }}
                  animate={{ x: offset.x, y: offset.y, scale: 1, opacity: 1, rotate: offset.rotate }}
                  exit={{ x: 0, y: 0, scale: 0.2, opacity: 0, rotate: 0 }}
                  transition={{ type: 'spring', stiffness: 520, damping: 24, delay: index * 0.02 }}
                  whileHover={{ scale: 1.32, rotate: 0 }}
                  whileTap={{ scale: 0.9 }}
                  onMouseEnter={() => setHoveredEmoji(emoji)}
                  onMouseLeave={() => setHoveredEmoji((cur) => (cur === emoji ? null : cur))}
                  onClick={(e) => {
                    e.stopPropagation()
                    handleSelectReaction(emoji, offset)
                  }}
                  style={{ filter: STICKER_SHADOW }}
                  className={cn(
                    'pointer-events-auto absolute cursor-pointer select-none bg-transparent p-0 text-lg leading-none',
                    activeEmojis.has(emoji) && 'scale-115',
                  )}
                >
                  {emoji}
                </motion.button>
              )
            })}
            <motion.div
              initial={{ opacity: 0, y: 58, scale: 0.9 }}
              animate={{ opacity: 1, y: 68, scale: 1 }}
              exit={{ opacity: 0, y: 58, scale: 0.9 }}
              transition={{ duration: 0.16 }}
              className="pointer-events-none absolute whitespace-nowrap rounded-full border border-border/60 bg-popover/95 px-2 py-0.5 text-[11px] font-medium text-foreground shadow-sm backdrop-blur-sm"
            >
              {reactionLabel(hoveredEmoji)}
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      <AnimatePresence mode="popLayout" initial={false}>
        {activeReaction && pickerOpen ? (
          <motion.button
            key="clear-reaction"
            type="button"
            data-bot-reactions=""
            aria-label={t('common.cancel')}
            initial={{ scale: 0.5, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.5, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 520, damping: 24 }}
            whileHover={{ scale: 1.1 }}
            whileTap={{ scale: 0.9 }}
            onClick={(e) => {
              e.stopPropagation()
              handleClearReaction(activeReaction.emoji)
            }}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-full border border-border/60 bg-card/95 text-muted-foreground shadow-sm transition-colors hover:text-foreground"
          >
            <X className="size-3.5" />
          </motion.button>
        ) : activeReaction ? (
          (() => {
            const origin = flyingOriginRef.current?.emoji === activeReaction.emoji ? flyingOriginRef.current : null
            return (
              <motion.button
                key={activeReaction.emoji}
                type="button"
                data-bot-reactions=""
                aria-label={t('bots.chat.addReaction')}
                initial={
                  origin
                    ? { x: origin.x, y: origin.y, scale: 1.45, opacity: 1, rotate: 0 }
                    : { scale: 0.3, opacity: 0, rotate: -14 }
                }
                animate={
                  origin
                    ? {
                        x: [origin.x, origin.x * 0.45, 0],
                        y: [origin.y, origin.y * 0.45, 0],
                        scale: [1.45, 1.65, 1],
                        rotate: [0, -10, -6],
                        opacity: 1,
                      }
                    : { x: 0, y: 0, scale: 1, opacity: 1, rotate: -6 }
                }
                exit={{ scale: 0.3, opacity: 0, rotate: 14 }}
                transition={
                  origin
                    ? { duration: 0.38, times: [0, 0.28, 1], ease: [0.22, 1, 0.36, 1] }
                    : { type: 'spring', stiffness: 520, damping: 20 }
                }
                whileHover={{ scale: 1.18, rotate: 0 }}
                whileTap={{ scale: 0.9 }}
                onClick={(e) => {
                  e.stopPropagation()
                  handleClearReaction(activeReaction.emoji)
                }}
                style={{ filter: STICKER_SHADOW }}
                className="inline-flex size-6 cursor-pointer select-none items-center justify-center bg-transparent p-0 text-base leading-none"
              >
                <span>{activeReaction.emoji}</span>
              </motion.button>
            )
          })()
        ) : (
          <button
            key="trigger"
            type="button"
            aria-label={t('bots.chat.addReaction')}
            aria-expanded={pickerOpen}
            onClick={(e) => {
              e.stopPropagation()
              setPickerOpen((open) => !open)
            }}
            className={cn(
              'inline-flex size-6 cursor-pointer items-center justify-center rounded-full border border-border/50 bg-card/95 text-muted-foreground shadow-sm transition-all hover:scale-105 hover:text-foreground',
              pickerOpen
                ? 'opacity-100'
                : 'opacity-0 group-hover/bot-msg:opacity-100 group-focus-within/bot-msg:opacity-100',
            )}
          >
            <Smile className="size-3.5" />
          </button>
        )}
      </AnimatePresence>
    </div>
  ) : null

  const renderedBlocks = textBlocks.flatMap((text, blockIndex) => {
    const resolved = projectPath ? resolveMarkdownFileLinks(text, projectPath) : text
    const segments = splitMarkdownProseSegments(resolved)
    return segments.map((segment, segIndex) => ({
      key: `${blockIndex}-${segIndex}`,
      segment,
      isLast: blockIndex === textBlocks.length - 1 && segIndex === segments.length - 1,
    }))
  })
  const firstProseIndex = renderedBlocks.findIndex((item) => item.segment.kind === 'prose')

  return (
    <div
      className={cn(
        'group/bot-msg flex items-start gap-2.5 rounded-xl transition-colors',
        selectionMode && 'cursor-pointer px-1.5 py-0.5 hover:bg-muted/35',
        isSelected && 'bg-primary/5',
      )}
      onClick={selectionMode ? () => toggleSelection(effectiveSessionId, message.id) : undefined}
    >
      {selectionCheckbox}
      <div className="min-w-0 flex-1">
        <BotChatMessageBubble bot={bot} state={isStreaming ? 'working' : 'idle'} hideAvatar>
        <div className="relative space-y-1 [&>*:first-child]:!mt-0">
          {firstProseIndex === -1 && stickerReactions}
          {toolBlocks.map((block, index) => {
            const id = block.toolUseId ?? `tool-${index}`
            const result = block.toolUseId ? grouped?.toolResultMap.get(block.toolUseId) : undefined
            const toolIsStreaming = isStreaming && result === undefined
            return (
              <ToolBlock
                key={id}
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
          })}
          {renderedBlocks.map(({ key, segment, isLast }, index) => {
            const markdown = (
              <CopyableMarkdown
                projectPath={projectPath ?? undefined}
                text={segment.text}
                isStreaming={isStreaming && isLast}
                components={fileLinkComponents}
              />
            )
            if (segment.kind !== 'prose') {
              return <div key={key} data-bot-standalone-block="" className="min-w-0 max-w-full">{markdown}</div>
            }
            if (index === firstProseIndex) {
              return (
                <div key={key} className="relative w-fit max-w-[85%]">
                  <BotChatBotBubble className="max-w-full">{markdown}</BotChatBotBubble>
                  {stickerReactions}
                </div>
              )
            }
            return <BotChatBotBubble key={key}>{markdown}</BotChatBotBubble>
          })}
          {generatedMedia.length > 0 && <GeneratedMediaGalleryBlock items={generatedMedia} />}
          {agentError && <MessageErrorBadge info={agentError} onCopy={tryCopy} />}
          {!isStreaming && !selectionMode && (
            <div
              data-bot-message-actions=""
              className="flex h-5 flex-nowrap items-center gap-1.5 text-xs text-muted-foreground opacity-0 transition-opacity group-hover/bot-msg:opacity-100 group-focus-within/bot-msg:opacity-100"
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
              <button
                type="button"
                aria-label={t('bots.forward.select')}
                onClick={() => startSelection(effectiveSessionId, message.id)}
                className="cursor-pointer transition-colors hover:text-foreground"
              >
                <ListChecks className="size-3" />
              </button>
              {replyTimestamp && <MessageTimestamp iso={replyTimestamp} className="inline-flex h-4 items-center" />}
            </div>
          )}
        </div>
      </BotChatMessageBubble>
      </div>
    </div>
  )
}
