import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight, Copy, ShieldAlert } from 'lucide-react'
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

const CAPABILITY_GROUPS: ReadonlyArray<{
  key: 'control' | 'gui' | 'ai'
  ids: readonly CapabilityId[]
}> = [
  { key: 'control', ids: ['agent', 'access'] },
  { key: 'gui', ids: ['browser', 'computer', 'device'] },
  { key: 'ai', ids: ['ai.provider'] },
]

const SESSIONS_ONLY_CAPS: CapabilityId[] = ['agent']
const TOOLS_AND_AI_CAPS: CapabilityId[] = ['browser', 'device', 'ai.provider']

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
  onSaveGrants: (grants: GrantDraftItem[], originMember?: string) => void
}) {
  const { t } = useTranslation()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [expandedOrigins, setExpandedOrigins] = useState<Record<string, boolean>>({})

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

  const forwardableOrigins = useMemo(() => {
    const origins = new Map<string, {
      key: string
      name: string
      kind: 'node' | 'desktop'
      activeCaps: Map<string, Record<string, unknown> | null>
    }>()
    for (const member of props.otherMembers) {
      if (!member.key || member.entry || member.kind === 'phone') continue
      if (member.key.toLowerCase() === props.memberFingerprint.toLowerCase()) continue
      origins.set(member.key.toLowerCase(), {
        key: member.key,
        name: member.name,
        kind: member.kind === 'node' ? 'node' : 'desktop',
        activeCaps: new Map(),
      })
    }
    for (const row of props.passedOnGrants) {
      if (!row.passedOn?.originKey) continue
      const originKey = row.passedOn.originKey
      const id = originKey.toLowerCase()
      let entry = origins.get(id)
      if (!entry) {
        entry = {
          key: originKey,
          name: row.passedOn.origin,
          kind: 'node',
          activeCaps: new Map(),
        }
        origins.set(id, entry)
      }
      if (row.capability === '*') {
        for (const cap of capabilitiesInEverything()) entry.activeCaps.set(cap, null)
      } else {
        entry.activeCaps.set(row.capability, parseScope(row.scope))
      }
    }
    return [...origins.values()]
  }, [props.otherMembers, props.memberFingerprint, props.passedOnGrants])

  const emitOriginMap = (originKey: string, next: Map<string, Record<string, unknown> | null>) => {
    const items: GrantDraftItem[] = [...next.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([capability, scope]) => ({ capability, scope }))
    props.onSaveGrants(items, originKey)
  }

  const toggleOriginEnabled = (
    origin: { key: string; kind: 'node' | 'desktop' },
    enabled: boolean,
  ) => {
    if (!enabled) {
      props.onSaveGrants([], origin.key)
      return
    }
    const defaultCaps: CapabilityId[] = origin.kind === 'node'
      ? ['agent', 'ai.provider']
      : capabilitiesInEverything()
    props.onSaveGrants(
      defaultCaps.map((capability) => ({ capability, scope: null })),
      origin.key,
    )
  }

  const toggleOriginCapability = (
    origin: { key: string; activeCaps: Map<string, Record<string, unknown> | null> },
    capId: CapabilityId,
    enabled: boolean,
  ) => {
    const next = new Map(origin.activeCaps)
    if (enabled) next.set(capId, null)
    else next.delete(capId)
    emitOriginMap(origin.key, next)
  }

  const matchesPreset = (caps: readonly CapabilityId[]) => {
    if (activeMap.size !== caps.length) return false
    return caps.every((cap) => activeMap.has(cap))
  }

  const fullControlCaps = capabilitiesInEverything()
  const activeDownstreamCount = forwardableOrigins.filter((o) => o.activeCaps.size > 0).length

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label={t('settings.remote.mesh.grants.title')}>
        <Button
          size="sm"
          variant={matchesPreset(fullControlCaps) ? 'default' : 'outline'}
          className="h-8 justify-start px-2.5 text-xs"
          disabled={props.busy}
          onClick={() => applyPreset(fullControlCaps)}
        >
          {t('settings.remote.mesh.grants.presets.fullControl')}
        </Button>
        <Button
          size="sm"
          variant={matchesPreset(SESSIONS_ONLY_CAPS) ? 'default' : 'outline'}
          className="h-8 justify-start px-2.5 text-xs"
          disabled={props.busy}
          onClick={() => applyPreset(SESSIONS_ONLY_CAPS)}
        >
          {t('settings.remote.mesh.grants.presets.sessionsOnly')}
        </Button>
        <Button
          size="sm"
          variant={matchesPreset(TOOLS_AND_AI_CAPS) ? 'default' : 'outline'}
          className="h-8 justify-start px-2.5 text-xs"
          disabled={props.busy}
          onClick={() => applyPreset(TOOLS_AND_AI_CAPS)}
        >
          {t('settings.remote.mesh.grants.presets.toolsAndDictation')}
        </Button>
        <Button
          size="sm"
          variant={activeMap.size === 0 ? 'secondary' : 'outline'}
          className="h-8 justify-start px-2.5 text-xs text-muted-foreground"
          disabled={props.busy || activeMap.size === 0}
          onClick={() => applyPreset([])}
        >
          {t('settings.remote.mesh.grants.presets.clearAll')}
        </Button>
      </div>

      <button
        type="button"
        aria-expanded={detailsOpen}
        onClick={() => setDetailsOpen((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/50 bg-muted/20 px-3 py-2 text-left transition-colors hover:bg-muted/35"
      >
        <div className="min-w-0">
          <div className="text-xs font-medium text-foreground">
            {t('settings.remote.mesh.grants.customDetailsTitle')}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {t('settings.remote.mesh.grants.customDetailsSummary', {
              caps: activeMap.size,
              downstream: activeDownstreamCount,
            })}
          </div>
        </div>
        {detailsOpen ? (
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
        )}
      </button>

      {detailsOpen && (
        <div className="space-y-3 pt-0.5">
          {copyTargets.length > 0 && (
            <div className="flex justify-end">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="ghost" className="h-6 gap-1 px-2 text-[11px] text-muted-foreground" disabled={props.busy}>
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
            </div>
          )}

          <TooltipProvider delayDuration={200}>
            <div className="space-y-3">
              {CAPABILITY_GROUPS.map((group) => (
                <div key={group.key} className="space-y-1">
                  <div className="px-0.5 text-[11px] font-medium text-muted-foreground">
                    {t(`settings.remote.mesh.grants.groups.${group.key}`)}
                  </div>
                  <div className="divide-y divide-border/40 rounded-lg border border-border/50 bg-muted/20">
                    {group.ids.map((capId) => {
                      const def = capInfoMap.get(capId)
                      const active = activeMap.get(capId)
                      const enabled = Boolean(active)
                      const label = t(`settings.remote.mesh.grants.capabilityNames.${capId}`)
                      return (
                        <div key={capId} className="flex items-center justify-between gap-3 px-3 py-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-foreground">{label}</span>
                            {def?.fullTrust && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span
                                    tabIndex={0}
                                    aria-label={t('settings.remote.mesh.grants.fullTrustBadge')}
                                    className="inline-flex shrink-0 items-center text-warning"
                                  >
                                    <ShieldAlert className="size-3.5" />
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent className="max-w-xs">
                                  {t('settings.remote.mesh.grants.fullTrustHint')} {def.reason}
                                </TooltipContent>
                              </Tooltip>
                            )}
                          </div>
                          <Switch
                            checked={enabled}
                            disabled={props.busy}
                            aria-label={label}
                            onCheckedChange={(checked) => toggleCapability(capId, checked)}
                          />
                        </div>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          </TooltipProvider>

          {forwardableOrigins.length > 0 && (
            <div className="space-y-2 border-t border-border/40 pt-3" data-mesh-forwarded-grants="">
              <div>
                <div className="px-0.5 text-xs font-semibold text-foreground">
                  {t('settings.remote.mesh.grants.forwardedTitle')}
                </div>
                <p className="mt-0.5 px-0.5 text-[11px] text-muted-foreground">
                  {t('settings.remote.mesh.grants.forwardedDescription', { name: props.memberName })}
                </p>
              </div>
              <div className="divide-y divide-border/40 rounded-lg border border-border/50 bg-muted/20">
                {forwardableOrigins.map((origin) => {
                  const enabled = origin.activeCaps.size > 0
                  const expanded = expandedOrigins[origin.key] === true
                  const capIds: readonly CapabilityId[] = origin.kind === 'node'
                    ? ['agent', 'ai.provider']
                    : capabilitiesInEverything()
                  return (
                    <div key={origin.key} className="px-3 py-2" data-forwarded-origin={origin.key}>
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          className="flex min-w-0 items-center gap-1.5 text-left"
                          onClick={() => setExpandedOrigins((prev) => ({ ...prev, [origin.key]: !expanded }))}
                        >
                          {expanded ? (
                            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                          ) : (
                            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                          )}
                          <span className="truncate text-xs font-medium text-foreground">{origin.name}</span>
                          <Badge variant="outline" className="h-4 shrink-0 px-1.5 text-[10px]">
                            {origin.kind === 'node'
                              ? t('settings.remote.mesh.grants.originNode')
                              : t('settings.remote.mesh.grants.originDesktop')}
                          </Badge>
                        </button>
                        <Switch
                          checked={enabled}
                          disabled={props.busy}
                          aria-label={origin.name}
                          onCheckedChange={(checked) => toggleOriginEnabled(origin, checked)}
                        />
                      </div>
                      {expanded && (
                        <div className="mt-2 space-y-1.5 border-t border-border/30 pt-2 pl-5">
                          {capIds.map((capId) => {
                            const capEnabled = origin.activeCaps.has(capId)
                            const capLabel = t(`settings.remote.mesh.grants.capabilityNames.${capId}`)
                            return (
                              <div key={capId} className="flex items-center justify-between gap-2 py-0.5">
                                <span className="truncate text-[11px] text-muted-foreground">{capLabel}</span>
                                <Switch
                                  checked={capEnabled}
                                  disabled={props.busy}
                                  aria-label={`${origin.name} ${capLabel}`}
                                  onCheckedChange={(checked) => toggleOriginCapability(origin, capId, checked)}
                                />
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
