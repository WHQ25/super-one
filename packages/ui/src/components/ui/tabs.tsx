import * as React from "react"
import { Tabs as TabsPrimitive } from "radix-ui"
import { motion } from "motion/react"

import { cn } from "../../lib/utils"

const TabsValueContext = React.createContext<string | undefined>(undefined)

function Tabs({ value, ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsValueContext.Provider value={value}>
      <TabsPrimitive.Root data-slot="tabs" value={value} {...props} />
    </TabsValueContext.Provider>
  )
}

function TabsList({
  className,
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List>) {
  const currentValue = React.useContext(TabsValueContext)
  const listRef = React.useRef<HTMLDivElement>(null)
  const [indicator, setIndicator] = React.useState<{
    left: number
    width: number
    top: number
    height: number
    /** Spring to the new tab; resizes and the first placement snap. */
    animate: boolean
  } | null>(null)

  const measure = React.useCallback((animate: boolean) => {
    const list = listRef.current
    if (!list) return
    // Prefer real tab triggers so nested controls (e.g. DropdownMenuTrigger
    // data-state open/closed) never pollute the sliding-pill geometry.
    const active =
      list.querySelector<HTMLElement>('[data-slot="tabs-trigger"][data-state="active"]')
      ?? list.querySelector<HTMLElement>(':scope > [data-state="active"]')
    if (active) {
      setIndicator((previous) => ({
        left: active.offsetLeft,
        width: active.offsetWidth,
        top: active.offsetTop,
        height: active.offsetHeight,
        animate: animate && previous !== null,
      }))
    }
  }, [])

  React.useLayoutEffect(() => {
    measure(true)
  }, [currentValue, measure])

  React.useEffect(() => {
    const list = listRef.current
    if (!list) return
    const ro = new ResizeObserver(() => {
      measure(false)
    })
    ro.observe(list)
    // Watch the active trigger so label swaps (Codex ↔ Grok Build) reflow
    // the pill without a tab-value change.
    const active =
      list.querySelector<HTMLElement>('[data-slot="tabs-trigger"][data-state="active"]')
      ?? list.querySelector<HTMLElement>(':scope > [data-state="active"]')
    if (active) ro.observe(active)
    return () => ro.disconnect()
  }, [currentValue, measure])

  return (
    <TabsPrimitive.List
      ref={listRef}
      data-slot="tabs-list"
      className={cn(
        "relative flex items-center rounded-md p-0.5",
        className
      )}
      {...props}
    >
      <div className="pointer-events-none absolute inset-x-0.5 inset-y-1 rounded-md bg-muted dark:bg-muted/50" />
      {indicator && (
        <motion.div
          className="absolute rounded-md border border-border bg-card shadow-sm"
          initial={false}
          animate={{
            left: indicator.left,
            width: indicator.width,
            top: indicator.top,
            height: indicator.height,
          }}
          transition={indicator.animate
            ? { type: "spring", bounce: 0.15, duration: 0.3 }
            : { duration: 0 }
          }
        />
      )}
      {children}
    </TabsPrimitive.List>
  )
}

function TabsTrigger({
  className,
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        "relative z-10 inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium transition-colors",
        "disabled:pointer-events-none disabled:opacity-50",
        "text-muted-foreground hover:text-foreground data-[state=active]:text-foreground",
        className
      )}
      {...props}
    >
      {children}
    </TabsPrimitive.Trigger>
  )
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("flex-1 outline-none", className)}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent }
