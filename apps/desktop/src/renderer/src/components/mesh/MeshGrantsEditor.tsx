import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy, ShieldAlert } from 'lucide-react'
import {
  CAPABILITIES,
  capabilitiesInEverything,
  type CapabilityId,
} from '@superone/shared/environment/capability-catalog'
import type { MeshDevice, MeshGrantRow } from '@superone/shared/mesh/devices-view'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { Switch } from '@superone/ui/components/ui/switch'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@superone/ui/components/ui/tooltip'
import { cn } from '@superone/ui/lib/utils'

const CAPABILITY_GROUPS: ReadonlyArray<{
  key: 'control' | 'gui' | 'ai' | 'app' | 'system'
  ids: readonly CapabilityId[]
}> = [
  { key: 'control', ids: ['session', 'project', 'fs.read', 'fs.write', 'git', 'terminal', 'settings', 'provider', 'automation', 'access'] },
  { key: 'gui', ids: ['browser', 'computer', 'device'] },
  { key: 'ai', ids: ['speech.transcribe', 'speech.generate', 'media.image', 'media.video', 'model.chat'] },
  { key: 'app', ids: ['miniapp', 'mcpApps', 'widget'] },
  { key: 'system', ids: ['machine', 'forward'] },
]

const HARNESS_CHOICES = ['claude', 'codex', 'opencode', 'cursor', 'acp'] as const
const DEVICE_KIND_CHOICES = ['ios', 'android'] as const

const SESSIONS_ONLY_CAPS: CapabilityId[] = ['session', 'project', 'fs.read', 'machine']
const TOOLS_AND_DICTATION_CAPS: CapabilityId[] = ['browser', 'device', 'speech.transcribe', 'speech.generate', 'media.image', 'machine']

export interface GrantDraftItem {
  capability: string
  scope?: Record<string, unknown> | null
}

function parseScope(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

export function MeshGrantsEditor(props: {
  memberName: string
  memberFingerprint: string
  grants: MeshGrantRow[]
  passedOnGrants: MeshGrantRow[]
  otherMembers: MeshDevice[]
  allGrants: MeshGrantRow[]
  busy: boolean
  onSaveGrants: (grants: GrantDraftItem[]) => void
}) {
  const { t } = useTranslation()

  const activeMap = useMemo(() => {
    const map = new Map<string, { scope: Record<string, unknown> | null; writtenBy: string }>()
    const hasWildcard = props.grants.some((g) => g.capability === '*')
    if (hasWildcard) {
      const wildcardRow = props.grants.find((g) => g.capability === '*')!
      for (const cap of capabilitiesInEverything()) {
        map.set(cap, { scope: null, writtenBy: wildcardRow.writtenBy })
      }
    }
    for (const row of props.grants) {
      if (row.capability === '*') continue
      map.set(row.capability, { scope: parseScope(row.scope), writtenBy: row.writtenBy })
    }
    return map
  }, [props.grants])

  const emitMap = (next: Map<string, Record<string, unknown> | null>) => {
    const items: GrantDraftItem[] = [...next.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([capability, scope]) => ({ capability, scope }))
    props.onSaveGrants(items)
  }

  const currentScopeMap = (): Map<string, Record<string, unknown> | null> => {
    const next = new Map<string, Record<string, unknown> | null>()
    for (const [cap, info] of activeMap) next.set(cap, info.scope)
    return next
  }

  const toggleCapability = (capability: CapabilityId, enabled: boolean) => {
    const next = currentScopeMap()
    if (enabled) next.set(capability, null)
    else next.delete(capability)
    emitMap(next)
  }

  const toggleScopeValue = (capability: CapabilityId, field: 'harness' | 'deviceKind', value: string) => {
    const next = currentScopeMap()
    const current = next.get(capability)
    const existing = Array.isArray(current?.[field])
      ? (current![field] as unknown[]).filter((x): x is string => typeof x === 'string')
      : []
    const updated = existing.includes(value)
      ? existing.filter((x) => x !== value)
      : [...existing, value]
    next.set(capability, updated.length > 0 ? { ...(current ?? {}), [field]: updated } : null)
    emitMap(next)
  }

  const applyPreset = (caps: readonly CapabilityId[]) => {
    const next = new Map<string, Record<string, unknown> | null>()
    for (const cap of caps) next.set(cap, null)
    emitMap(next)
  }

  const copyFromMember = (sourceFingerprint: string) => {
    const sourceRows = props.allGrants.filter(
      (row) => row.memberFingerprint?.toLowerCase() === sourceFingerprint.toLowerCase() && !row.passedOn,
    )
    const next = new Map<string, Record<string, unknown> | null>()
    for (const row of sourceRows) {
      if (row.capability === '*') {
        for (const cap of capabilitiesInEverything()) next.set(cap, null)
      } else {
        next.set(row.capability, parseScope(row.scope))
      }
    }
    emitMap(next)
  }

  const capInfoMap = useMemo(() => new Map(CAPABILITIES.map((c) => [c.id, c])), [])
  const copyTargets = props.otherMembers.filter(
    (m) => m.key && m.key.toLowerCase() !== props.memberFingerprint.toLowerCase() && !m.entry,
  )

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            disabled={props.busy}
            onClick={() => applyPreset(capabilitiesInEverything())}
          >
            {t('settings.remote.mesh.grants.presets.fullControl')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            disabled={props.busy}
            onClick={() => applyPreset(SESSIONS_ONLY_CAPS)}
          >
            {t('settings.remote.mesh.grants.presets.sessionsOnly')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            disabled={props.busy}
            onClick={() => applyPreset(TOOLS_AND_DICTATION_CAPS)}
          >
            {t('settings.remote.mesh.grants.presets.toolsAndDictation')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs text-muted-foreground"
            disabled={props.busy || activeMap.size === 0}
            onClick={() => applyPreset([])}
          >
            {t('settings.remote.mesh.grants.presets.clearAll')}
          </Button>
        </div>
        {copyTargets.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" disabled={props.busy}>
                <Copy className="size-3" />
                {t('settings.remote.mesh.grants.copyFrom')}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {copyTargets.map((target) => (
                <DropdownMenuItem key={target.key} onClick={() => copyFromMember(target.key!)}>
                  {target.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <TooltipProvider delayDuration={200}>
        <div className="space-y-3">
          {CAPABILITY_GROUPS.map((group) => (
            <div key={group.key} className="rounded-lg border border-border/60 bg-background/60">
              <div className="border-b border-border/50 px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
                {t(`settings.remote.mesh.grants.groups.${group.key}`)}
              </div>
              <div className="divide-y divide-border/40">
                {group.ids.map((capId) => {
                  const def = capInfoMap.get(capId)
                  const active = activeMap.get(capId)
                  const enabled = Boolean(active)
                  const scopeField = capId === 'session' ? 'harness' : capId === 'device' ? 'deviceKind' : null
                  const scopeChoices = capId === 'session' ? HARNESS_CHOICES : capId === 'device' ? DEVICE_KIND_CHOICES : null
                  const activeScopeValues = scopeField && active?.scope && Array.isArray(active.scope[scopeField])
                    ? (active.scope[scopeField] as unknown[]).filter((v): v is string => typeof v === 'string')
                    : []
                  return (
                    <div key={capId} className="px-3 py-2">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-medium text-foreground">
                              {t(`settings.remote.mesh.grants.capabilityNames.${capId}`)}
                            </span>
                            <span className="font-mono text-[10px] text-muted-foreground">{capId}</span>
                            {def?.fullTrust && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Badge variant="outline" className="h-4 gap-0.5 border-warning/40 bg-warning/10 px-1.5 text-[10px] font-normal text-warning">
                                    <ShieldAlert className="size-2.5" />
                                    {t('settings.remote.mesh.grants.fullTrustBadge')}
                                  </Badge>
                                </TooltipTrigger>
                                <TooltipContent className="max-w-xs">
                                  {t('settings.remote.mesh.grants.fullTrustHint')} {def.reason}
                                </TooltipContent>
                              </Tooltip>
                            )}
                          </div>
                          {active?.writtenBy && (
                            <p className="mt-0.5 text-[11px] text-muted-foreground">
                              {t('settings.remote.mesh.grants.writtenBy', { name: active.writtenBy })}
                            </p>
                          )}
                        </div>
                        <Switch
                          checked={enabled}
                          disabled={props.busy}
                          aria-label={t(`settings.remote.mesh.grants.capabilityNames.${capId}`)}
                          onCheckedChange={(checked) => toggleCapability(capId, checked)}
                        />
                      </div>
                      {enabled && scopeField && scopeChoices && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] text-muted-foreground">
                            {scopeField === 'harness'
                              ? t('settings.remote.mesh.grants.scopeHarnesses')
                              : t('settings.remote.mesh.grants.scopeDeviceKinds')}:
                          </span>
                          <button
                            type="button"
                            disabled={props.busy}
                            onClick={() => {
                              const next = currentScopeMap()
                              next.set(capId, null)
                              emitMap(next)
                            }}
                            className={cn(
                              'rounded-full border px-2 py-0.5 text-[11px] transition-colors',
                              activeScopeValues.length === 0
                                ? 'border-primary bg-primary/10 text-primary'
                                : 'border-border text-muted-foreground hover:bg-muted',
                            )}
                          >
                            {t('settings.remote.mesh.grants.scopeAll')}
                          </button>
                          {scopeChoices.map((choice) => {
                            const selected = activeScopeValues.includes(choice)
                            return (
                              <button
                                key={choice}
                                type="button"
                                disabled={props.busy}
                                onClick={() => toggleScopeValue(capId, scopeField, choice)}
                                className={cn(
                                  'rounded-full border px-2 py-0.5 font-mono text-[11px] transition-colors',
                                  selected
                                    ? 'border-primary bg-primary/10 text-primary'
                                    : 'border-border text-muted-foreground hover:bg-muted',
                                )}
                              >
                                {choice}
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      </TooltipProvider>

      {props.passedOnGrants.length > 0 && (
        <div className="rounded-lg border border-border/60 bg-muted/30 p-3">
          <div className="mb-2 text-xs font-medium text-foreground">
            {t('settings.remote.mesh.grants.passedOnTitle')}
          </div>
          <ul className="space-y-1.5">
            {props.passedOnGrants.map((grant, idx) => (
              <li
                key={`${grant.capability}-${grant.passedOn?.origin ?? ''}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <span className="font-mono text-foreground">{grant.capability}</span>
                {grant.passedOn && (
                  <span className="text-muted-foreground">
                    {t('settings.remote.mesh.grants.passedOnPath')}: {grant.passedOn.path}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
