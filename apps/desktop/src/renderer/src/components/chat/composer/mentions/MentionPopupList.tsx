import { Fragment, useEffect, useMemo, type ReactNode, type RefObject } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { MentionKind } from '@/stores/chat'
import { PopupSectionHeader, type PopupGroup } from '../popup-groups'
import { flatItemKey, type FlatItem } from './mention-popup-types'
import { MentionPopupRow } from './MentionPopupRow'

const VIRTUALIZE_THRESHOLD = 40

type VirtualEntry =
  | { kind: 'header'; key: string; label: string; count: number }
  | { kind: 'item'; key: string; item: FlatItem; index: number }
  | { kind: 'mcp-status'; key: string }

interface MentionPopupListProps {
  mentionGroups: readonly PopupGroup<FlatItem>[]
  totalItemCount: number
  selectedIndex: number
  selectionSourceRef: RefObject<'keyboard' | 'pointer'>
  isLocal: boolean
  isRoomMode: boolean
  mcpStatus: ReactNode
  fileGroupIndex: number
  groupLabel: (key: string) => string
  gitRecheck: () => void
  gitRechecking: boolean
  scrollRef: RefObject<HTMLDivElement | null>
  itemRefs: RefObject<Map<number, HTMLButtonElement>>
  onRegisterRef: (index: number, el: HTMLButtonElement | null) => void
  onHoverIndex: (index: number) => void
  onSelectItem: (item: FlatItem, action: 'navigate' | 'select') => void
  onSelectRaw: (value: string, action: 'navigate' | 'select', kind?: MentionKind, displayName?: string) => void
}

function VirtualizedMentionRows({
  entries,
  selectedEntryIndex,
  selectionSourceRef,
  isLocal,
  isRoomMode,
  mcpStatus,
  gitRecheck,
  gitRechecking,
  scrollRef,
  onRegisterRef,
  onHoverIndex,
  onSelectItem,
  onSelectRaw,
  selectedIndex,
}: {
  entries: readonly VirtualEntry[]
  selectedEntryIndex: number
  selectionSourceRef: RefObject<'keyboard' | 'pointer'>
  isLocal: boolean
  isRoomMode: boolean
  mcpStatus: ReactNode
  gitRecheck: () => void
  gitRechecking: boolean
  scrollRef: RefObject<HTMLDivElement | null>
  onRegisterRef: (index: number, el: HTMLButtonElement | null) => void
  onHoverIndex: (index: number) => void
  onSelectItem: (item: FlatItem, action: 'navigate' | 'select') => void
  onSelectRaw: (value: string, action: 'navigate' | 'select', kind?: MentionKind, displayName?: string) => void
  selectedIndex: number
}) {
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns a mutable instance the compiler cannot memoize; this list stays uncompiled
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (entries[i]?.kind === 'header' ? 24 : 28),
    overscan: 8,
    initialRect: { width: 320, height: 288 },
  })

  useEffect(() => {
    if (selectionSourceRef.current !== 'keyboard') return
    if (selectedEntryIndex < 0) return
    virtualizer.scrollToIndex(selectedEntryIndex, { align: 'auto' })
  }, [selectedEntryIndex, selectionSourceRef, virtualizer])

  const virtualItems = virtualizer.getVirtualItems()
  return (
    <div style={{ height: virtualizer.getTotalSize(), position: 'relative', width: '100%' }}>
      {virtualItems.map((vItem) => {
        const entry = entries[vItem.index]!
        return (
          <div
            key={entry.key}
            data-index={vItem.index}
            ref={virtualizer.measureElement}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${vItem.start}px)`,
            }}
          >
            {entry.kind === 'header' ? (
              <PopupSectionHeader label={entry.label} count={entry.count} />
            ) : entry.kind === 'mcp-status' ? (
              mcpStatus
            ) : (
              <MentionPopupRow
                item={entry.item}
                index={entry.index}
                selected={entry.index === selectedIndex}
                isLocal={isLocal}
                isRoomMode={isRoomMode}
                gitRecheck={gitRecheck}
                gitRechecking={gitRechecking}
                onRegisterRef={onRegisterRef}
                onHoverIndex={onHoverIndex}
                onSelectItem={onSelectItem}
                onSelectRaw={onSelectRaw}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

export function MentionPopupList({
  mentionGroups,
  totalItemCount,
  selectedIndex,
  selectionSourceRef,
  isLocal,
  isRoomMode,
  mcpStatus,
  fileGroupIndex,
  groupLabel,
  gitRecheck,
  gitRechecking,
  scrollRef,
  itemRefs,
  onRegisterRef,
  onHoverIndex,
  onSelectItem,
  onSelectRaw,
}: MentionPopupListProps) {
  const shouldVirtualize = totalItemCount > VIRTUALIZE_THRESHOLD

  useEffect(() => {
    if (shouldVirtualize) return
    if (selectionSourceRef.current !== 'keyboard') return
    if (selectedIndex >= 0) {
      itemRefs.current.get(selectedIndex)?.scrollIntoView({ block: 'nearest' })
    }
  }, [selectedIndex, shouldVirtualize, selectionSourceRef, itemRefs])

  const virtualData = useMemo(() => {
    if (!shouldVirtualize) return null
    const entries: VirtualEntry[] = []
    const itemToEntryIndex = new Map<number, number>()
    mentionGroups.forEach((group, groupIndex) => {
      if (groupIndex === fileGroupIndex && mcpStatus) {
        entries.push({ kind: 'mcp-status', key: '__mcp-status__' })
      }
      entries.push({
        kind: 'header',
        key: `hdr:${group.key}`,
        label: groupLabel(group.key),
        count: group.items.length,
      })
      group.items.forEach((item, j) => {
        const idx = group.startIndex + j
        itemToEntryIndex.set(idx, entries.length)
        entries.push({
          kind: 'item',
          key: flatItemKey(item),
          item,
          index: idx,
        })
      })
    })
    if (fileGroupIndex < 0 && mcpStatus) {
      entries.push({ kind: 'mcp-status', key: '__mcp-status__' })
    }
    return { entries, itemToEntryIndex }
  }, [shouldVirtualize, mentionGroups, fileGroupIndex, mcpStatus, groupLabel])

  if (shouldVirtualize && virtualData) {
    return (
      <VirtualizedMentionRows
        entries={virtualData.entries}
        selectedEntryIndex={virtualData.itemToEntryIndex.get(selectedIndex) ?? -1}
        selectionSourceRef={selectionSourceRef}
        isLocal={isLocal}
        isRoomMode={isRoomMode}
        mcpStatus={mcpStatus}
        gitRecheck={gitRecheck}
        gitRechecking={gitRechecking}
        scrollRef={scrollRef}
        onRegisterRef={onRegisterRef}
        onHoverIndex={onHoverIndex}
        onSelectItem={onSelectItem}
        onSelectRaw={onSelectRaw}
        selectedIndex={selectedIndex}
      />
    )
  }

  return (
    <>
      {mentionGroups.map((group, index) => (
        <Fragment key={group.key}>
          {index === fileGroupIndex ? mcpStatus : null}
          <div>
            <PopupSectionHeader label={groupLabel(group.key)} count={group.items.length} />
            {group.items.map((item, j) => {
              const itemIndex = group.startIndex + j
              return (
                <MentionPopupRow
                  key={flatItemKey(item)}
                  item={item}
                  index={itemIndex}
                  selected={itemIndex === selectedIndex}
                  isLocal={isLocal}
                  isRoomMode={isRoomMode}
                  gitRecheck={gitRecheck}
                  gitRechecking={gitRechecking}
                  onRegisterRef={onRegisterRef}
                  onHoverIndex={onHoverIndex}
                  onSelectItem={onSelectItem}
                  onSelectRaw={onSelectRaw}
                />
              )
            })}
          </div>
        </Fragment>
      ))}
      {fileGroupIndex < 0 ? mcpStatus : null}
    </>
  )
}
