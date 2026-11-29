import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { AgentStatus, ChatMessage, ContentBlock } from '@superone/shared/agent-types'
import type { BotSummary } from '@superone/shared/bot'
import type { PromptKeyword } from '@superone/shared/prompt-keywords'
import { BotChatMessageBubble, BotChatUserBubble } from '@superone/chat-view/presenters/BotChatTranscript'
import { MessageErrorBadge } from '@superone/chat-view/presenters/MessageErrorBadge'
import { UserMessageContentPresenter } from '@superone/chat-view/presenters/UserMessageContent'
import { tryCopy } from '@/lib/clipboard'
import { useMiniAppStore } from '@/stores/miniapp'
import { CopyableMarkdown } from '../CopyableMarkdown'
import { GeneratedMediaGalleryBlock } from '../GeneratedMediaGalleryBlock'
import { fileLinkComponents } from '../chat-markdown-components'
import { resolveMarkdownFileLinks } from '../chat-shared'
import { groupContent } from '../chat-message/groupContent'
import { collectGeneratedMedia, getToolDisplay, parseToolInput } from '../tool-display'
import { DesktopUserBubblePorts } from '../user-bubble-ports'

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

export function hasBotDmVisibleContent(message: ChatMessage): boolean {
  if (message.role === 'user') return true
  if (message.metadata?.errorInfo) return true
  if (extractTextBlocks(message.content).length > 0) return true
  const grouped = groupContent(message.content, [])
  return collectGeneratedMedia(message.content, grouped.toolResultMap).length > 0
}

function formatToolActivity(block: Extract<ContentBlock, { type: 'tool_use' }>, t: TFunction): string {
  const params = typeof block.input === 'string' ? parseToolInput(block.input, block.toolName) : {}
  const display = getToolDisplay(block.toolName, params)
  const summary = display.summary || block.toolName
  return t('bots.chat.workingWith', { activity: summary })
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
  const content = last.content
  for (let i = content.length - 1; i >= 0; i--) {
    const block = content[i]!
    if (block.type === 'tool_use') {
      return formatToolActivity(block, t)
    }
    if (block.type === 'thinking') {
      return t('bots.chat.thinking')
    }
    if (block.type === 'text' && block.text.trim()) {
      return null
    }
  }
  return t('bots.chat.thinking')
}

export function BotDmMessageRow({
  bot,
  message,
  projectPath,
  isStreaming,
}: {
  bot: BotSummary
  message: ChatMessage
  projectPath?: string | null
  isStreaming: boolean
}) {
  const apps = useMiniAppStore((s) => s.apps)
  const isUser = message.role === 'user'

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

  if (isUser) {
    return (
      <DesktopUserBubblePorts>
        <BotChatUserBubble>
          <UserMessageContentPresenter
            message={message}
            promptKeywords={EMPTY_KEYWORDS}
            Block={EmptyUserBlock}
          />
        </BotChatUserBubble>
      </DesktopUserBubblePorts>
    )
  }

  const agentError = message.metadata?.errorInfo

  return (
    <BotChatMessageBubble bot={bot} state={isStreaming ? 'working' : 'idle'}>
      <div className="space-y-2">
        {textBlocks.map((text, index) => {
          const resolved = projectPath ? resolveMarkdownFileLinks(text, projectPath) : text
          return (
            <CopyableMarkdown
              key={index}
              projectPath={projectPath ?? undefined}
              text={resolved}
              isStreaming={isStreaming && index === textBlocks.length - 1}
              components={fileLinkComponents}
            />
          )
        })}
        {generatedMedia.length > 0 && <GeneratedMediaGalleryBlock items={generatedMedia} />}
        {agentError && <MessageErrorBadge info={agentError} onCopy={tryCopy} />}
      </div>
    </BotChatMessageBubble>
  )
}
