import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Copy, ListChecks, SmilePlus } from 'lucide-react'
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
  'drop-shadow(1.5px 0 0 #fff) drop-shadow(-1.5px 0 0 #fff) drop-shadow(0 1.5px 0 #fff) drop-shadow(0 -1.5px 0 #fff) drop-shadow(1px 1px 0 #fff) drop-shadow(-1px -1px 0 #fff) drop-shadow(1px -1px 0 #fff) drop-shadow(-1px 1px 0 #fff) drop-shadow(0 2px 4px rgba(0,0,0,0.32))'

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

  const grouped = useMemo(
    () => (isUser ? null : groupContent(message.content, apps)),
    [isUser, message.content, apps],
  )
  const generatedMedia = useMemo(
    () => (grouped ? collectGeneratedMedia(message.content, grouped.toolResultMap) : []),
    [grouped, message.content],
  )
  const textBlocks = useMemo(
    () => (isUser ? [] : extractTextBlocks(message.content)),
    [isUser, message.content],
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
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground opacity-0 transition-opacity group-hover/bot-msg:opacity-100">
                <button
                  type="button"
                  aria-label={t('bots.forward.select')}
                  onClick={() => startSelection(effectiveSessionId, message.id)}
                  className="cursor-pointer transition-colors hover:text-foreground"
                >
                  <ListChecks className="size-3" />
                </button>
                {message.createdAt && <MessageTimestamp iso={message.createdAt} />}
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
  const handleToggleReaction = (emoji: string) => {
    setPickerOpen(false)
    void toggleReaction({
      botId: bot.id,
      sessionId: effectiveSessionId,
      messageId: message.id,
      emoji,
      messageExcerpt: copyText || undefined,
    })
  }

  const stickerReactions = (
    <AnimatePresence initial={false}>
      {reactions.length > 0 && (
        <div
          data-bot-reactions=""
          className="pointer-events-auto absolute -top-3 -right-2 z-10 flex items-center gap-0.5"
        >
          <AnimatePresence initial={false}>
            {reactions.map((reaction) => (
              <motion.button
                key={reaction.emoji}
                type="button"
                initial={{ scale: 0.3, opacity: 0, rotate: -14 }}
                animate={{ scale: 1, opacity: 1, rotate: -6 }}
                exit={{ scale: 0.3, opacity: 0, rotate: 14 }}
                transition={{ type: 'spring', stiffness: 520, damping: 20 }}
                whileHover={{ scale: 1.2, rotate: 0 }}
                whileTap={{ scale: 0.9 }}
                onClick={() => handleToggleReaction(reaction.emoji)}
                style={{ filter: STICKER_SHADOW }}
                className="inline-flex cursor-pointer select-none items-center justify-center bg-transparent p-0 text-lg leading-none"
              >
                <span>{reaction.emoji}</span>
              </motion.button>
            ))}
          </AnimatePresence>
        </div>
      )}
    </AnimatePresence>
  )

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
        <div className="relative space-y-2 [&>*:first-child]:mt-0 [&_.prose>*:first-child]:mt-0">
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
              className={cn(
                'flex h-7 flex-nowrap items-center gap-1.5 text-xs text-muted-foreground transition-opacity',
                pickerOpen
                  ? 'opacity-100'
                  : 'opacity-0 group-hover/bot-msg:opacity-100 group-focus-within/bot-msg:opacity-100',
              )}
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
              <button
                type="button"
                aria-label={t('bots.chat.addReaction')}
                aria-expanded={pickerOpen}
                onClick={() => setPickerOpen((open) => !open)}
                className={cn(
                  'cursor-pointer transition-colors hover:text-foreground',
                  pickerOpen && 'text-foreground',
                )}
              >
                <SmilePlus className="size-3" />
              </button>
              <AnimatePresence initial={false}>
                {pickerOpen && (
                  <motion.div
                    data-bot-reaction-picker=""
                    initial={{ width: 0, opacity: 0 }}
                    animate={{ width: 'auto', opacity: 1 }}
                    exit={{ width: 0, opacity: 0 }}
                    transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                    className="overflow-hidden whitespace-nowrap"
                  >
                    <div className="inline-flex items-center gap-0.5 rounded-full border border-border/70 bg-popover px-1.5 py-0.5 shadow-sm">
                      {BOT_REACTION_EMOJIS.map((emoji) => (
                        <motion.button
                          key={emoji}
                          type="button"
                          whileHover={{ scale: 1.25 }}
                          whileTap={{ scale: 0.9 }}
                          onClick={() => handleToggleReaction(emoji)}
                          className={cn(
                            'cursor-pointer rounded-full px-1 py-0.5 text-xs leading-none transition-colors hover:bg-muted',
                            activeEmojis.has(emoji) && 'bg-primary/15',
                          )}
                        >
                          {emoji}
                        </motion.button>
                      ))}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
              {replyTimestamp && (
                <motion.span
                  layout
                  transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                  className="inline-flex h-4 items-center"
                >
                  <MessageTimestamp iso={replyTimestamp} className="inline-flex h-4 items-center" />
                </motion.span>
              )}
            </div>
          )}
        </div>
      </BotChatMessageBubble>
      </div>
    </div>
  )
}
