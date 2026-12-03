import type { ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import type { SessionBotSource } from '@superone/shared/agent-types'
import { BotMascotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'

function BotLinkButton({
  botSource,
  busy,
  onOpenBot,
  children,
}: {
  botSource: SessionBotSource
  busy: boolean
  onOpenBot?: () => void
  children?: ReactNode
}) {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onOpenBot}
      className="inline-flex min-w-0 max-w-full cursor-pointer items-baseline gap-x-1.5 align-baseline font-medium text-foreground/90 underline-offset-2 hover:text-foreground hover:underline disabled:cursor-default disabled:opacity-50"
    >
      <BotMascotAvatar bot={botSource} size="xs" interactive={false} className="size-4 shrink-0 self-center rounded-sm" />
      <span className="min-w-0 break-words">{children}</span>
    </button>
  )
}

export function BotControlBanner({
  botSource,
  busy = false,
  onOpenBot,
  onTakeOver,
}: {
  botSource: SessionBotSource
  busy?: boolean
  onOpenBot?: () => void
  onTakeOver: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap items-baseline justify-center gap-x-2 gap-y-0.5 px-4 py-3 text-center text-sm text-muted-foreground" role="status">
      <span className="min-w-0 max-w-full break-words">
        <Trans
          i18nKey="chat.botControl.controlling"
          values={{ name: botSource.name }}
          components={{
            bot: <BotLinkButton botSource={botSource} busy={busy} onOpenBot={onOpenBot} />,
          }}
        />
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={onTakeOver}
        className="cursor-pointer text-foreground underline underline-offset-2 hover:opacity-80 disabled:cursor-default disabled:opacity-50"
      >
        {t('chat.botControl.takeOver')}
      </button>
    </div>
  )
}
