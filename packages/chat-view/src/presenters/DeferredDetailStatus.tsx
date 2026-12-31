import { useTranslation } from 'react-i18next'

/** Compact status line for a deferred card body: loading copy, or the error plus a retry link. */
export function DeferredDetailStatus({ status, onRetry, className }: { status?: string; onRetry?: () => void; className?: string }) {
  const { t } = useTranslation()
  if (!status) return null
  return (
    <div role="status" className={className ?? 'px-3 py-1.5 text-xs text-muted-foreground'}>
      {status}
      {onRetry && <button type="button" className="ml-2 underline" onClick={onRetry}>{t('common.retry')}</button>}
    </div>
  )
}
