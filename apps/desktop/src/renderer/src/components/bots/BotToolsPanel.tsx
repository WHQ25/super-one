import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AppWindow, KeyRound, Plug, RefreshCw, Sparkles, Terminal, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import { Switch } from '@superone/ui/components/ui/switch'
import type { BotManagementAPI, BotToolKind, BotToolServerView, BotToolsView } from '@superone/shared/bot-management'

const P = 'settings.bots.tools'

function serverStatusBadge(server: BotToolServerView, t: (key: string, opts?: Record<string, unknown>) => string) {
  const status = server.status ?? (server.disabled ? 'disabled' : undefined)
  if (!status) return null
  const labelMap: Record<NonNullable<BotToolServerView['status']>, string> = {
    connected: t(`${P}.status.connected`),
    failed: t(`${P}.status.failed`),
    'needs-auth': t(`${P}.status.needsAuth`),
    pending: t(`${P}.status.pending`),
    disabled: t(`${P}.status.disabled`),
    'missing-secret': t(`${P}.status.missingSecret`),
  }
  const className = status === 'failed' || status === 'needs-auth' || status === 'missing-secret'
    ? 'h-5 border-destructive/40 text-[10px] text-destructive'
    : status === 'connected'
      ? 'h-5 border-emerald-500/40 text-[10px] text-emerald-600 dark:text-emerald-400'
      : 'h-5 text-[10px]'
  return <Badge variant="outline" className={className}>{labelMap[status]}</Badge>
}

export function BotToolsPanel({ botId, api }: { botId: string; api: BotManagementAPI }) {
  const { t } = useTranslation()
  const [tools, setTools] = useState<BotToolsView | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    setError('')
    void api.tools(botId)
      .then((value) => { if (alive) setTools(value) })
      .catch((err) => { if (alive) setError(err instanceof Error ? err.message : String(err)) })
    return () => { alive = false }
  }, [api, botId])

  const runMutation = async (fn: (() => Promise<BotToolsView>) | undefined) => {
    if (!fn || busy) return
    setBusy(true)
    try {
      setTools(await fn())
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  if (error) return <p className="px-3 py-2 text-xs text-destructive">{error}</p>
  if (!tools) return <p className="px-3 py-2 text-xs text-muted-foreground">{t('common.loading')}</p>

  const cliTools = tools.cliTools ?? []
  const secrets = tools.secrets ?? []
  const empty = !tools.servers.length && !tools.skills.length && !tools.apps.length && !cliTools.length && !secrets.length

  const remove = (kind: BotToolKind, name: string) =>
    void runMutation(api.removeTool ? () => api.removeTool!(botId, kind, name) : undefined)

  return (
    <div className="space-y-3 px-3 py-2.5 text-sm" data-bot-tools={botId}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{t(`${P}.title`)}</p>
        {api.reloadTools && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 px-2 text-xs"
            disabled={busy}
            onClick={() => void runMutation(() => api.reloadTools!(botId))}
          >
            <RefreshCw className={`size-3 ${busy ? 'animate-spin' : ''}`} />
            <span>{t(busy ? `${P}.reloading` : `${P}.reload`)}</span>
          </Button>
        )}
      </div>

      {tools.support !== 'any-cwd' && (
        <p className="rounded border border-border/60 bg-muted/30 px-2 py-1.5 text-xs text-muted-foreground">
          {t(tools.support === 'none' ? `${P}.unsupported` : `${P}.homeOnly`)}
        </p>
      )}

      {empty ? <p className="text-xs text-muted-foreground">{t(`${P}.empty`)}</p> : (
        <ul className="space-y-1.5">
          {tools.servers.map((server) => (
            <li key={`server:${server.name}`} className="rounded-md border border-border/50 px-2 py-1.5">
              <div className="flex min-w-0 items-center gap-2">
                <Plug className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{server.name}</span>
                <Badge variant="outline" className="h-5 text-[10px]">{server.type}</Badge>
                {serverStatusBadge(server, t)}
                {server.tools && server.tools.length > 0 && (
                  <span className="text-[10px] text-muted-foreground">{t(`${P}.toolsCount`, { count: server.tools.length })}</span>
                )}
                {api.toggleMcpServer && (
                  <Switch
                    checked={!server.disabled}
                    disabled={busy}
                    aria-label={t(server.disabled ? `${P}.enable` : `${P}.disable`, { name: server.name })}
                    onCheckedChange={(checked) =>
                      void runMutation(() => api.toggleMcpServer!(botId, server.name, !checked))
                    }
                  />
                )}
                {api.removeTool && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="size-6 shrink-0 text-muted-foreground hover:text-destructive"
                    disabled={busy}
                    aria-label={t(`${P}.remove`, { name: server.name })}
                    onClick={() => remove('mcp', server.name)}
                  >
                    <Trash2 className="size-3" />
                  </Button>
                )}
              </div>
              {server.missingSecrets && server.missingSecrets.length > 0 && (
                <p className="mt-1 pl-5 text-xs text-destructive">
                  {t(`${P}.missingSecrets`, { names: server.missingSecrets.join(', ') })}
                </p>
              )}
              {server.error && !server.missingSecrets?.length && (
                <p className="mt-1 pl-5 text-xs text-destructive">{server.error}</p>
              )}
            </li>
          ))}
          {tools.skills.map((skill) => (
            <li key={`skill:${skill}`} className="flex min-w-0 items-center gap-2 rounded-md border border-border/50 px-2 py-1.5">
              <Sparkles className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{skill}</span>
              <Badge variant="outline" className="h-5 text-[10px]">{t(`${P}.skill`)}</Badge>
              {api.removeTool && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-6 shrink-0 text-muted-foreground hover:text-destructive"
                  disabled={busy}
                  aria-label={t(`${P}.remove`, { name: skill })}
                  onClick={() => remove('skill', skill)}
                >
                  <Trash2 className="size-3" />
                </Button>
              )}
            </li>
          ))}
          {tools.apps.map((app) => (
            <li key={`app:${app}`} className="flex min-w-0 items-center gap-2 rounded-md border border-border/50 px-2 py-1.5">
              <AppWindow className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{app}</span>
              <Badge variant="outline" className="h-5 text-[10px]">{t(`${P}.app`)}</Badge>
              {api.removeTool && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-6 shrink-0 text-muted-foreground hover:text-destructive"
                  disabled={busy}
                  aria-label={t(`${P}.remove`, { name: app })}
                  onClick={() => remove('miniapp', app)}
                >
                  <Trash2 className="size-3" />
                </Button>
              )}
            </li>
          ))}
          {cliTools.map((cli) => (
            <li key={`cli:${cli}`} className="flex min-w-0 items-center gap-2 rounded-md border border-border/50 px-2 py-1.5">
              <Terminal className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{cli}</span>
              <Badge variant="outline" className="h-5 text-[10px]">{t(`${P}.cli`)}</Badge>
              {api.removeTool && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-6 shrink-0 text-muted-foreground hover:text-destructive"
                  disabled={busy}
                  aria-label={t(`${P}.remove`, { name: cli })}
                  onClick={() => remove('cli', cli)}
                >
                  <Trash2 className="size-3" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {secrets.length > 0 && (
        <div className="space-y-1.5 pt-1">
          <p className="text-xs font-medium text-muted-foreground">{t(`${P}.secrets`)}</p>
          <ul className="space-y-1">
            {secrets.map((secret) => (
              <li key={`secret:${secret.name}`} className="flex min-w-0 items-center gap-2 rounded-md border border-border/50 px-2 py-1.5">
                <KeyRound className="size-3.5 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-foreground">{secret.label}</span>
                    <code className="truncate rounded bg-muted px-1 text-[10px] text-muted-foreground">{secret.name}</code>
                  </div>
                  {secret.description && <p className="truncate text-[11px] text-muted-foreground">{secret.description}</p>}
                </div>
                {api.deleteSecret && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="size-6 shrink-0 text-muted-foreground hover:text-destructive"
                    disabled={busy}
                    aria-label={t(`${P}.deleteSecret`, { name: secret.name })}
                    onClick={() => void runMutation(() => api.deleteSecret!(botId, secret.name))}
                  >
                    <Trash2 className="size-3" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
