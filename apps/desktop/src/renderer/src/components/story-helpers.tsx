import type { ReactNode } from 'react'
import type { Decorator } from '@storybook/react-vite'

/** A titled group in a gallery story. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>
      <div className="space-y-1">{children}</div>
    </section>
  )
}

/** A caption explaining what a gallery story shows. */
export function Note({ children }: { children: ReactNode }) {
  return <p className="text-xs leading-relaxed text-muted-foreground">{children}</p>
}

/** Bordered popover surface for menu content rendered outside its popover. */
export function PopoverFrame({ width, children }: { width: number; children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-lg border bg-popover text-popover-foreground" style={{ width }}>
      {children}
    </div>
  )
}

/** Decorator that renders the story at a fixed width. */
export const withWidth = (width: number): Decorator => (Story) => (
  <div style={{ width }}>
    <Story />
  </div>
)
