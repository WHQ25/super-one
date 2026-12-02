import { BookOpen, Bot, FolderGit2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { HighlightedText } from '@superone/ui/components/ui/highlighted-text'
import { Kbd } from '@superone/ui/components/ui/kbd'
import { cn } from '@superone/ui/lib/utils'
import { BotMascotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'
import { RoomMentionAllIcon } from '@superone/chat-view/presenters/RoomMentionMembers'
import { BotOfflineBadge } from '@superone/chat-view/presenters/BotChatTranscript'
import { mentionRowClass, STACKED_BODY_CLASS, STACKED_DETAIL_CLASS, STACKED_ICON_CLASS, STACKED_ROW_CLASS } from '@/components/chat/composer/mentions/mention-row-layout'
import type { BotMentionFlatItem, BotMentionPortalId, ParsedBotMentionQuery } from './bot-mentions'

function portalIcon(portal: BotMentionPortalId) {
  if (portal === 'bot') return <Bot className="size-3.5 shrink-0 text-foreground" />
  if (portal === 'memory') return <BookOpen className="size-3.5 shrink-0 text-foreground" />
  return <FolderGit2 className="size-3.5 shrink-0 text-foreground" />
}

function portalLabelKey(portal: BotMentionPortalId): string {
  if (portal === 'bot') return 'chat.mentionPopup.capabilityBot'
  if (portal === 'memory') return 'chat.mentionPopup.capabilityMemory'
  return 'chat.mentionPopup.capabilityProject'
}

function portalEmptyKey(portal: BotMentionPortalId): string {
  if (portal === 'bot') return 'chat.mentionPopup.emptyBots'
  if (portal === 'memory') return 'chat.mentionPopup.emptyMemory'
  return 'chat.mentionPopup.emptyProjects'
}

function portalSelectHintKey(portal: BotMentionPortalId): string {
  if (portal === 'bot') return 'chat.mentionPopup.hintSelectBot'
  if (portal === 'memory') return 'chat.mentionPopup.hintSelectMemory'
  return 'chat.mentionPopup.hintSelectProject'
}

export function BotMentionFooter({ parsed }: { parsed: ParsedBotMentionQuery }) {
  const { t } = useTranslation()
  return (
    <>
      <Kbd>↵</Kbd> {t(portalSelectHintKey(parsed.portal))}
      <span className="mx-1.5">&middot;</span>
      {parsed.query ? (
        <>
          <Kbd>↑↓</Kbd> {t('chat.mentionPopup.hintNavigate')}
        </>
      ) : (
        t('chat.mentionPopup.hintTypeEnvironment')
      )}
      <span className="mx-1.5">&middot;</span>
      <Kbd>esc</Kbd> {t('chat.mentionPopup.hintClose')}
    </>
  )
}

export function BotMentionHeader({
  parsed,
  onNavigate,
}: {
  parsed: ParsedBotMentionQuery
  onNavigate: (prefix: string) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex min-w-0 items-center gap-1.5 border-b border-border/50 px-2 py-1.5 text-xs">
      {portalIcon(parsed.portal)}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-0.5 text-muted-foreground">
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onNavigate(`${parsed.portal} `)}
          className="shrink-0 font-medium text-foreground hover:underline"
        >
          {t(portalLabelKey(parsed.portal))}
        </button>
        {parsed.query ? (
          <>
            <span className="shrink-0 text-muted-foreground/50">/</span>
            <span className="min-w-0 max-w-48 truncate text-muted-foreground" title={parsed.query}>
              “{parsed.query}”
            </span>
          </>
        ) : null}
      </div>
    </div>
  )
}

export function BotMentionEmpty({ portal }: { portal: BotMentionPortalId }) {
  const { t } = useTranslation()
  return (
    <div className="px-2 py-3 text-xs text-muted-foreground">
      <div className="font-medium text-foreground/80">
        {t(portalEmptyKey(portal))}
      </div>
    </div>
  )
}

function HighlightedHandle({ keyword, indices }: { keyword: string; indices: number[] }) {
  const shifted = indices.length > 0 ? [0, ...indices.map((i) => i + 1)] : indices
  return <HighlightedText text={`@${keyword}`} indices={shifted} className="truncate" />
}

export function BotMentionRow({
  item,
  selected,
  setItemRef,
  onHover,
  onSelect,
  optionRole = false,
}: {
  item: BotMentionFlatItem
  selected: boolean
  setItemRef: (el: HTMLButtonElement | null) => void
  onHover: () => void
  onSelect: () => void
  optionRole?: boolean
}) {
  const { t } = useTranslation()
  const rowClass = mentionRowClass(selected)
  const roleProps = optionRole ? { role: 'option' as const, 'aria-selected': selected } : {}

  if (item.kind === 'bot-portal') {
    return (
      <button
        ref={setItemRef}
        type="button"
        {...roleProps}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onSelect}
        onMouseEnter={onHover}
        className={rowClass}
      >
        {portalIcon(item.portal)}
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">
            <HighlightedText text={item.displayName} indices={item.matchIndices} />
          </span>
          <span className="ml-1.5 text-xs font-normal text-muted-foreground">
            @<HighlightedText text={item.portal} indices={item.keywordMatchIndices} />
          </span>
        </span>
        <span className="shrink-0 text-2xs text-muted-foreground">
          <Kbd>tab</Kbd>
        </span>
      </button>
    )
  }

  if (item.kind === 'bot-ref') {
    return (
      <button
        ref={setItemRef}
        type="button"
        {...roleProps}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onSelect}
        onMouseEnter={onHover}
        className={cn(rowClass, STACKED_ROW_CLASS)}
      >
        {item.everyone
          ? <RoomMentionAllIcon className={STACKED_ICON_CLASS} />
          : <BotMascotAvatar bot={{ name: item.name, avatar: item.avatar, isMain: item.isMain }} state={item.offline ? 'paused' : undefined} size="xs" interactive={false} className={STACKED_ICON_CLASS} />}
        <span className={STACKED_BODY_CLASS}>
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate font-medium">
              <HighlightedText text={item.name} indices={item.matchIndices} />
            </span>
            {item.slug && (
              <span className="shrink-0 text-xs font-normal text-muted-foreground">
                <HighlightedHandle keyword={item.slug} indices={item.keywordMatchIndices ?? []} />
              </span>
            )}
            {item.offline && <BotOfflineBadge label={t('rooms.offline')} />}
          </span>
          {/* Still selectable: the message is recorded and the bot reads it once it is back. */}
          {item.offline && (
            <span className={STACKED_DETAIL_CLASS} data-bot-mention-offline="">{t('rooms.offlineHint')}</span>
          )}
        </span>
      </button>
    )
  }

  if (item.kind === 'bot-memory') {
    return (
      <button
        ref={setItemRef}
        type="button"
        {...roleProps}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onSelect}
        onMouseEnter={onHover}
        className={cn(rowClass, STACKED_ROW_CLASS)}
      >
        <BookOpen className={cn('size-3.5 shrink-0 text-muted-foreground', STACKED_ICON_CLASS)} />
        <span className={STACKED_BODY_CLASS}>
          <span className="truncate font-medium">
            <HighlightedText text={item.path} indices={item.matchIndices} />
          </span>
          {item.description && (
            <span className={STACKED_DETAIL_CLASS}>{item.description}</span>
          )}
        </span>
      </button>
    )
  }

  return (
    <button
      ref={setItemRef}
      type="button"
      {...roleProps}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onSelect}
      onMouseEnter={onHover}
      className={cn(rowClass, STACKED_ROW_CLASS)}
    >
      <FolderGit2 className={cn('size-3.5 shrink-0 text-muted-foreground', STACKED_ICON_CLASS)} />
      <span className={STACKED_BODY_CLASS}>
        <span className="truncate font-medium">
          <HighlightedText text={item.name} indices={item.matchIndices} />
        </span>
        <span className={STACKED_DETAIL_CLASS}>{item.path}</span>
      </span>
    </button>
  )
}
