import type { CSSProperties, ReactNode } from 'react'
import { GripVertical } from 'lucide-react'
import { PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { cn } from '@superone/ui/lib/utils'

export function useVerticalSortSensors() {
  return useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
}

export function BotSortableRow({
  id,
  disabled = false,
  showHandle = false,
  handleLabel,
  defaultLabel,
  className,
  children,
  ...rest
}: {
  id: string
  disabled?: boolean
  showHandle?: boolean
  handleLabel: string
  defaultLabel?: string
  className?: string
  children: ReactNode
} & Record<`data-${string}`, string | undefined>) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: disabled || !showHandle,
  })
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform ? { ...transform, x: 0 } : null),
    transition,
  }
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        'relative flex items-center',
        isDragging && 'z-10 rounded-md bg-background/95 shadow-sm',
        className,
      )}
      {...rest}
    >
      {showHandle && (
        <button
          type="button"
          disabled={disabled}
          aria-label={handleLabel}
          title={defaultLabel ? `${defaultLabel} · ${handleLabel}` : handleLabel}
          className="flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground/60 transition-colors hover:bg-muted/60 hover:text-foreground active:cursor-grabbing disabled:cursor-default disabled:opacity-40"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="size-3.5" />
        </button>
      )}
      {children}
    </div>
  )
}
