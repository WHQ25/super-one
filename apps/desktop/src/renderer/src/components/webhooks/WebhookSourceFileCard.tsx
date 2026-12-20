import { useMemo, useState } from 'react'
import { diffLines } from 'diff'
import { ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Automation, WebhookTarget } from '@superone/shared/agent-types'
import { cn } from '@superone/ui/lib/utils'
import { FileChip } from '@/components/chat/FileChip'
import { SidebarCollapse } from '@/components/sidebar/SidebarCollapse'
import { WebhookScriptEditor } from './WebhookScriptEditor'

function fileName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

export function WebhookSourceFileCard({
  filePath,
  isLocal = true,
  fallbackName,
  script,
  deployedScript,
  onChange,
  dirty = false,
  defaultOpen = true,
  emptyText,
  testId,
  targets,
  automations,
  secretNames,
}: {
  filePath?: string
  isLocal?: boolean
  fallbackName: string
  script: string
  deployedScript?: string
  onChange: (next: string) => void
  dirty?: boolean
  defaultOpen?: boolean
  emptyText?: string
  testId?: string
  targets?: readonly WebhookTarget[]
  automations?: readonly Automation[]
  secretNames?: readonly string[]
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(defaultOpen)
  const name = filePath ? fileName(filePath) : fallbackName

  const lineDelta = useMemo(() => {
    if (deployedScript === undefined || script === deployedScript) return null
    const ensureNl = (s: string) => (s && !s.endsWith('\n') ? `${s}\n` : s)
    let added = 0
    let removed = 0
    for (const change of diffLines(ensureNl(deployedScript), ensureNl(script))) {
      if (change.added) added += change.count ?? 0
      else if (change.removed) removed += change.count ?? 0
    }
    return added > 0 || removed > 0 ? { added, removed } : null
  }, [deployedScript, script])

  return (
    <div className="overflow-hidden rounded-lg border border-border/60">
      <div
        data-testid={testId}
        className="group/header flex h-9 cursor-pointer items-center justify-between gap-2 px-2 select-none"
        onClick={() => setOpen((value) => !value)}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {isLocal ? (
            <span className="min-w-0 max-w-full overflow-hidden" onClick={(event) => event.stopPropagation()}>
              <FileChip name={name} title={name} filePath={filePath} className="text-xs leading-4" />
            </span>
          ) : (
            <span className="truncate font-mono text-xs leading-4 text-foreground" title={filePath ?? name}>
              {name}
            </span>
          )}
          {lineDelta ? (
            <span
              data-testid={testId ? `${testId}-diff` : undefined}
              className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums"
              title={t('webhooks.unpublishedChanges', { defaultValue: 'Unsaved changes' })}
            >
              {lineDelta.added > 0 ? (
                <span className="text-emerald-600 dark:text-emerald-400">+{lineDelta.added}</span>
              ) : null}
              {lineDelta.removed > 0 ? (
                <span className="text-destructive">-{lineDelta.removed}</span>
              ) : null}
            </span>
          ) : dirty ? (
            <span
              className="size-1.5 shrink-0 rounded-full bg-amber-500"
              title={t('webhooks.unpublishedChanges', { defaultValue: 'Unsaved changes' })}
            />
          ) : null}
        </div>
        <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-[120ms] ease-out', open && 'rotate-90')} />
      </div>
      <SidebarCollapse open={open}>
        {filePath || script.trim() ? (
          <WebhookScriptEditor
            value={script}
            onChange={onChange}
            targets={targets}
            automations={automations}
            secretNames={secretNames}
            className="h-[280px] w-full overflow-hidden border-t border-border/50 bg-muted/20"
          />
        ) : (
          <div className="border-t border-border/50 px-3 py-2 text-[11px] text-muted-foreground">
            {emptyText ?? t('webhooks.handlerEmpty', { defaultValue: 'Handler is empty.' })}
          </div>
        )}
      </SidebarCollapse>
    </div>
  )
}
