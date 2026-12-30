import { useState, type ComponentProps } from 'react'
import { cn } from '@superone/ui/lib/utils'
import { useTranslation } from 'react-i18next'
import { Check, Copy } from 'lucide-react'
import type { SessionRecovery } from './session-delete-helpers'

export function SessionDeleteDescription({ title, folderPath, recovery, ...props }: {
  title: string
  folderPath: string
  recovery: SessionRecovery
} & Omit<ComponentProps<'div'>, 'title'>) {
  const { t } = useTranslation()
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null)
  return (
    <div {...props} className={cn('min-w-0', props.className)}>
      <span className="font-medium text-foreground">{title}</span>{' '}
      {recovery.resumeCommand
        ? <>{t('sidebar.deleteSession.descriptionPrefix')} {recovery.displayName}{t('sidebar.deleteSession.descriptionSuffix')}</>
        : t('sidebar.deleteSession.appDescription', { appName: recovery.displayName })}
      {recovery.resumeCommand && (
        <div className="mt-2 flex min-w-0 flex-col gap-1">
          {[
            ['cd', `cd ${folderPath}`],
            ['resume', recovery.resumeCommand],
          ].map(([key, cmd]) => (
            <code
              key={key}
              onClick={() => {
                navigator.clipboard.writeText(cmd)
                setCopiedCmd(key)
                setTimeout(() => setCopiedCmd((v) => v === key ? null : v), 2000)
              }}
              className="flex cursor-pointer items-center justify-between gap-2 rounded-md bg-muted px-3 py-2 text-xs text-foreground transition-colors hover:bg-muted/80"
            >
              <span className="min-w-0 truncate">{cmd}</span>
              {copiedCmd === key
                ? <Check className="size-3.5 shrink-0 text-success" />
                : <Copy className="size-3.5 shrink-0 text-muted-foreground" />}
            </code>
          ))}
        </div>
      )}
    </div>
  )
}
