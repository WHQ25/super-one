import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ShieldAlert, ShieldCheck } from 'lucide-react'
import { extractOriginFromUri } from '@superone/shared/generative-ui/cdn-allowlist'
import { formatCspViolationsTooltip, type WidgetCspViolation } from './widget-host'

export interface WidgetCspControlProps {
  violations: readonly WidgetCspViolation[]
  allowedOrigins: readonly string[]
  onAllowOrigins: (origins: string[]) => void
  onRevokeOrigin: (origin: string) => void
}

interface GroupedOrigin {
  origin: string
  directives: string[]
}

const CLOSE_DELAY_MS = 120

export function WidgetCspControl({
  violations,
  allowedOrigins,
  onAllowOrigins,
  onRevokeOrigin,
}: WidgetCspControlProps) {
  const [open, setOpen] = useState(false)
  const closeTimerRef = useRef<number | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const { allowables, nonOriginViolations } = useMemo(() => {
    const byOrigin = new Map<string, Set<string>>()
    const nonOrigins: WidgetCspViolation[] = []
    for (const v of violations) {
      const origin = extractOriginFromUri(v.blockedUri)
      if (!origin) {
        nonOrigins.push(v)
        continue
      }
      if (allowedOrigins.includes(origin)) continue
      let dirs = byOrigin.get(origin)
      if (!dirs) {
        dirs = new Set<string>()
        byOrigin.set(origin, dirs)
      }
      if (v.directive) dirs.add(v.directive)
    }
    const grouped: GroupedOrigin[] = [...byOrigin.entries()].map(([origin, dirs]) => ({
      origin,
      directives: [...dirs],
    }))
    return { allowables: grouped, nonOriginViolations: nonOrigins }
  }, [violations, allowedOrigins])

  const blockedCount = allowables.length + nonOriginViolations.length

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const scheduleClose = useCallback(() => {
    cancelClose()
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false)
      closeTimerRef.current = null
    }, CLOSE_DELAY_MS)
  }, [cancelClose])

  useEffect(() => () => cancelClose(), [cancelClose])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [open])

  if (blockedCount === 0 && allowedOrigins.length === 0) return null

  const tooltip = blockedCount > 0
    ? formatCspViolationsTooltip(violations)
    : `Allowed origins for this widget: ${allowedOrigins.join(', ')}`

  const hasUserAllowed = allowedOrigins.length > 0

  return (
    <div
      ref={containerRef}
      className="relative inline-flex items-center"
      onMouseEnter={() => { cancelClose(); setOpen(true) }}
      onMouseLeave={scheduleClose}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        data-widget-csp-warning={blockedCount > 0 ? 'true' : undefined}
        data-widget-csp-allowed={hasUserAllowed ? 'true' : undefined}
        data-widget-csp-trigger
        aria-expanded={open}
        title={tooltip}
        onClick={(e) => {
          e.stopPropagation()
          cancelClose()
          setOpen((prev) => !prev)
        }}
        className={`inline-flex cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 text-[10px] transition-colors ${
          hasUserAllowed
            ? 'text-amber-500 hover:bg-amber-500/10'
            : 'text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400'
        }`}
      >
        {hasUserAllowed ? (
          <>
            <ShieldAlert className="size-3 shrink-0" />
            <span>{blockedCount > 0 ? blockedCount : allowedOrigins.length}</span>
          </>
        ) : (
          <>
            <ShieldCheck className="size-3 shrink-0" />
            <span>{blockedCount}</span>
          </>
        )}
      </button>

      {open && (
        <div
          data-widget-csp-popover
          role="dialog"
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          className="absolute right-0 top-full z-50 w-72 pt-1 text-left"
        >
          <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-popover p-2.5 text-xs text-popover-foreground shadow-lg">
            {blockedCount > 0 && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">Blocked by sandbox</span>
                  {allowables.length > 1 && (
                    <button
                      type="button"
                      data-widget-csp-allow-all
                      onClick={() => onAllowOrigins(allowables.map((item) => item.origin))}
                      className="cursor-pointer rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/20"
                    >
                      Allow all
                    </button>
                  )}
                </div>
                {allowables.map((item) => (
                  <div
                    key={item.origin}
                    className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2 py-1.5"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[11px] text-foreground">{item.origin}</div>
                      {item.directives.length > 0 && (
                        <div className="truncate text-[10px] text-muted-foreground">
                          {item.directives.join(', ')}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      data-widget-csp-allow={item.origin}
                      onClick={() => onAllowOrigins([item.origin])}
                      className="shrink-0 cursor-pointer rounded bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground hover:opacity-90"
                    >
                      Allow
                    </button>
                  </div>
                ))}
                {nonOriginViolations.map((v, idx) => (
                  <div
                    key={`${v.directive}-${v.blockedUri}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-md bg-muted/30 px-2 py-1 text-[11px] text-muted-foreground"
                  >
                    <span className="truncate font-mono">{v.blockedUri}</span>
                    {v.directive && <span className="shrink-0 text-[10px]">{v.directive}</span>}
                  </div>
                ))}
              </div>
            )}

            {allowedOrigins.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="font-medium text-foreground">Allowed for this widget</span>
                {allowedOrigins.map((origin) => (
                  <div
                    key={origin}
                    className="flex items-center justify-between gap-2 rounded-md bg-amber-500/10 px-2 py-1.5"
                  >
                    <span className="truncate font-mono text-[11px] text-foreground">{origin}</span>
                    <button
                      type="button"
                      data-widget-csp-revoke={origin}
                      onClick={() => onRevokeOrigin(origin)}
                      className="shrink-0 cursor-pointer rounded border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      Revoke
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
