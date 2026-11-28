import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AppWindow, Plug, Sparkles } from 'lucide-react'
import { Badge } from '@superone/ui/components/ui/badge'
import type { BotManagementAPI, BotToolsView } from '@superone/shared/bot-management'

const P = 'settings.bots.tools'

/** The bot's own servers, skills and mini-apps in its home. The bot sets them up itself; the host reloads them. */
export function BotToolsPanel({ botId, api }: { botId: string; api: BotManagementAPI }) {
  const { t } = useTranslation()
  const [tools, setTools] = useState<BotToolsView | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    void api.tools(botId).then((value) => { if (alive) setTools(value) }).catch((err) => { if (alive) setError(err instanceof Error ? err.message : String(err)) })
    return () => { alive = false }
  }, [api, botId])

  if (error) return <p className="px-3 py-2 text-xs text-destructive">{error}</p>
  if (!tools) return <p className="px-3 py-2 text-xs text-muted-foreground">{t('common.loading')}</p>
  const empty = !tools.servers.length && !tools.skills.length && !tools.apps.length
  return (
    <div className="space-y-2 px-3 py-2.5 text-sm" data-bot-tools={botId}>
      {tools.support !== 'any-cwd' && (
        <p className="rounded border border-border/60 bg-muted/30 px-2 py-1.5 text-xs text-muted-foreground">
          {t(tools.support === 'none' ? `${P}.unsupported` : `${P}.homeOnly`)}
        </p>
      )}
      {empty ? <p className="text-xs text-muted-foreground">{t(`${P}.empty`)}</p> : (
        <ul className="space-y-1">
          {tools.servers.map((server) => (
            <li key={`server:${server.name}`} className="flex min-w-0 items-center gap-2">
              <Plug className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{server.name}</span>
              <Badge variant="outline" className="h-5 text-[10px]">{server.type}</Badge>
              {server.disabled && <Badge variant="outline" className="h-5 text-[10px]">{t(`${P}.disabled`)}</Badge>}
            </li>
          ))}
          {tools.skills.map((skill) => (
            <li key={`skill:${skill}`} className="flex min-w-0 items-center gap-2">
              <Sparkles className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{skill}</span>
              <Badge variant="outline" className="h-5 text-[10px]">{t(`${P}.skill`)}</Badge>
            </li>
          ))}
          {tools.apps.map((app) => (
            <li key={`app:${app}`} className="flex min-w-0 items-center gap-2">
              <AppWindow className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{app}</span>
              <Badge variant="outline" className="h-5 text-[10px]">{t(`${P}.app`)}</Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
