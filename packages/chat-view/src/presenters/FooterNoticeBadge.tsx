import { Fragment, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Check, ChevronDown, ChevronUp, Copy, Info, Lightbulb, X } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { cn } from '@superone/ui/lib/utils'

export type FooterNoticeTone = 'error' | 'warning' | 'info' | 'suggestion'

export interface FooterNoticeDetailRow {
  label: string
  value: string
}

export interface FooterNoticeAction {
  label: string
  busy?: boolean
  onClick: () => void
}

export interface FooterNoticeItem {
  id: string
  tone: FooterNoticeTone
  label: string
  title: string
  body: string
  detailsRows?: FooterNoticeDetailRow[]
  detailsRaw?: string
  detailsDefaultOpen?: boolean
  detailsToggleLabel?: string
  clipboardText?: string
  dataAttr?: Record<string, string>
  action?: FooterNoticeAction
  onDismiss?: () => void
}

function NoticeToneIcon({ tone }: { tone: FooterNoticeTone }) {
  if (tone === 'error') return <AlertTriangle className="size-3 shrink-0 text-error" aria-hidden />
  if (tone === 'warning') return <AlertTriangle className="size-3 shrink-0 text-warning" aria-hidden />
  if (tone === 'suggestion') return <Lightbulb className="size-3 shrink-0" aria-hidden />
  return <Info className="size-3 shrink-0" aria-hidden />
}

export function FooterNoticeBadge({ item, onCopy }: {
  item: FooterNoticeItem
  onCopy?: (text: string) => boolean | Promise<boolean>
}) {
  const { t } = useTranslation()
  const [detailsOpen, setDetailsOpen] = useState(Boolean(item.detailsDefaultOpen))
  const [copied, setCopied] = useState(false)
  const titleId = useId()
  const hasDetails = Boolean((item.detailsRows && item.detailsRows.length > 0) || item.detailsRaw)
  const canCopy = Boolean(onCopy && item.clipboardText)

  const handleCopy = async () => {
    if (!onCopy || !item.clipboardText) return
    if (!(await onCopy(item.clipboardText))) return
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          {...item.dataAttr}
          className="flex cursor-pointer items-center gap-1 transition-opacity hover:opacity-80"
        >
          <NoticeToneIcon tone={item.tone} />
          <span>{item.label}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="bottom" aria-labelledby={titleId} className="w-90 max-w-[calc(100vw-1rem)] p-3">
        <div className="flex items-start justify-between gap-2">
          <p id={titleId} className="text-sm font-medium">{item.title}</p>
          {item.onDismiss && (
            <IconButton
              size="xs"
              onClick={item.onDismiss}
              tooltip={t('common.close')}
            >
              <X className="size-3" />
            </IconButton>
          )}
        </div>
        <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
          {item.body}
        </p>
        {item.action && (
          <div className="mt-2.5">
            <button
              type="button"
              disabled={item.action.busy}
              onClick={item.action.onClick}
              className="cursor-pointer rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-60"
            >
              {item.action.label}
            </button>
          </div>
        )}
        {(hasDetails || canCopy) && (
          <div className="mt-3 flex items-center gap-2 border-t pt-2">
            {hasDetails && (
              <button
                type="button"
                aria-expanded={detailsOpen}
                aria-controls={`${titleId}-details`}
                onClick={() => setDetailsOpen((open) => !open)}
                className="flex cursor-pointer items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <span>{item.detailsToggleLabel ?? t('chat.systemNotice.details')}</span>
                {detailsOpen ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
              </button>
            )}
            <div className="flex-1" />
            {canCopy && (
              <IconButton
                size="xs"
                onClick={handleCopy}
                tooltip={copied ? t('chat.error.copied') : t('chat.error.copy')}
              >
                {copied ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
              </IconButton>
            )}
          </div>
        )}
        {hasDetails && detailsOpen && (
          <div id={`${titleId}-details`} className="mt-2 max-h-72 overflow-y-auto overscroll-contain rounded-md bg-muted/60 p-2.5 font-mono text-xs leading-relaxed text-muted-foreground">
            {item.detailsRows && item.detailsRows.length > 0 && (
              <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-2 gap-y-1">
                {item.detailsRows.map((row) => (
                  <Fragment key={row.label}>
                    <dt className="opacity-60">{row.label}</dt>
                    <dd className="min-w-0 break-all">{row.value}</dd>
                  </Fragment>
                ))}
              </dl>
            )}
            {item.detailsRaw && (
              <p className={cn('break-all whitespace-pre-wrap', item.detailsRows && item.detailsRows.length > 0 && 'mt-2 border-t pt-2')}>
                {item.detailsRaw}
              </p>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

export function OrphanFooterNoticeRow({ items, onCopy, dataAttr }: {
  items: readonly FooterNoticeItem[]
  onCopy?: (text: string) => boolean | Promise<boolean>
  dataAttr?: Record<string, string>
}) {
  if (items.length === 0) return null
  return (
    <div role="note" {...dataAttr} className="my-1 flex flex-wrap items-center gap-1.5 px-0.5 text-xs text-muted-foreground">
      {items.map((item, index) => (
        <Fragment key={item.id}>
          {index > 0 && <span aria-hidden>·</span>}
          <FooterNoticeBadge item={item} onCopy={onCopy} />
        </Fragment>
      ))}
    </div>
  )
}
