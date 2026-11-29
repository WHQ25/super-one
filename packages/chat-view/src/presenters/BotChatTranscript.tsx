import type { ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import type { BotState } from '@superone/shared/bot'
import { cn } from '@superone/ui/lib/utils'
import { BotMascotAvatar, type BotMascotAvatarBot } from './BotMascotAvatar'

export function BotChatUserBubble({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div className="flex justify-end" data-bot-chat-message="user">
      <div
        className={cn(
          'max-w-[85%] rounded-2xl rounded-br-sm bg-muted/80 px-3.5 py-2 text-sm text-foreground',
          className,
        )}
      >
        {children}
      </div>
    </div>
  )
}

export function BotChatMessageBubble({
  bot,
  state,
  hideAvatar = false,
  children,
  className,
}: {
  bot: BotMascotAvatarBot
  state?: BotState
  hideAvatar?: boolean
  children: ReactNode
  className?: string
}) {
  if (hideAvatar) {
    return (
      <div className={cn('min-w-0 text-sm text-foreground [&>*:first-child]:mt-0 [&_.prose>*:first-child]:mt-0', className)} data-bot-chat-message="bot">
        {children}
      </div>
    )
  }
  return (
    <div className={cn('flex min-w-0 items-start gap-2.5', className)} data-bot-chat-message="bot">
      <BotMascotAvatar bot={bot} size="md" state={state} className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="text-xs font-medium leading-tight text-foreground/80">{bot.name}</div>
        <div className="min-w-0 text-sm text-foreground [&>*:first-child]:mt-0 [&_.prose>*:first-child]:mt-0">{children}</div>
      </div>
    </div>
  )
}

export function BotWorkingStatusBubble({
  bot,
  statusText,
}: {
  bot: BotMascotAvatarBot
  statusText: string
}) {
  return (
    <div className="flex min-w-0 items-start gap-2.5" role="status" data-bot-working-status>
      <BotMascotAvatar bot={bot} size="md" state="working" className="mt-0.5" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-xs font-medium text-foreground/80">{bot.name}</div>
        <div className="inline-flex max-w-full items-center gap-1.5 rounded-xl bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3 shrink-0 animate-spin" />
          <span className="truncate">{statusText}</span>
        </div>
      </div>
    </div>
  )
}
