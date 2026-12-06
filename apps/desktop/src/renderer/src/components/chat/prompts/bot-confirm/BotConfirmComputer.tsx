import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, Monitor } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@superone/ui/components/ui/dropdown-menu'
import { cn } from '@superone/ui/lib/utils'
import { newSandboxName } from '@superone/shared/bot-sandbox'
import type { BotComputer, BotConfirmEnvironmentOption } from '@superone/shared/bot'

const P = 'chat.permission.bot'

export function computerDisplayLabel(
  computer: BotComputer,
  environments: readonly BotConfirmEnvironmentOption[],
  t: (key: string) => string,
): string {
  if (computer.kind === 'host') return t(`${P}.computer.host`)
  if (computer.kind === 'sandbox') {
    return computer.gui ? t(`${P}.computer.sandboxGui`) : t(`${P}.computer.sandbox`)
  }
  const match = environments.find((env) => env.environmentId === computer.environmentId)
  return `${t(`${P}.computer.remote`)} · ${match?.label ?? computer.environmentId}`
}

export function BotConfirmComputer({
  computer,
  environments,
  isMain,
  highlight,
  onChange,
}: {
  computer: BotComputer
  environments: readonly BotConfirmEnvironmentOption[]
  isMain?: boolean
  highlight?: boolean
  onChange: (next: BotComputer) => void
}) {
  const { t } = useTranslation()

  // Named when picked: a sandbox keeps its id, any other computer gets a fresh one.
  const pickSandboxId = () => computer.kind === 'sandbox'
    ? computer.environmentId
    : newSandboxName(Math.random().toString(36).slice(2) + Date.now().toString(36))

  const remoteOptions = useMemo(() => {
    if (computer.kind !== 'remote') return environments
    if (environments.some((env) => env.environmentId === computer.environmentId)) return environments
    return [
      ...environments,
      { environmentId: computer.environmentId, label: computer.environmentId, connected: false, harnessIds: [] },
    ]
  }, [computer, environments])

  const label = computerDisplayLabel(computer, remoteOptions, t)

  return (
    <div className={cn('flex min-w-0 items-center gap-2 rounded px-1.5 py-1 text-xs', highlight && 'bg-amber-500/10')}>
      <span className="w-24 shrink-0 text-muted-foreground">{t(`${P}.fields.computer`)}</span>
      <div className="min-w-0 flex-1">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              disabled={isMain}
              aria-label={t(`${P}.fields.computer`)}
              title={isMain ? t(`${P}.computerLocked`) : label}
              className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-background/60 px-2 text-xs text-foreground transition-colors hover:bg-muted/70 disabled:opacity-60"
            >
              <Monitor className="size-3 shrink-0 text-muted-foreground" />
              <span className="truncate">{label}</span>
              <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-52">
            <DropdownMenuItem onSelect={() => onChange({ kind: 'host' })}>
              <span className="flex-1 truncate">{t(`${P}.computer.host`)}</span>
              {computer.kind === 'host' && <Check className="size-3.5 shrink-0 text-primary" />}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onChange({ kind: 'sandbox', environmentId: pickSandboxId() })}>
              <span className="flex-1 truncate">{t(`${P}.computer.sandbox`)}</span>
              {computer.kind === 'sandbox' && !computer.gui && <Check className="size-3.5 shrink-0 text-primary" />}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onChange({ kind: 'sandbox', environmentId: pickSandboxId(), gui: true })}>
              <span className="flex-1 truncate">{t(`${P}.computer.sandboxGui`)}</span>
              {computer.kind === 'sandbox' && computer.gui && <Check className="size-3.5 shrink-0 text-primary" />}
            </DropdownMenuItem>
            {remoteOptions.length > 0 && <DropdownMenuSeparator />}
            {remoteOptions.map((env) => {
              const selected = computer.kind === 'remote' && computer.environmentId === env.environmentId
              return (
                <DropdownMenuItem
                  key={env.environmentId}
                  onSelect={() => onChange({ kind: 'remote', environmentId: env.environmentId })}
                >
                  <span className="flex-1 truncate">{env.label}</span>
                  <span className={cn('ml-2 text-2xs', env.connected ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground')}>
                    {t(env.connected ? `${P}.computerConnected` : `${P}.computerOffline`)}
                  </span>
                  {selected && <Check className="ml-1 size-3.5 shrink-0 text-primary" />}
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}
