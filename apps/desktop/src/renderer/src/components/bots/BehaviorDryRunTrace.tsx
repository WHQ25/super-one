import { CheckCircle2, XCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@superone/ui/components/ui/badge'
import type { BotBehaviorDryRunResult, BotBehaviorRunLog } from '@superone/shared/bot-program'

const P = 'settings.bots.behaviors'

export function behaviorStatusDotClass(status: BotBehaviorRunLog['status'] | undefined, enabled: boolean): string {
  if (!enabled) return 'bg-muted-foreground/35'
  if (status === 'failed') return 'bg-destructive'
  return 'bg-emerald-500'
}

export function BehaviorDryRunTrace({ result }: { result: BotBehaviorDryRunResult }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-1.5 rounded-md border border-border/60 bg-muted/20 p-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        {result.ok
          ? <CheckCircle2 className="size-3.5 text-emerald-500" />
          : <XCircle className="size-3.5 text-destructive" />}
        <span className="font-medium text-foreground">{t(`${P}.dryRunResult`)}</span>
        {result.decision && (
          <Badge variant="outline" className="h-4 px-1.5 font-mono text-[10px]">
            {result.decision.action}
          </Badge>
        )}
        <span className="text-muted-foreground">{result.durationMs}ms</span>
      </div>
      {result.error && <p className="break-words text-destructive">{result.error}</p>}
      {result.trace.length > 0 ? (
        <ul className="space-y-0.5 font-mono text-[11px] text-muted-foreground">
          {result.trace.map((entry, idx) => (
            <li key={`${entry.kind}-${idx}`} className="flex min-w-0 gap-1.5">
              <span className="shrink-0 text-foreground/80">{entry.kind}</span>
              <span className="shrink-0">{entry.target}</span>
              {entry.detail !== undefined && (
                <span className="min-w-0 truncate">{JSON.stringify(entry.detail)}</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">{t(`${P}.noTrace`)}</p>
      )}
    </div>
  )
}
