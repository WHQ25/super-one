import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '@superone/ui/lib/utils'

export interface ComposerBoxProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  constrainWidth?: boolean
  children: ReactNode
}

export function ComposerBox({
  constrainWidth = false,
  className,
  children,
  ...rest
}: ComposerBoxProps) {
  const box = (
    <div
      className={cn('relative mx-3 mb-1 rounded-xl border border-border px-3 py-2', className)}
      {...rest}
    >
      {children}
    </div>
  )

  if (!constrainWidth) return box

  return <div className="mx-auto w-full min-w-0 max-w-3xl">{box}</div>
}
