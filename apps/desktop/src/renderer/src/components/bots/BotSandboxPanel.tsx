import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Monitor, Play, Square } from 'lucide-react'
import { toast } from 'sonner'
import type { BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { Alert, AlertDescription } from '@superone/ui/components/ui/alert'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import { requestOpenExternalLink } from '@/lib/external-link'

const P = 'settings.bots.sandbox'

/** A sandbox bot's sandbox: whether it runs, on what, and starting or stopping it. */
export function BotSandboxPanel({ bot, api, openUrl = requestOpenExternalLink }: { bot: BotSummary; api: BotManagementAPI; openUrl?: (url: string) => void }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const sandbox = bot.sandbox ?? { state: 'stopped' as const }
  const running = sandbox.state === 'running'
  const starting = sandbox.state === 'starting'

  const act = async (action: () => Promise<void>) => {
    setBusy(true)
    try {
      await action()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2.5 px-3 py-2.5 text-sm" data-bot-sandbox={bot.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge variant={running ? 'secondary' : 'outline'}>
            {starting && <Loader2 className="size-3 animate-spin" />}
            {t(`${P}.state.${sandbox.state}`)}
          </Badge>
          {sandbox.backend && <span className="text-xs text-muted-foreground">{t(`${P}.backend`)}: {sandbox.backend}</span>}
          {sandbox.port && running && <span className="text-xs text-muted-foreground">{t(`${P}.port`)}: {sandbox.port}</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          {sandbox.guiUrl && running && (
            <Button size="sm" variant="outline" onClick={() => openUrl(sandbox.guiUrl!)}><Monitor className="size-4" />{t(`${P}.openDisplay`)}</Button>
          )}
          {running || starting ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => api.stopSandbox(bot.id))}>
              <Square className="size-4" />{t(`${P}.stop`)}
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled={busy || sandbox.state === 'backend-missing'} onClick={() => void act(() => api.startSandbox(bot.id))}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}{t(`${P}.start`)}
            </Button>
          )}
        </div>
      </div>
      {sandbox.state === 'backend-missing' && (
        <Alert><AlertDescription>{t(`${P}.backendMissing`)}</AlertDescription></Alert>
      )}
      {sandbox.state === 'error' && sandbox.error && (
        <Alert variant="destructive"><AlertDescription className="break-words">{sandbox.error}</AlertDescription></Alert>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">{t(`${P}.signInHint`, { name: bot.name, harness: bot.harnessId })}</p>
    </div>
  )
}
