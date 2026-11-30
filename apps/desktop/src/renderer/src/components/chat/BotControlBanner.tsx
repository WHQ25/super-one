import { useTranslation } from 'react-i18next'
import type { SessionBotSource } from '@superone/shared/agent-types'
import { BotMascotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'

export function BotControlBanner({
  botSource,
  busy = false,
  onTakeOver,
}: {
  botSource: SessionBotSource
  busy?: boolean
  onTakeOver: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 px-4 py-3 text-center text-sm text-muted-foreground" role="status">
      <span className="flex min-w-0 max-w-full items-center gap-x-2">
        <BotMascotAvatar bot={botSource} size="xs" interactive={false} className="size-4 rounded-sm" />
        <span className="min-w-0 break-words">
          {t('chat.botControl.controlling', { name: botSource.name })}
        </span>
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={onTakeOver}
        className="text-foreground underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
      >
        {t('chat.botControl.takeOver')}
      </button>
    </div>
  )
}
