import { memo, useCallback } from 'react'
import { AppWindow, Bot, Folder, Globe, Laptop, LayoutDashboard, MessageSquare, Monitor, MousePointer2, Server } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { FileIcon } from '@superone/ui/components/icons/file-icon'
import { cn } from '@superone/ui/lib/utils'
import { Kbd } from '@superone/ui/components/ui/kbd'
import { HighlightedText } from '@superone/ui/components/ui/highlighted-text'
import { resolveSessionIconFromBrandKey } from '@superone/ui/components/harness/resolve-session-icon'
import { formatCompactAge } from '@superone/shared/relative-time'
import type { BuiltinCapabilityId } from '@superone/shared/capability-prompt-tags'
import { ENVIRONMENT_MENTION_KEYWORD } from '@superone/shared/environment-mention'
import { AGENT_ENVIRONMENT_MENTION_KEYWORD } from '@superone/shared/agent-environment-mention'
import type { MentionKind } from '@/stores/chat'
import { useAppIcon } from '@/hooks/use-app-icon'
import { isBotMentionFlatItem } from '@/components/bots/bot-mentions'
import { BotMentionRow } from '@/components/bots/BotMentionRows'
import { GitKindRow, GitPortalRow, GitRefRow } from './GitMentionRows'
import { McpMentionRow } from './McpMentionRows'
import { SESSION_MENTION_KEYWORD } from './session-mention-query'
import { SESSION_META_CLASS, STACKED_BODY_CLASS, STACKED_DETAIL_CLASS, STACKED_ICON_CLASS, STACKED_ROW_CLASS, mentionRowClass } from './mention-row-layout'
import { agentProfileSelection, type FlatItem, type SessionPortalId } from './mention-popup-types'
import { ResolvedIcon } from '../resolved-icon'

function HighlightedPath({ path, indices }: { path: string; indices: number[] }) {
  return <HighlightedText text={path} indices={indices} className="truncate" />
}

function HighlightedHandle({ keyword, indices }: { keyword: string; indices: number[] }) {
  const shifted = indices.length > 0 ? [0, ...indices.map((i) => i + 1)] : indices
  return <HighlightedText text={`@${keyword}`} indices={shifted} className="truncate" />
}

function capabilityIcon(id: BuiltinCapabilityId | SessionPortalId, disabled?: boolean) {
  const muted = disabled ? 'text-muted-foreground' : undefined
  if (id === SESSION_MENTION_KEYWORD) {
    return <MessageSquare className={cn('size-3.5 shrink-0', muted ?? 'text-foreground')} />
  }
  if (id === 'computer') {
    return <MousePointer2 className={cn('size-3.5 shrink-0', muted ?? 'text-emerald-600 dark:text-emerald-400')} />
  }
  if (id === 'widget') {
    return <LayoutDashboard className={cn('size-3.5 shrink-0', muted ?? 'text-amber-600 dark:text-amber-400')} />
  }
  return <Globe className={cn('size-3.5 shrink-0', muted ?? 'text-sky-600 dark:text-sky-400')} />
}

function MentionAppIcon({ uri, desktop }: { uri?: string; desktop?: boolean }) {
  return uri
    ? <img src={uri} alt="" draggable={false} className="size-3.5 shrink-0 rounded object-contain" />
    : desktop
      ? <MousePointer2 className="size-3.5 shrink-0 text-emerald-600" />
      : <AppWindow className="size-3.5 shrink-0" />
}

function DesktopMentionAppIcon({ uri, bundleId, isLocal }: { uri?: string; bundleId: string; isLocal: boolean }) {
  const resolved = useAppIcon(!uri && isLocal ? bundleId : null)
  return <MentionAppIcon uri={uri ?? resolved} desktop />
}

export interface MentionPopupRowProps {
  item: FlatItem
  index: number
  selected: boolean
  isLocal: boolean
  isRoomMode: boolean
  gitRecheck: () => void
  gitRechecking: boolean
  onRegisterRef: (index: number, el: HTMLButtonElement | null) => void
  onHoverIndex: (index: number) => void
  onSelectItem: (item: FlatItem, action: 'navigate' | 'select') => void
  onSelectRaw: (value: string, action: 'navigate' | 'select', kind?: MentionKind, displayName?: string) => void
}

const preventMouseDown = (e: React.MouseEvent) => e.preventDefault()

export const MentionPopupRow = memo(function MentionPopupRow({
  item,
  index,
  selected,
  isLocal,
  isRoomMode,
  gitRecheck,
  gitRechecking,
  onRegisterRef,
  onHoverIndex,
  onSelectItem,
  onSelectRaw,
}: MentionPopupRowProps) {
  const { t, i18n } = useTranslation()
  const refCb = useCallback((el: HTMLButtonElement | null) => {
    onRegisterRef(index, el)
  }, [index, onRegisterRef])
  const handleHover = useCallback(() => {
    onHoverIndex(index)
  }, [index, onHoverIndex])
  const handleNavigate = useCallback(() => {
    onSelectItem(item, 'navigate')
  }, [item, onSelectItem])
  const handleSelect = useCallback(() => {
    onSelectItem(item, 'select')
  }, [item, onSelectItem])

  const rowClass = mentionRowClass(selected)

  if (isBotMentionFlatItem(item)) {
    return (
      <BotMentionRow
        item={item}
        selected={selected}
        setItemRef={refCb}
        onHover={handleHover}
        onSelect={item.kind === 'bot-portal' ? handleNavigate : handleSelect}
        optionRole={isRoomMode}
      />
    )
  }
  if (item.kind === 'git-portal') {
    return (
      <GitPortalRow
        item={item}
        index={index}
        selected={selected}
        setItemRef={refCb}
        onHover={handleHover}
        onNavigate={handleNavigate}
        onRecheck={gitRecheck}
        rechecking={gitRechecking}
      />
    )
  }
  if (item.kind === 'git-kind') {
    return (
      <GitKindRow
        item={item}
        index={index}
        selected={selected}
        setItemRef={refCb}
        onHover={handleHover}
        onNavigate={handleNavigate}
      />
    )
  }
  if (item.kind === 'git-ref') {
    return (
      <GitRefRow
        item={item}
        index={index}
        selected={selected}
        setItemRef={refCb}
        onHover={handleHover}
        onSelect={handleSelect}
      />
    )
  }
  if (item.kind === 'mcp-resource') {
    return (
      <McpMentionRow
        entry={item}
        selected={selected}
        setItemRef={refCb}
        onHover={handleHover}
        onSelect={handleSelect}
      />
    )
  }
  if (item.kind === 'session-portal') {
    return (
      <button
        ref={refCb}
        type="button"
        onMouseDown={preventMouseDown}
        onClick={handleNavigate}
        onMouseEnter={handleHover}
        className={rowClass}
      >
        {capabilityIcon(SESSION_MENTION_KEYWORD)}
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">
            <HighlightedPath path={item.displayName} indices={item.matchIndices} />
          </span>
          <span className="ml-1.5 text-xs font-normal text-muted-foreground">
            <HighlightedHandle keyword={SESSION_MENTION_KEYWORD} indices={item.keywordMatchIndices} />
          </span>
        </span>
        <span className="shrink-0 text-2xs text-muted-foreground">
          <Kbd>tab</Kbd>
        </span>
      </button>
    )
  }
  if (item.kind === 'environment-portal') {
    return (
      <button
        ref={refCb}
        type="button"
        onMouseDown={preventMouseDown}
        onClick={handleNavigate}
        onMouseEnter={handleHover}
        className={rowClass}
      >
        <Server className="size-3.5 shrink-0 text-foreground" />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">
            <HighlightedPath path={item.displayName} indices={item.matchIndices} />
          </span>
          <span className="ml-1.5 text-xs font-normal text-muted-foreground">
            <HighlightedHandle keyword={ENVIRONMENT_MENTION_KEYWORD} indices={item.keywordMatchIndices} />
          </span>
        </span>
        <span className="shrink-0 text-2xs text-muted-foreground">
          <Kbd>tab</Kbd>
        </span>
      </button>
    )
  }
  if (item.kind === 'agent-environment-portal') {
    return (
      <button
        ref={refCb}
        type="button"
        onMouseDown={preventMouseDown}
        onClick={handleNavigate}
        onMouseEnter={handleHover}
        className={rowClass}
      >
        <Bot className="size-3.5 shrink-0 text-foreground" />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">
            <HighlightedPath path={item.displayName} indices={item.matchIndices} />
          </span>
          <span className="ml-1.5 text-xs font-normal text-muted-foreground">
            <HighlightedHandle keyword={AGENT_ENVIRONMENT_MENTION_KEYWORD} indices={item.keywordMatchIndices} />
          </span>
        </span>
        <span className="shrink-0 text-2xs text-muted-foreground">
          <Kbd>tab</Kbd>
        </span>
      </button>
    )
  }
  if (item.kind === 'agent-environment') {
    return (
      <button
        ref={refCb}
        type="button"
        onMouseDown={preventMouseDown}
        onClick={handleNavigate}
        onMouseEnter={handleHover}
        className={rowClass}
      >
        <Server className="size-3.5 shrink-0 text-foreground" />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">
            <HighlightedPath path={item.label} indices={item.matchIndices} />
          </span>
          <span className="ml-1.5 text-2xs font-normal text-muted-foreground">
            {t('chat.mentionPopup.agentEnvironmentCount', { count: item.agentCount })}
          </span>
        </span>
        <span className="shrink-0 text-2xs text-muted-foreground">
          <Kbd>tab</Kbd>
        </span>
      </button>
    )
  }
  if (item.kind === 'session-project') {
    return (
      <button
        ref={refCb}
        type="button"
        onMouseDown={preventMouseDown}
        onClick={handleNavigate}
        onMouseEnter={handleHover}
        className={rowClass}
      >
        <Folder className="size-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">
            <HighlightedPath path={item.label} indices={item.matchIndices} />
          </span>
          <span className="ml-1.5 text-2xs font-normal text-muted-foreground">{item.hint}</span>
        </span>
        <span className="shrink-0 text-2xs text-muted-foreground">
          <Kbd>tab</Kbd>
        </span>
      </button>
    )
  }
  if (item.kind === 'session') {
    const age = formatCompactAge(item.lastActiveAt, { locale: i18n.language })
    return (
      <button
        ref={refCb}
        type="button"
        onMouseDown={preventMouseDown}
        onClick={handleSelect}
        onMouseEnter={handleHover}
        className={cn(rowClass, STACKED_ROW_CLASS)}
      >
        <MessageSquare className={cn('size-3.5 shrink-0 text-foreground', STACKED_ICON_CLASS)} />
        <span className={STACKED_BODY_CLASS}>
          <span className="min-w-0 truncate font-medium @md:flex-1">
            <HighlightedPath path={item.title} indices={item.matchIndices} />
          </span>
          {item.projectLabel || age ? (
            <span className={cn(SESSION_META_CLASS, !item.projectLabel && '@md:shrink-0')}>
              {item.projectLabel ? (
                <span className={cn(STACKED_DETAIL_CLASS, !age && '@md:max-w-20 @md:shrink-0')}>
                  {item.projectLabel}
                </span>
              ) : null}
              {age ? <span className={cn(STACKED_DETAIL_CLASS, 'shrink-0')}>{age}</span> : null}
            </span>
          ) : null}
        </span>
      </button>
    )
  }
  if (item.kind === 'environment') {
    const roleLabel = item.role === 'local'
      ? t('chat.mentionPopup.environmentLocal')
      : item.role === 'remote-desktop'
        ? t('chat.mentionPopup.environmentRemoteDesktop')
        : t('chat.mentionPopup.environmentCliNode')
    const statusLabel = !item.status
      ? null
      : item.status === 'connected'
        ? t('chat.mentionPopup.environmentConnected')
        : item.status === 'connecting'
          ? t('chat.mentionPopup.environmentConnecting')
          : item.status === 'needs-upgrade'
            ? t('chat.mentionPopup.environmentNeedsUpgrade')
            : t('chat.mentionPopup.environmentOffline')
    const Icon = item.role === 'local' ? Laptop : item.role === 'remote-desktop' ? Monitor : Server
    return (
      <button
        ref={refCb}
        type="button"
        onMouseDown={preventMouseDown}
        onClick={handleSelect}
        onMouseEnter={handleHover}
        className={cn(rowClass, STACKED_ROW_CLASS)}
      >
        <Icon className={cn('size-3.5 shrink-0 text-foreground', STACKED_ICON_CLASS)} />
        <span className={STACKED_BODY_CLASS}>
          <span className="min-w-0 truncate font-medium @md:flex-1">
            <HighlightedPath path={item.label} indices={item.matchIndices} />
          </span>
          <span className={SESSION_META_CLASS}>
            <span className={STACKED_DETAIL_CLASS}>{statusLabel ? `${roleLabel} · ${statusLabel}` : roleLabel}</span>
          </span>
        </span>
      </button>
    )
  }
  if (item.kind === 'agent-profile') {
    const Icon = resolveSessionIconFromBrandKey(item.target.brandKey)
    return (
      <button
        ref={refCb}
        type="button"
        onMouseDown={preventMouseDown}
        onClick={() => {
          const { value, displayName } = agentProfileSelection(item)
          onSelectRaw(value, 'select', 'agent-profile', displayName)
        }}
        onMouseEnter={handleHover}
        className={rowClass}
      >
        {Icon ? (
          <span className="flex shrink-0">
            <ResolvedIcon icon={Icon} status="default" renderLevel="compact" />
          </span>
        ) : (
          <Bot className="size-3.5 shrink-0" />
        )}
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">
            <HighlightedPath path={item.target.displayName} indices={item.matchIndices} />
          </span>
          <span className="ml-1.5 text-xs font-normal text-muted-foreground">
            <HighlightedHandle keyword={item.target.slug} indices={item.keywordMatchIndices} />
          </span>
        </span>
        {item.environment ? (
          <span className="min-w-0 max-w-40 shrink truncate text-2xs text-muted-foreground" title={item.environment.label}>
            {item.environment.label}
          </span>
        ) : null}
      </button>
    )
  }
  if (item.kind === 'capability') {
    const disabled = !!item.disabled
    const pending = !!item.pending
    const disabledHint =
      item.id === 'computer'
        ? t('chat.mentionPopup.computerUseDisabledHint')
        : t('chat.mentionPopup.browserDisabledHint')
    return (
      <button
        ref={refCb}
        type="button"
        disabled={disabled}
        aria-busy={pending || undefined}
        onMouseDown={preventMouseDown}
        onClick={() => {
          if (disabled || pending) return
          onSelectRaw(item.id, 'select', item.id, item.displayName)
        }}
        onMouseEnter={handleHover}
        className={cn(
          rowClass,
          disabled && 'cursor-not-allowed opacity-55 hover:bg-transparent data-[disabled]:pointer-events-auto',
        )}
      >
        {capabilityIcon(item.id, disabled)}
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">
            <HighlightedPath path={item.displayName} indices={item.matchIndices} />
          </span>
          {disabled ? (
            <span className="mt-0.5 block truncate text-2xs font-normal text-muted-foreground">
              {disabledHint}
            </span>
          ) : (
            <span className="ml-1.5 text-xs font-normal text-muted-foreground">
              <HighlightedHandle keyword={item.id} indices={item.keywordMatchIndices} />
            </span>
          )}
        </span>
        {disabled && (
          <span className="shrink-0 rounded bg-muted px-1 py-px text-2xs text-muted-foreground">
            {t('chat.mentionPopup.disabled')}
          </span>
        )}
      </button>
    )
  }
  if (item.kind === 'desktop-app') {
    return (
      <button
        ref={refCb}
        onMouseDown={preventMouseDown}
        onClick={() => onSelectRaw(item.bundleId, 'select', 'desktop-app', item.displayName)}
        onMouseEnter={handleHover}
        className={rowClass}
      >
        <DesktopMentionAppIcon uri={item.iconDataUri} bundleId={item.bundleId} isLocal={isLocal} />
        <span className="min-w-0 flex-1 truncate font-medium">
          <HighlightedPath path={item.displayName} indices={item.matchIndices} />
        </span>
        <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-500/10 px-1 py-px text-2xs font-medium text-emerald-600 dark:text-emerald-400">
          <MousePointer2 className="size-2.5 shrink-0" />
          {t('chat.mentionPopup.capabilityComputer')}
        </span>
      </button>
    )
  }
  if (item.kind === 'miniapp') {
    return (
      <button
        ref={refCb}
        onMouseDown={preventMouseDown}
        onClick={() => onSelectRaw(item.appId, 'select', 'miniapp', item.displayName)}
        onMouseEnter={handleHover}
        className={rowClass}
      >
        <MentionAppIcon uri={item.iconDataUri} />
        <span className="min-w-0 truncate font-medium">
          <HighlightedPath path={item.displayName} indices={item.matchIndices} />
        </span>
      </button>
    )
  }
  if (item.kind === 'agent') {
    return (
      <button
        ref={refCb}
        onMouseDown={preventMouseDown}
        onClick={() => onSelectRaw(item.name, 'select')}
        onMouseEnter={handleHover}
        className={cn(rowClass, 'gap-1.5')}
      >
        <Bot className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">
          <HighlightedPath path={item.name} indices={item.matchIndices} />
        </span>
        <span className="shrink-0 rounded bg-muted/60 px-1 py-px text-xs text-muted-foreground">
          {item.model || 'inherit'}
        </span>
      </button>
    )
  }
  if (item.kind === 'file') {
    const fileName = item.displayPath.split('/').pop() || item.displayPath
    return (
      <button
        ref={refCb}
        onMouseDown={preventMouseDown}
        onClick={item.isDirectory ? handleNavigate : handleSelect}
        onMouseEnter={handleHover}
        className={rowClass}
      >
        {item.isDirectory ? (
          <Folder className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <FileIcon name={fileName} size={14} />
        )}
        <HighlightedPath path={item.displayPath} indices={item.matchIndices} />
      </button>
    )
  }
  return (
    <button
      ref={refCb}
      onMouseDown={preventMouseDown}
      onClick={item.entry.isDirectory ? handleNavigate : handleSelect}
      onMouseEnter={handleHover}
      className={rowClass}
    >
      {item.entry.isDirectory ? (
        <Folder className="size-3.5 shrink-0 text-muted-foreground" />
      ) : (
        <FileIcon name={item.entry.name} size={14} />
      )}
      <span className="truncate">{item.entry.name}</span>
    </button>
  )
})
