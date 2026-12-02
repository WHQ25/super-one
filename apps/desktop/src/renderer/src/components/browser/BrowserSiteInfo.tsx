import { useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@superone/ui/lib/utils'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@superone/ui/components/ui/hover-card'
import { useBrowserStore } from '@/stores/browser'
import { hostOf, isSecureScheme } from '@/lib/browser/browser-url'
import { LoopbackTargetSection, useLoopbackTarget, useLoopbackTargetSummary, type LoopbackTargetState } from './BrowserLoopbackTarget'

function certReasonKey(error: string): string {
  const e = error.toUpperCase()
  if (e.includes('DATE') || e.includes('EXPIRED')) return 'chat.browser.insecureReasonExpired'
  if (e.includes('COMMON_NAME') || e.includes('NAME_MISMATCH')) return 'chat.browser.insecureReasonName'
  if (e.includes('AUTHORITY') || e.includes('SELF_SIGNED') || e.includes('ISSUER')) return 'chat.browser.insecureReasonAuthority'
  return 'chat.browser.insecureReasonGeneric'
}

interface SiteInfoMenuProps {
  /** Chromium's certificate error for a page the user proceeded to; `null` when the connection is fine. */
  insecureReason: string | null
  /** The tab's `localhost` target, when it is shown. */
  loopback: LoopbackTargetState | null
  defaultOpen?: boolean
}

/**
 * Chrome-style site-info icon at the start of the address bar. One icon for
 * everything about the page's connection: a certificate warning wins the icon,
 * the `localhost` target otherwise, and the hover/click card holds both.
 */
export function SiteInfoMenu({ insecureReason, loopback, defaultOpen = false }: SiteInfoMenuProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(defaultOpen)
  const target = useLoopbackTargetSummary({ current: loopback?.current ?? null, options: loopback?.options ?? [] })
  const insecure = insecureReason != null
  const Icon = insecure ? TriangleAlert : target.Icon
  const label = [
    insecure ? t('chat.browser.insecureTitle') : null,
    loopback ? `${t('chat.browser.loopbackTarget')}: ${target.label}` : null,
  ].filter(Boolean).join(' · ')

  return (
    <HoverCard open={open} onOpenChange={setOpen} openDelay={150} closeDelay={150}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label={label}
          className={cn(
            'relative inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none transition-colors focus-visible:ring-2',
            insecure
              ? 'text-destructive hover:bg-destructive/10 focus-visible:ring-destructive/40'
              : cn('bg-muted/80 text-foreground hover:bg-muted focus-visible:ring-ring/50', target.degraded && 'text-muted-foreground'),
          )}
        >
          <Icon className="size-3.5 shrink-0" />
          {loopback && target.onNode && (
            <span className="absolute bottom-0 right-0 size-1.5 rounded-full bg-emerald-500 ring-1 ring-background" />
          )}
        </button>
      </HoverCardTrigger>
      <HoverCardContent align="start" side="bottom" sideOffset={8} className="w-72 p-3">
        {insecure && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5 text-destructive">
              <TriangleAlert className="size-4 shrink-0" />
              <span className="text-sm font-medium">{t('chat.browser.insecureTitle')}</span>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{t(certReasonKey(insecureReason))}</p>
            <code className="break-all font-mono text-[11px] text-muted-foreground">{insecureReason}</code>
          </div>
        )}
        {insecure && loopback && <div className="my-2.5 h-px bg-border" />}
        {loopback && (
          <LoopbackTargetSection
            {...loopback}
            onSelect={(connectionId) => {
              loopback.onSelect(connectionId)
              setOpen(false)
            }}
          />
        )}
      </HoverCardContent>
    </HoverCard>
  )
}

/** The certificate error the user proceeded past for the page's host, if any. */
function useInsecureReason(url: string, isHome: boolean): string | null {
  return useBrowserStore((s) => {
    if (isHome || !isSecureScheme(url)) return null
    const host = hostOf(url)
    return host != null ? (s.insecureHosts[host] ?? null) : null
  })
}

/** What a tab's site-info icon shows; `null` while there is nothing to tell. */
export function useSiteInfo(browserId: string, url: string, isHome: boolean): Pick<SiteInfoMenuProps, 'insecureReason' | 'loopback'> | null {
  const insecureReason = useInsecureReason(url, isHome)
  const loopback = useLoopbackTarget(browserId, url)
  return insecureReason == null && loopback == null ? null : { insecureReason, loopback }
}
