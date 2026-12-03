import { useTranslation } from 'react-i18next'

/** Marks a tool row whose result a plugin rewrote before the model read it (a Claude mod's `session.append` hook). */
export function ResultRewrittenBadge() {
  const { t } = useTranslation()
  return (
    <span title={t('chat.mods.resultRewrittenHint')} className="shrink-0 rounded bg-muted px-1 py-px text-xs text-muted-foreground">
      {t('chat.mods.resultRewritten')}
    </span>
  )
}
