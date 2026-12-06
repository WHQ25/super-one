import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Search, Star, User } from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'
import { HighlightedText } from '@superone/ui/components/ui/highlighted-text'
import { formatStarCount } from '@/lib/format-star-count'

export interface AddProjectListItem {
  key: string
  icon: ReactNode
  label: string
  matchIndices?: number[]
  hint?: string
  wrapLabel?: boolean
  subtitle?: string
  stars?: number | null
  largeIcon?: boolean
  prominent?: boolean
}

export interface AddProjectListSection {
  key: string
  label: string
  items: AddProjectListItem[]
  searching?: boolean
  icon?: 'search' | 'user'
  headerAction?: ReactNode
}

function SearchingEllipsis() {
  const [dots, setDots] = useState(1)
  useEffect(() => {
    const id = window.setInterval(() => {
      setDots((n) => (n % 3) + 1)
    }, 400)
    return () => window.clearInterval(id)
  }, [])
  return <span aria-hidden>{'.'.repeat(dots)}</span>
}

function AddProjectSectionHeader({ section }: { section: AddProjectListSection }) {
  const Icon = section.icon === 'search' ? Search : section.icon === 'user' ? User : null
  return (
    <div
      onMouseDown={(e) => e.preventDefault()}
      className="flex select-none items-center justify-between px-2.5 pt-1 pb-1 text-[11px] font-medium text-muted-foreground"
    >
      <span className="flex items-center gap-1.5">
        {Icon ? <Icon className="size-3 shrink-0" aria-hidden /> : null}
        <span>
          {section.label}
          {section.searching ? <SearchingEllipsis /> : null}
        </span>
        {section.searching ? null : (
          <span className="text-muted-foreground/55 tabular-nums">· {section.items.length}</span>
        )}
      </span>
      {section.headerAction ? <span className="shrink-0">{section.headerAction}</span> : null}
    </div>
  )
}

interface AddProjectListProps {
  sections: AddProjectListSection[]
  selectedIndex: number
  onActivate: (index: number) => void
  onHover: (index: number) => void
}

export function AddProjectList({
  sections,
  selectedIndex,
  onActivate,
  onHover,
}: AddProjectListProps) {
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map())

  const flatCount = sections.reduce((n, s) => n + s.items.length, 0)

  useEffect(() => {
    itemRefs.current.get(selectedIndex)?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex, flatCount])

  // Flat index of each section's first item.
  const sectionStarts: number[] = []
  let offset = 0
  for (const section of sections) {
    sectionStarts.push(offset)
    offset += section.items.length
  }
  return (
    <div className="space-y-3">
      {sections.map((section, sectionIndex) => {
        const start = sectionStarts[sectionIndex]!
        return (
          <div key={section.key} className="space-y-0.5">
            <AddProjectSectionHeader section={section} />
            {section.items.map((item, localIndex) => {
              const index = start + localIndex
              const selected = index === selectedIndex
              return (
                <button
                  key={item.key}
                  ref={(el) => {
                    if (el) itemRefs.current.set(index, el)
                    else itemRefs.current.delete(index)
                  }}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onActivate(index)}
                  onMouseEnter={() => onHover(index)}
                  className={cn(
                    'group flex w-full min-w-0 gap-2.5 overflow-hidden rounded-lg px-2.5 py-2 text-left transition-colors',
                    item.wrapLabel ? 'items-start' : 'items-center',
                    selected
                      ? 'bg-muted/55 text-foreground dark:bg-accent dark:text-accent-foreground'
                      : 'text-foreground hover:bg-muted/30 dark:hover:bg-accent/45',
                  )}
                >
                  <span
                    className={cn(
                      'flex shrink-0 items-center justify-center overflow-hidden rounded-md border transition-colors',
                      item.largeIcon
                        ? 'size-7 border-border/55 bg-background/85 dark:border-transparent dark:bg-muted/70'
                        : cn(
                            'size-7',
                            selected
                              ? 'border-border/70 bg-popover text-foreground shadow-2xs dark:border-transparent dark:bg-background/70 dark:shadow-none'
                              : 'border-border/55 bg-background/85 text-muted-foreground dark:border-transparent dark:bg-muted/70',
                          ),
                      item.wrapLabel && 'mt-0.5',
                    )}
                  >
                    {item.icon}
                  </span>
                  {item.wrapLabel ? (
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="font-mono text-[13px] font-medium break-all whitespace-normal">
                        {item.label}
                      </span>
                      {item.hint ? (
                        <span className="text-xs text-muted-foreground">{item.hint}</span>
                      ) : null}
                    </span>
                  ) : item.subtitle != null || item.stars != null ? (
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 truncate text-[13px] font-medium">
                          {item.matchIndices && item.matchIndices.length > 0 ? (
                            <HighlightedText text={item.label} indices={item.matchIndices} />
                          ) : (
                            item.label
                          )}
                        </span>
                        {item.stars != null ? (
                          <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-[11px] tabular-nums text-muted-foreground">
                            <Star className="size-3 shrink-0" aria-hidden />
                            {formatStarCount(item.stars)}
                          </span>
                        ) : null}
                      </span>
                      {item.subtitle ? (
                        <span className="truncate text-xs text-muted-foreground">
                          {item.subtitle}
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                        {item.matchIndices && item.matchIndices.length > 0 ? (
                          <HighlightedText text={item.label} indices={item.matchIndices} />
                        ) : (
                          item.label
                        )}
                      </span>
                      {item.hint && (
                        <span className="max-w-48 shrink-0 truncate text-right text-[11px] text-muted-foreground">
                          {item.hint}
                        </span>
                      )}
                    </>
                  )}
                </button>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}
