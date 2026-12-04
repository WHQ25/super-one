import type { ModelFallbackMeta, ModelOption } from '@superone/shared/agent-types'
import { Shuffle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { OrphanFooterNoticeRow } from './FooterNoticeBadge'
import { buildModelFallbackFooterItem } from './footer-notices'
import {
  formatModelFallbackTransition,
  isFooterAttachableModelFallback,
  resolveModelDisplayName,
  resolveModelFallbackReason,
  shortModelName,
} from './model-fallback'

export { resolveModelDisplayName, shortModelName }

export function ModelFallbackRow({
  meta,
  models = [],
  onCopy,
  id = 'model-fallback',
}: {
  meta: ModelFallbackMeta
  models?: readonly ModelOption[]
  onCopy?: (text: string) => boolean | Promise<boolean>
  id?: string
}) {
  const { t } = useTranslation()

  if (isFooterAttachableModelFallback(meta)) {
    return (
      <OrphanFooterNoticeRow
        items={[buildModelFallbackFooterItem(id, meta, models, t)]}
        onCopy={onCopy}
      />
    )
  }

  const title = t('chat.modelFallback.title')
  const modelLabel = formatModelFallbackTransition(meta, models)
  const reason = resolveModelFallbackReason(meta.trigger, t)
  const summary = [title, modelLabel, reason, meta.refusalCategory].filter(Boolean).join(' · ')
  const pillClass = 'inline-flex items-center overflow-hidden rounded bg-warning/15 px-1.5 py-px text-xs text-warning/80'

  return (
    <div
      className="my-0.5 flex w-full min-w-0 items-center gap-1.5 overflow-hidden rounded bg-warning/10 px-2 py-1.5 text-xs"
      data-model-fallback={meta.trigger}
      data-model-fallback-outcome="swapped"
      data-model-fallback-scope={meta.scope ?? 'session'}
      role="note"
      title={summary}
    >
      <Shuffle className="size-3 shrink-0 text-warning" aria-hidden />
      <span className="shrink-0 whitespace-nowrap font-medium text-warning">{title}</span>
      {modelLabel && (
        <span className={`${pillClass} min-w-0 shrink`}>
          <span className="truncate">{modelLabel}</span>
        </span>
      )}
      <div className="@container min-w-0 flex-1 overflow-hidden">
        <div className="hidden min-w-0 items-center gap-1.5 @[72px]:flex">
          <span className={`${pillClass} min-w-0`}>
            <span className="truncate">{reason}</span>
          </span>
          {meta.refusalCategory && (
            <span className={`${pillClass} shrink-0 whitespace-nowrap`}>
              {meta.refusalCategory}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
