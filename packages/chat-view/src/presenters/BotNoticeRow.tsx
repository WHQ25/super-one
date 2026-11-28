/**
 * Rows the host writes into a bot's thread (`metadata.botNotice`): what a
 * self-learning review changed, and later a run's result. Compact, visible to
 * the user, never part of the model's context.
 */

import { useTranslation } from 'react-i18next'
import { Sparkles } from 'lucide-react'
import type { BotNoticeMeta } from '@superone/shared/bot'
import { cn } from '@superone/ui/lib/utils'

function fileLabel(path: string): string {
  return path === 'USER.md' ? 'USER.md' : path.split('/').pop()!.replace(/\.md$/, '')
}

export function BotLearnedRow({ meta }: { meta: Extract<BotNoticeMeta, { kind: 'learned' }> }) {
  const { t } = useTranslation()
  return (
    <div className="my-1 flex min-w-0 items-start gap-2 px-0.5 text-xs text-muted-foreground" role="note" data-bot-notice="learned">
      <Sparkles className="mt-0.5 size-3 shrink-0" />
      <span className="min-w-0 break-words">
        <span className="font-medium text-foreground">{t('chat.botNotice.learned', { count: meta.notes.length })}</span>
        {' '}
        {meta.notes.map((note, index) => (
          <span key={note.path} title={note.path}>
            {index > 0 && ', '}
            <span className={cn(note.change === 'deprecated' || note.change === 'removed' ? 'line-through' : undefined, note.path === 'USER.md' && 'font-medium')}>
              {fileLabel(note.path)}
            </span>
            {note.change !== 'updated' && <span className="text-muted-foreground/80"> ({t(`chat.botNotice.changes.${note.change}`)})</span>}
          </span>
        ))}
      </span>
    </div>
  )
}

export function BotNoticeRow({ meta }: { meta: BotNoticeMeta }) {
  switch (meta.kind) {
    case 'learned':
      return <BotLearnedRow meta={meta} />
  }
}
