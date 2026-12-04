import { type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { BotNoticeRow } from '@superone/chat-view/presenters/BotNoticeRow'
import { BotDmMessageRow, hasBotDmVisibleContent } from './BotDmMessageRow'
import { SlotHoc } from '@superone/ui-slots/react'
import type { ChatMessageRowSlotProps } from '@/lib/ui-slots'
import { ModPlacedRows } from '@superone/chat-view/mod-ui'
import type { ModPlacedRow } from '@superone/shared/mod-ui'
import type { ChatMessage as ChatMessageModel, ModelOption, PluginNoticeMeta } from '@superone/shared/agent-types'
import type { TranscriptRow } from '@superone/shared/transcript-segments'
import { SystemNoticeRow } from '@superone/chat-view/presenters/SystemNoticeRow'
import { OrphanFooterNoticeRow } from '@superone/chat-view/presenters/FooterNoticeBadge'
import { buildPluginErrorFooterItem, type PartitionedFooterNotices } from '@superone/chat-view/presenters/footer-notices'
import { MessageDateSeparator } from '@superone/chat-view/presenters/MessageTime'
import { tryCopy } from '@/lib/clipboard'
import type { PerSessionState } from '@/stores/chat-store/types'
import type { BotSummary } from '@superone/shared/bot'
import {
  ChatMessage,
  CompactIndicator,
  parseCompactMarker,
  parseTurnMetaMarker,
  isRedundantTurnSummaryMarker,
  TurnMetaIndicator,
} from '../ChatMessage'
import { ModelFallbackRow } from '@superone/chat-view/presenters/ModelFallbackRow'
import { ModelChangeSeparator } from '../ModelChangeSeparator'
import { PluginNoticeRow } from '../PluginNotice'
import type { VirtualTranscriptItem } from '../VirtualTranscriptList'

export function InlineModPlaced({ rows }: { rows: readonly ModPlacedRow[] }) {
  if (rows.length === 0) return null
  return (
    <div data-mod-placed-inline="">
      <ModPlacedRows rows={rows} />
    </div>
  )
}

function PassthroughMessageRow({ children }: ChatMessageRowSlotProps): ReactNode {
  return children
}

function OrphanPluginErrorNoticeRow({ meta, text, messageId }: { meta: PluginNoticeMeta; text: string; messageId: string }) {
  const { t } = useTranslation()
  return (
    <OrphanFooterNoticeRow
      items={[buildPluginErrorFooterItem(messageId, meta, text, t)]}
      onCopy={tryCopy}
      dataAttr={{ 'data-plugin-notice': meta.plugin }}
    />
  )
}

export interface BuildVirtualItemsParams {
  rows: TranscriptRow[]
  foldedBotReplies: ReadonlySet<string>
  modelCatalog: ModelOption[]
  activeVoiceSessionId: string | null
  openBotRun: (sessionId: string) => void
  openBotVoice: (voiceSessionId: string) => void
  isBotDm: boolean
  displayMessages: readonly ChatMessageModel[]
  dateSeparatorAt: Map<string, number>
  anchoredPlacedAfter: Map<string, ModPlacedRow[]>
  activeBot: BotSummary | null
  pendingMessageId?: string
  displayLastAssistantMessageId?: string | null
  sessionStatus: PerSessionState['status']
  displayedSessionId: string | null | undefined
  projectPath: string | null
  isReadOnly: boolean
  retryTargetMessageId?: string
  apiRetry: PerSessionState['apiRetry']
  onRetry: () => void
  footerNoticePlan: PartitionedFooterNotices
  compactError: string | null
  dismissCompactError: () => void
}

export function buildVirtualTranscriptItems({
  rows,
  foldedBotReplies,
  modelCatalog,
  activeVoiceSessionId,
  openBotRun,
  openBotVoice,
  isBotDm,
  displayMessages,
  dateSeparatorAt,
  anchoredPlacedAfter,
  activeBot,
  pendingMessageId,
  displayLastAssistantMessageId,
  sessionStatus,
  displayedSessionId,
  projectPath,
  isReadOnly,
  retryTargetMessageId,
  apiRetry,
  onRetry,
  footerNoticePlan,
  compactError,
  dismissCompactError,
}: BuildVirtualItemsParams): VirtualTranscriptItem[] {
  const result: VirtualTranscriptItem[] = []
  for (const row of rows) {
    if (foldedBotReplies.has(row.source.id) || footerNoticePlan.foldedIds.has(row.source.id)) continue
    const msg = row.message
    let content: ReactNode = null
    if (msg.metadata?.botNotice) {
      content = (
        <div key={msg.id} data-message-id={row.id} className="chat-message-wrapper">
          <BotNoticeRow
            meta={msg.metadata.botNotice}
            activeVoiceSessionId={activeVoiceSessionId}
            onOpenSession={openBotRun}
            onOpenVoiceSession={openBotVoice}
          />
        </div>
      )
    } else if (msg.metadata?.systemNotice) {
      content = (
        <div key={msg.id} data-message-id={row.id} className="chat-message-wrapper">
          <SystemNoticeRow meta={msg.metadata.systemNotice} text={msg.content[0]?.type === 'text' ? msg.content[0].text : ''} onCopy={tryCopy} />
        </div>
      )
    } else if (msg.metadata?.modelFallback) {
      content = (
        <div key={msg.id} data-message-id={row.id} className="chat-message-wrapper">
          <ModelFallbackRow id={msg.id} meta={msg.metadata.modelFallback} models={modelCatalog} onCopy={tryCopy} />
        </div>
      )
    } else if (msg.metadata?.pluginNotice) {
      const text = msg.content[0]?.type === 'text' ? msg.content[0].text : ''
      content = (
        <div key={msg.id} data-message-id={row.id} className="chat-message-wrapper">
          {msg.metadata.pluginNotice.level === 'error'
            ? <OrphanPluginErrorNoticeRow meta={msg.metadata.pluginNotice} text={text} messageId={msg.id} />
            : <PluginNoticeRow meta={msg.metadata.pluginNotice} text={text} />}
        </div>
      )
    } else {
      const compactInfo = parseCompactMarker(msg)
      if (compactInfo) {
        if (!isBotDm) {
          content = (
            <div key={row.id} data-message-id={row.id}>
              <CompactIndicator
                trigger={compactInfo.trigger}
                preTokens={compactInfo.preTokens}
                postTokens={compactInfo.postTokens}
                durationMs={compactInfo.durationMs}
              />
            </div>
          )
        }
      } else {
        const turnMeta = parseTurnMetaMarker(msg)
        if (turnMeta) {
          if (!isBotDm && !isRedundantTurnSummaryMarker(turnMeta, displayMessages)) {
            content = (
              <div key={msg.id} data-message-id={row.id} className="chat-message-wrapper">
                <TurnMetaIndicator meta={turnMeta} />
              </div>
            )
          }
        } else {
          const separatorAt = row.id === msg.id ? dateSeparatorAt.get(msg.id) : undefined
          const modelChange = row.id === msg.id ? msg.metadata?.modelChange : undefined
          const placedAfterRow = row.final
            ? (anchoredPlacedAfter.get(row.source.id) ?? anchoredPlacedAfter.get(msg.id))
            : undefined
          if (isBotDm && activeBot) {
            const isRowStreaming = row.final && (msg.id === pendingMessageId || msg.id === displayLastAssistantMessageId) && sessionStatus === 'streaming'
            if (hasBotDmVisibleContent(msg)) {
              content = (
                <div key={msg.id} data-message-id={row.id} className="chat-message-wrapper">
                  {separatorAt !== undefined && <MessageDateSeparator at={separatorAt} />}
                  <BotDmMessageRow
                    bot={activeBot}
                    message={msg}
                    sessionId={displayedSessionId}
                    projectPath={projectPath}
                    isStreaming={isRowStreaming}
                  />
                </div>
              )
            }
          } else {
            content = (
              <div key={msg.id} data-message-id={row.id} className="chat-message-wrapper">
                {separatorAt !== undefined && <MessageDateSeparator at={separatorAt} />}
                {modelChange && <ModelChangeSeparator meta={modelChange} models={modelCatalog} />}
                <SlotHoc
                  name="chat.message.row"
                  component={PassthroughMessageRow}
                  props={{
                    messageId: msg.id,
                    role: msg.role,
                    isStreaming: row.final && (msg.id === pendingMessageId || msg.id === displayLastAssistantMessageId) && sessionStatus === 'streaming',
                    sessionId: displayedSessionId ?? null,
                    projectPath: projectPath ?? null,
                  }}
                >
                  <ChatMessage
                    message={msg}
                    sessionStatus={sessionStatus}
                    isLastAssistant={row.final && (msg.id === pendingMessageId || msg.id === displayLastAssistantMessageId)}
                    pendingTurn={msg.id === pendingMessageId ? 'sending' : undefined}
                    apiRetry={!isReadOnly && row.final && row.source.id === retryTargetMessageId ? apiRetry : undefined}
                    onRetry={!isReadOnly && row.source.id === retryTargetMessageId ? onRetry : undefined}
                    showFooter={row.final}
                    hideUserActions={isReadOnly}
                    sourceMessage={row.source}
                    followingMessage={row.following}
                    segmentId={row.id}
                    anchors={row.anchors}
                    attachedNotices={row.final ? footerNoticePlan.attachedByAssistantId.get(row.source.id) : undefined}
                    modelCatalog={modelCatalog}
                    compactError={row.final && footerNoticePlan.compactErrorTargetId === row.source.id ? compactError : null}
                    onDismissCompactError={row.final && footerNoticePlan.compactErrorTargetId === row.source.id ? dismissCompactError : undefined}
                  />
                </SlotHoc>
                {placedAfterRow && <InlineModPlaced rows={placedAfterRow} />}
              </div>
            )
          }
        }
      }
    }
    if (content !== null) {
      result.push({
        id: row.id,
        sourceId: row.source.id,
        anchors: row.anchors,
        content,
      })
    }
  }
  return result
}
