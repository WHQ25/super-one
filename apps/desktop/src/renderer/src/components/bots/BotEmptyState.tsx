import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import type { BotSummary } from '@superone/shared/bot'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { BotMascotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'
import { BotHarnessIcon } from './BotHarnessSelect'

export function BotEmptyState({ bot }: { bot: BotSummary }) {
  const { t } = useTranslation()
  const harnessLabel = HARNESS_CAPABILITIES[bot.harnessId]?.displayName ?? bot.harnessId
  return (
    <div className="flex h-full flex-col items-center justify-center px-6 py-12 text-center" data-bot-empty-state={bot.id}>
      <div className="flex max-w-md flex-col items-center gap-3">
        <BotMascotAvatar bot={bot} size="xl" state={bot.state} />
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-foreground">{bot.name}</h2>
          <div className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
            <BotHarnessIcon harnessId={bot.harnessId} acpAgentId={bot.acpAgentId} size={14} />
            <span>{harnessLabel}</span>
          </div>
        </div>
        {bot.description && (
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">
            {bot.description}
          </p>
        )}
        <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground/80">
          {bot.state === 'working' && <Loader2 className="size-3.5 animate-spin" />}
          <span>{bot.state === 'working' ? t('bots.empty.greeting') : t('bots.empty.hint')}</span>
        </div>
      </div>
    </div>
  )
}
