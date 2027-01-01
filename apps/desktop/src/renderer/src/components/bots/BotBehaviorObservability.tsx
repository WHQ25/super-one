import { AlertTriangle, GitFork, Lock, Pin, ShieldAlert, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@superone/ui/components/ui/button'
import { cn } from '@superone/ui/lib/utils'
import type {
  BotBehaviorBlockedUpgrade,
  BotBehaviorChangeOrigin,
  BotBehaviorItemView,
  BotBehaviorRunLog,
  BotBehaviorUserConstraint,
  BotBehaviorsView,
} from '@superone/shared/bot-program'
import { BehaviorCodeCard } from './BehaviorCodeCard'
import { behaviorStatusDotClass } from './BehaviorDryRunTrace'
import { P } from './bot-behavior-tree'

export function formatOriginLabel(t: (key: string) => string, origin?: BotBehaviorChangeOrigin): string | null {
  if (!origin) return null
  return t(`${P}.origins.${origin}`)
}

export function isExactPinSelector(selector?: string): boolean {
  return Boolean(selector && /^\d+\.\d+\.\d+$/.test(selector))
}

export function findMatchingConstraints(
  constraints: BotBehaviorUserConstraint[] | undefined,
  eventType: string,
  behaviorId: string,
): BotBehaviorUserConstraint[] {
  if (!constraints?.length) return []
  return constraints.filter((c) => {
    if (c.supersededAt) return false
    if (c.scope === 'event_node') {
      return c.eventType === eventType && c.behaviorId === behaviorId
    }
    if (c.scope === 'behavior_version') {
      return c.behaviorId === behaviorId
    }
    return false
  })
}

export function BehaviorUpdateDiagnosticBanner({ view }: { view: BotBehaviorsView }) {
  const { t } = useTranslation()
  const diagnostic = view.updateDiagnostic ?? view.repo?.updateDiagnostic ?? null
  const blocked: BotBehaviorBlockedUpgrade[] =
    diagnostic?.blockedUpgrades ?? view.repo?.blockedUpgrades ?? view.lock?.blockedUpgrades ?? []
  if (!diagnostic && blocked.length === 0) return null

  const isBlockedOnly =
    (!diagnostic && blocked.length > 0) ||
    diagnostic?.code === 'missing_anchor' ||
    diagnostic?.code === 'incompatible_peer' ||
    diagnostic?.code === 'incompatible_host' ||
    diagnostic?.code === 'incompatible_state_contract' ||
    diagnostic?.code === 'user_constraint_conflict'
  const title = isBlockedOnly ? t(`${P}.updateBlockedTitle`) : t(`${P}.updateFailedTitle`)
  const primaryCode = diagnostic?.code ?? blocked[0]?.code ?? 'blocked'
  const primaryMessage = diagnostic?.message ?? blocked[0]?.reason ?? ''

  return (
    <div
      className="shrink-0 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-900 dark:text-amber-200"
      data-behavior-update-diagnostic=""
    >
      <div className="flex flex-wrap items-start gap-2">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold">{title}</span>
            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px]" data-behavior-diagnostic-code="">
              {primaryCode}
            </span>
          </div>
          {primaryMessage && (
            <p className="line-clamp-2 break-words text-[11px] leading-relaxed opacity-90" data-behavior-diagnostic-message="">
              {primaryMessage}
            </p>
          )}
          {(primaryMessage.length > 140 || blocked.length > 0) && (
            <details className="pt-0.5">
              <summary className="cursor-pointer select-none text-[11px] font-medium hover:underline">
                {t(`${P}.updateDiagnosticDetails`)}
              </summary>
              <div className="mt-1.5 space-y-1.5 rounded bg-background/60 p-2 font-mono text-[11px] text-foreground">
                {primaryMessage && <p className="break-words whitespace-pre-wrap">{primaryMessage}</p>}
                {blocked.length > 0 && (
                  <ul className="space-y-1 border-t border-border/50 pt-1.5">
                    {blocked.map((entry, idx) => (
                      <li key={`${entry.kind}-${entry.id}-${entry.candidateVersion}-${idx}`} className="break-words">
                        <span className="font-semibold">{entry.id}@{entry.candidateVersion}</span>
                        <span className="mx-1 text-muted-foreground">({entry.code})</span>
                        <span className="text-muted-foreground">{entry.reason}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </details>
          )}
        </div>
      </div>
    </div>
  )
}

export function BehaviorNodeMetadataBadges({
  item,
  view,
  isViewingEditable,
}: {
  item: BotBehaviorItemView
  view: BotBehaviorsView
  isViewingEditable: boolean
}) {
  const { t } = useTranslation()
  const constraints = findMatchingConstraints(view.constraints, item.eventType, item.id)
  const blockedFromView = (
    view.updateDiagnostic?.blockedUpgrades ??
    view.repo?.blockedUpgrades ??
    view.lock?.blockedUpgrades ??
    []
  ).filter((entry) => entry.id === item.id)
  const blocked =
    item.blockedUpgrade && !blockedFromView.some((b) => b.candidateVersion === item.blockedUpgrade!.candidateVersion)
      ? [item.blockedUpgrade, ...blockedFromView]
      : blockedFromView
  const sourceLabel =
    item.sourceKind === 'builtin'
      ? t(`${P}.sourceBuiltin`)
      : item.sourceKind === 'fork'
        ? t(`${P}.sourceFork`)
        : item.sourceKind === 'local'
          ? t(`${P}.sourceLocal`)
          : null
  const pinned = isExactPinSelector(item.selector)
  const hasMetadata = Boolean(sourceLabel || item.version || item.selector || item.provenance || !isViewingEditable)

  if (!hasMetadata && constraints.length === 0 && blocked.length === 0) return null

  return (
    <div className="space-y-2" data-behavior-metadata="">
      {hasMetadata && (
        <div className="flex flex-wrap items-center gap-1.5">
          {sourceLabel && (
            <span
              className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-foreground"
              data-behavior-source-badge={item.sourceKind}
            >
              {item.sourceKind === 'fork' && <GitFork className="size-2.5" />}
              {sourceLabel}
            </span>
          )}
          {item.version && (
            <span
              className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground"
              data-behavior-version-badge=""
            >
              v{item.version}
            </span>
          )}
          {item.selector && (
            <span
              className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
              data-behavior-policy-badge=""
            >
              {pinned && <Pin className="size-2.5 text-amber-500" />}
              {pinned ? `${t(`${P}.pinnedBadge`)} ${item.selector}` : item.selector}
            </span>
          )}
          {!isViewingEditable && (
            <span
              className="inline-flex items-center gap-1 rounded border border-border/70 px-1.5 py-0.5 text-[10px] text-muted-foreground"
              data-behavior-readonly-badge=""
            >
              <Lock className="size-2.5" />
              {t(`${P}.readOnlyPreview`)}
            </span>
          )}
        </div>
      )}

      {item.provenance && (
        <p className="font-mono text-[11px] text-muted-foreground" data-behavior-fork-provenance="">
          {t(`${P}.forkedFrom`, { id: item.provenance.upstreamId, version: item.provenance.upstreamVersion })}
        </p>
      )}

      {constraints.length > 0 && (
        <div
          className="space-y-1 rounded-md border border-border/70 bg-muted/40 px-2.5 py-2 text-[11px]"
          data-behavior-constraints-section=""
        >
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            <ShieldAlert className="size-3.5 text-amber-500" />
            <span>{t(`${P}.userConstraintLabel`)}</span>
          </div>
          <ul className="space-y-0.5 text-muted-foreground">
            {constraints.map((c) => (
              <li key={c.id}>
                {c.scope === 'event_node'
                  ? c.enabled
                    ? t(`${P}.userConstraintEnabled`, { event: c.eventType })
                    : t(`${P}.userConstraintDisabled`, { event: c.eventType })
                  : t(`${P}.userConstraintVersion`, { selector: c.selector })}
              </li>
            ))}
          </ul>
        </div>
      )}

      {blocked.length > 0 && (
        <div
          className="space-y-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-900 dark:text-amber-200"
          data-behavior-blocked-upgrades=""
        >
          <p className="font-medium">{t(`${P}.updateBlockedTitle`)}</p>
          <ul className="space-y-0.5 font-mono">
            {blocked.map((entry, idx) => (
              <li key={`${entry.id}-${entry.candidateVersion}-${idx}`} className="break-words">
                {entry.id}@{entry.candidateVersion}: {entry.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

export function PipelineReleaseSummary({
  view,
  isViewingEditable,
}: {
  view: BotBehaviorsView
  isViewingEditable: boolean
}) {
  const { t } = useTranslation()
  const baseId = view.lock?.base?.id ?? view.repo?.baseId
  const baseVersion = view.lock?.base?.version ?? view.repo?.baseVersion
  const baseSelector = view.lock?.base?.selector ?? view.repo?.baseSelector
  const activeConstraints = (view.constraints ?? []).filter((c) => !c.supersededAt)
  const blocked = view.updateDiagnostic?.blockedUpgrades ?? view.repo?.blockedUpgrades ?? view.lock?.blockedUpgrades ?? []
  const hasSummary = Boolean(baseId || activeConstraints.length > 0 || blocked.length > 0 || view.declaration || !isViewingEditable)

  if (!hasSummary) return null

  return (
    <div className="space-y-2.5" data-pipeline-release-summary="">
      {(baseId || !isViewingEditable) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {baseId && (
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground" data-behavior-base-badge="">
              {t(`${P}.baseLabel`)}: {baseId}{baseVersion ? `@${baseVersion}` : ''}{baseSelector ? ` (${baseSelector})` : ''}
            </span>
          )}
          {!isViewingEditable && (
            <span
              className="inline-flex items-center gap-1 rounded border border-border/70 px-1.5 py-0.5 text-[10px] text-muted-foreground"
              data-behavior-readonly-badge=""
            >
              <Lock className="size-2.5" />
              {t(`${P}.readOnlyPreview`)}
            </span>
          )}
        </div>
      )}

      {activeConstraints.length > 0 && (
        <div className="space-y-1 rounded-md border border-border/70 bg-muted/40 px-2.5 py-2 text-[11px]" data-pipeline-constraints="">
          <p className="font-medium text-foreground">{t(`${P}.userConstraintLabel`)}</p>
          <ul className="space-y-0.5 font-mono text-muted-foreground">
            {activeConstraints.map((c) => (
              <li key={c.id} className="break-words">
                {c.scope === 'event_node'
                  ? `${c.eventType}/${c.behaviorId}: ${c.enabled ? 'enabled' : 'disabled'}`
                  : `${c.behaviorId ?? 'base'}: ${c.selector}`}
              </li>
            ))}
          </ul>
        </div>
      )}

      {view.declaration && (
        <div className="space-y-1">
          <p className="text-[11px] font-medium text-muted-foreground">{t(`${P}.declarationLabel`)}</p>
          <BehaviorCodeCard
            fileName="pipeline.declaration.json"
            isLocal={false}
            value={JSON.stringify(view.declaration, null, 2)}
            language="json"
            defaultOpen={false}
          />
        </div>
      )}
    </div>
  )
}

export function BehaviorRecentRunsList({
  logs,
  selectedItem,
  onClear,
}: {
  logs: BotBehaviorRunLog[]
  selectedItem: BotBehaviorItemView
  onClear?: () => void
}) {
  const { t } = useTranslation()
  const itemLogs = logs
    .filter((log) => log.behaviorId === selectedItem.id && log.eventType === selectedItem.eventType)
    .slice(0, 10)
  if (itemLogs.length === 0) return null
  return (
    <div className="space-y-1.5 border-t border-border/60 pt-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-medium text-muted-foreground">{t(`${P}.recentRuns`)}</p>
        {onClear && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-5 gap-1 px-1.5 text-[10px] text-muted-foreground hover:text-destructive"
            onClick={onClear}
          >
            <Trash2 className="size-2.5" />
            {t(`${P}.clearLogs`)}
          </Button>
        )}
      </div>
      <ul className="space-y-1.5">
        {itemLogs.map((log) => (
          <li key={log.id} className="space-y-1 rounded-md bg-muted/30 px-2 py-1.5 font-mono text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={cn('size-1.5 rounded-full', behaviorStatusDotClass(log.status, true))} />
              <span className="text-foreground">{log.status}</span>
              {log.action && <span className="text-muted-foreground">({log.action})</span>}
              <span className="text-muted-foreground">{log.durationMs}ms</span>
              {log.revisionId && <code title={log.revisionId}>{log.revisionId.slice(0, 12)}</code>}
            </div>
            {log.error && <p className="break-words text-destructive">{log.error}</p>}
            {log.trace && log.trace.length > 0 && (
              <details className="pt-0.5" data-behavior-log-trace="">
                <summary className="cursor-pointer select-none text-[10px] text-muted-foreground hover:text-foreground">
                  trace ({log.trace.length})
                </summary>
                <ul className="mt-1 space-y-0.5 border-l border-border/60 pl-2 text-[10px] text-muted-foreground">
                  {log.trace.map((entry, index) => {
                    const detailText = entry.detail === undefined
                      ? ''
                      : (() => {
                          try {
                            const raw = typeof entry.detail === 'string' ? entry.detail : JSON.stringify(entry.detail)
                            return raw.length > 180 ? `${raw.slice(0, 179)}…` : raw
                          } catch {
                            return String(entry.detail)
                          }
                        })()
                    return (
                      <li key={`${log.id}-t-${index}`} className="break-words">
                        <span className="text-foreground">{entry.kind}</span>
                        {entry.target ? <span> {entry.target}</span> : null}
                        {detailText ? <span className="opacity-80"> — {detailText}</span> : null}
                      </li>
                    )
                  })}
                </ul>
              </details>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
