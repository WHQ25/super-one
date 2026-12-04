import { memo, useCallback } from 'react'
import {
  BarChart3,
  Bot,
  Brain,
  Code2,
  CornerDownLeft,
  Cpu,
  Globe,
  HardDrive,
  LayoutGrid,
  MessageSquare,
  MessageSquareText,
  MessagesSquare,
  MousePointer2,
  Paintbrush,
  Settings,
  Smartphone,
  SquareTerminal,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { FileIcon, FolderIcon } from '@superone/ui/components/icons/file-icon'
import { HighlightedText } from '@superone/ui/components/ui/highlighted-text'
import { BotMascotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'
import { formatCompactAge } from '@superone/shared/relative-time'
import { cn } from '@superone/ui/lib/utils'
import type { GlobalSearchResultItem, SettingsIconKey } from '@/lib/global-search/types'

const SETTINGS_ICONS: Record<SettingsIconKey, typeof Settings> = {
  general: Settings,
  appearance: Paintbrush,
  storage: HardDrive,
  usage: BarChart3,
  providers: Brain,
  harnesses: Cpu,
  bots: Bot,
  browser: Globe,
  'computer-use': MousePointer2,
  terminal: SquareTerminal,
  editor: Code2,
  apps: LayoutGrid,
  remote: Smartphone,
}

function findSubstringIndices(text: string, firstTermLower: string): number[] {
  if (!firstTermLower) return []
  const idx = text.toLowerCase().indexOf(firstTermLower)
  if (idx === -1) return []
  return Array.from({ length: firstTermLower.length }, (_, offset) => idx + offset)
}

export interface GlobalSearchResultRowProps {
  item: GlobalSearchResultItem
  index: number
  highlightTerm: string
  selected: boolean
  showEnvironment: boolean
  onSelectItem: (item: GlobalSearchResultItem) => void
  onHoverIndex: (index: number) => void
  onRowRef: (index: number, el: HTMLButtonElement | null) => void
}

export const GlobalSearchResultRow = memo(function GlobalSearchResultRow({
  item,
  index,
  highlightTerm,
  selected,
  showEnvironment,
  onSelectItem,
  onHoverIndex,
  onRowRef,
}: GlobalSearchResultRowProps) {
  const { i18n } = useTranslation()

  const handleClick = useCallback(() => {
    onSelectItem(item)
  }, [onSelectItem, item])

  const handleMouseEnter = useCallback(() => {
    onHoverIndex(index)
  }, [onHoverIndex, index])

  const handleRef = useCallback((el: HTMLButtonElement | null) => {
    onRowRef(index, el)
  }, [onRowRef, index])

  const handleMouseDown = useCallback((event: React.MouseEvent) => {
    event.preventDefault()
  }, [])

  const baseClass = cn(
    'group flex w-full min-w-0 items-center gap-2.5 overflow-hidden rounded-lg px-2.5 py-2 text-left transition-colors',
    selected
      ? 'bg-muted/55 text-foreground dark:bg-accent dark:text-accent-foreground'
      : 'text-foreground hover:bg-muted/30 dark:hover:bg-accent/45',
  )

  const iconBoxClass = cn(
    'flex size-7 shrink-0 items-center justify-center rounded-md border transition-colors',
    selected
      ? 'border-border/70 bg-popover text-foreground shadow-2xs dark:border-transparent dark:bg-background/70 dark:shadow-none'
      : 'border-border/55 bg-background/85 text-muted-foreground dark:border-transparent dark:bg-muted/70',
  )

  const enterCue = selected ? (
    <CornerDownLeft className="ml-1 size-3.5 shrink-0 text-muted-foreground/70" aria-hidden />
  ) : null

  if (item.kind === 'setting') {
    const Icon = SETTINGS_ICONS[item.iconKey] ?? Settings
    return (
      <button
        ref={handleRef}
        type="button"
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onMouseEnter={handleMouseEnter}
        className={baseClass}
      >
        <span className={iconBoxClass}>
          <Icon className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            {item.parentLabel && (
              <>
                <span className="shrink-0 truncate text-xs text-muted-foreground">{item.parentLabel}</span>
                <span className="shrink-0 text-xs text-muted-foreground/45">/</span>
              </>
            )}
            <HighlightedText
              text={item.title}
              indices={findSubstringIndices(item.title, highlightTerm)}
              highlightClassName="font-semibold text-primary"
              className="min-w-0 truncate text-[13px] font-medium"
            />
          </div>
          {item.description && (
            <HighlightedText
              text={item.description}
              indices={findSubstringIndices(item.description, highlightTerm)}
              highlightClassName="font-semibold text-primary"
              className="mt-0.5 block truncate text-xs text-muted-foreground"
            />
          )}
        </div>
        {enterCue}
      </button>
    )
  }

  if (item.kind === 'session-title') {
    const age = formatCompactAge(item.lastActiveAt, { locale: i18n.language })
    return (
      <button
        ref={handleRef}
        type="button"
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onMouseEnter={handleMouseEnter}
        className={baseClass}
      >
        <span className={iconBoxClass}>
          <MessageSquare className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <HighlightedText
              text={item.title}
              indices={findSubstringIndices(item.title, highlightTerm)}
              highlightClassName="font-semibold text-primary"
              className="min-w-0 flex-1 truncate text-[13px] font-medium"
            />
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="truncate">{item.folderName}</span>
            {showEnvironment && (
              <>
                <span className="shrink-0 opacity-45">·</span>
                <span className="shrink-0">{item.environmentLabel}</span>
              </>
            )}
          </div>
        </div>
        {age && <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{age}</span>}
        {enterCue}
      </button>
    )
  }

  if (item.kind === 'session-content') {
    const age = formatCompactAge(item.createdAt, { locale: i18n.language })
    return (
      <button
        ref={handleRef}
        type="button"
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onMouseEnter={handleMouseEnter}
        className={cn(baseClass, 'items-start')}
      >
        <span className={cn(iconBoxClass, 'mt-0.5')}>
          <MessageSquareText className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <span className="min-w-0 truncate text-xs font-medium">{item.title}</span>
            <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="max-w-28 truncate">{item.folderName}</span>
              {showEnvironment && <span className="shrink-0">· {item.environmentLabel}</span>}
              {age && <span className="shrink-0 tabular-nums">· {age}</span>}
            </span>
          </div>
          <HighlightedText
            text={item.snippet}
            indices={findSubstringIndices(item.snippet, highlightTerm)}
            highlightClassName="font-semibold text-primary"
            className="mt-0.5 block line-clamp-2 break-words text-xs leading-4 text-muted-foreground"
          />
        </div>
        {selected && (
          <CornerDownLeft className="mt-1 ml-1 size-3.5 shrink-0 text-muted-foreground/70" aria-hidden />
        )}
      </button>
    )
  }

  if (item.kind === 'file') {
    return (
      <button
        ref={handleRef}
        type="button"
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onMouseEnter={handleMouseEnter}
        className={baseClass}
      >
        <span className={iconBoxClass}>
          {item.isDirectory
            ? <FolderIcon name={item.name} size={15} />
            : <FileIcon name={item.name} size={15} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-2">
            <HighlightedText
              text={item.name}
              indices={item.matchIndices}
              highlightClassName="font-semibold text-primary"
              className="shrink-0 truncate text-[13px] font-medium"
            />
            {item.parentDir && (
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground/80">
                {item.parentDir}
              </span>
            )}
          </div>
        </div>
        <span className="max-w-36 shrink-0 truncate rounded border border-border/55 bg-background/85 px-1.5 py-0.5 text-[10px] text-muted-foreground dark:border-transparent dark:bg-muted/60">
          {showEnvironment ? `${item.projectName} · ${item.environmentLabel}` : item.projectName}
        </span>
        {enterCue}
      </button>
    )
  }

  if (item.kind === 'bot') {
    return (
      <button
        ref={handleRef}
        type="button"
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onMouseEnter={handleMouseEnter}
        className={baseClass}
      >
        <BotMascotAvatar
          bot={{ name: item.name, avatar: item.avatar, isMain: item.isMain }}
          size="md"
          state={item.state}
          className="size-7 shrink-0 rounded-md"
        />
        <div className="min-w-0 flex-1">
          <HighlightedText
            text={item.name}
            indices={findSubstringIndices(item.name, highlightTerm)}
            highlightClassName="font-semibold text-primary"
            className="block truncate text-[13px] font-medium"
          />
          {item.description && (
            <span className="block truncate text-xs text-muted-foreground">{item.description}</span>
          )}
        </div>
        {enterCue}
      </button>
    )
  }

  if (item.kind === 'bot-room') {
    return (
      <button
        ref={handleRef}
        type="button"
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onMouseEnter={handleMouseEnter}
        className={baseClass}
      >
        <span className={iconBoxClass}>
          <MessagesSquare className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <HighlightedText
            text={item.name}
            indices={findSubstringIndices(item.name, highlightTerm)}
            highlightClassName="font-semibold text-primary"
            className="block truncate text-[13px] font-medium"
          />
          {item.memberNames.length > 0 && (
            <span className="block truncate text-xs text-muted-foreground">
              {item.memberNames.join(', ')}
            </span>
          )}
        </div>
        {enterCue}
      </button>
    )
  }

  const age = formatCompactAge(item.createdAt, { locale: i18n.language })
  const title = item.targetKind === 'room' ? (item.roomName ?? '') : (item.botName ?? '')
  return (
    <button
      ref={handleRef}
      type="button"
      onMouseDown={handleMouseDown}
      onClick={handleClick}
      onMouseEnter={handleMouseEnter}
      className={cn(baseClass, 'items-start')}
    >
      {item.targetKind === 'room' ? (
        <span className={cn(iconBoxClass, 'mt-0.5')}>
          <MessagesSquare className="size-3.5" />
        </span>
      ) : (
        <BotMascotAvatar
          bot={{ name: title, avatar: item.botAvatar, isMain: item.botIsMain }}
          size="md"
          state={item.botState}
          className="mt-0.5 size-7 shrink-0 rounded-md"
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span className="truncate text-xs font-medium">{title}</span>
          {age && <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{age}</span>}
        </div>
        <HighlightedText
          text={item.snippet}
          indices={findSubstringIndices(item.snippet, highlightTerm)}
          highlightClassName="font-semibold text-primary"
          className="mt-0.5 block line-clamp-2 break-words text-xs leading-4 text-muted-foreground"
        />
      </div>
      {selected && (
        <CornerDownLeft className="mt-1 ml-1 size-3.5 shrink-0 text-muted-foreground/70" aria-hidden />
      )}
    </button>
  )
})
