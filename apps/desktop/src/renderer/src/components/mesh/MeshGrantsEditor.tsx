import { useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight, Copy, Lock, LockOpen, ShieldAlert, TriangleAlert } from 'lucide-react'
import {
  CAPABILITY_BY_ID,
  CAPABILITY_IDS,
  capabilitiesInEverything,
  type CapabilityId,
} from '@superone/shared/environment/capability-catalog'
import { grantScopeFor } from '@superone/shared/environment/capability-scope'
import { normalizeSessionHarnessId } from '@superone/shared/environment/harness-installation'
import type { MeshDevice, MeshGrantRow, MeshHeldCapability } from '@superone/shared/mesh/devices-view'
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

export interface GrantDraftItem {
  capability: string
  scope?: Record<string, unknown> | null
}

type Scope = Record<string, unknown> | null
type GrantMap = Map<string, Scope>

/** Everything `*` covers; `access` (admin) is never part of it and keeps its own switch. */
const EVERYTHING: readonly CapabilityId[] = capabilitiesInEverything()
const ADMIN: CapabilityId = 'access'

function parseScope(raw: string | null): Scope {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

/** A grant row set as capability → scope, with `*` spelled out. */
function grantMap(rows: readonly MeshGrantRow[]): GrantMap {
  const map: GrantMap = new Map()
  for (const row of rows) {
    if (row.capability === '*') {
      for (const cap of EVERYTHING) if (!map.has(cap)) map.set(cap, null)
    } else {
      map.set(row.capability, parseScope(row.scope))
    }
  }
  return map
}

function toItems(map: GrantMap): GrantDraftItem[] {
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([capability, scope]) => ({ capability, scope }))
}

function unscoped(scope: Scope): boolean {
  return !scope || Object.keys(scope).length === 0
}

function harnessScope(scope: Scope): string[] | null {
  const value = scope?.harness
  if (Array.isArray(value)) return value.map(String)
  if (typeof value === 'string' && value !== '*') return [value]
  return null
}

/** Without `harness`, or with it set to all; other dimensions on the scope are kept. */
function withHarness(scope: Scope, harness: string[] | null): Scope {
  const rest = { ...(scope ?? {}) }
  delete rest.harness
  if (harness) rest.harness = harness
  return Object.keys(rest).length > 0 ? rest : null
}

/** One capability this device holds from an origin, as it can be passed on. */
interface HeldStep { scope: Scope; path: string[]; reachable: boolean }

/** A member this device holds capabilities from, with the steps it passes on to the edited member. */
interface PassOnOrigin {
  key: string
  name: string
  kind: MeshDevice['kind']
  /** What this device holds from the origin now; empty when the chain is gone. */
  held: Map<CapabilityId, HeldStep>
  /** The steps written for the edited member, and whether each is still covered by a chain. */
  active: Map<string, { scope: Scope; held: boolean }>
}

export function MeshGrantsEditor(props: {
  memberName: string
  memberFingerprint: string
  grants: MeshGrantRow[]
  passedOnGrants: MeshGrantRow[]
  otherMembers: MeshDevice[]
  allGrants: MeshGrantRow[]
  /** What this device holds from other members; only that can be passed on. Absent hides the section. */
  held?: readonly MeshHeldCapability[]
  /** Harnesses on this device, offered as Agent scope; absent hides the picker. */
  harnessIds?: readonly string[]
  busy: boolean
  onSaveGrants: (grants: GrantDraftItem[], originMember?: string) => void
  /** Owner or admin of the mesh: holds `access` from its role, without a written grant. */
  adminRole?: boolean
  /** Local limits (docs/proposals/device-mesh.md §8): off on this device for everyone, and blocked for this member. */
  deviceDisabled?: readonly string[]
  blocked?: readonly string[]
  onSetBlocked?: (blocked: string[]) => void
}) {
  const { t } = useTranslation()
  const [customizing, setCustomizing] = useState(false)
  const [harnessOpen, setHarnessOpen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [expandedOrigins, setExpandedOrigins] = useState<Record<string, boolean>>({})

  const active = useMemo(() => grantMap(props.grants), [props.grants])
  const grantsEverything = EVERYTHING.every((cap) => active.has(cap) && unscoped(active.get(cap) ?? null))
  // Switching off only reveals the rows; the saved grants change with the first row edited.
  const fullControl = grantsEverything && !customizing

  const harnessOptions = useMemo(() => {
    const ids = new Set<string>()
    for (const raw of props.harnessIds ?? []) {
      const id = normalizeSessionHarnessId(raw)
      if (id) ids.add(id)
    }
    return [...ids]
  }, [props.harnessIds])

  const save = (next: GrantMap) => props.onSaveGrants(toItems(next))
  const deviceDisabled = new Set(props.deviceDisabled ?? [])
  const blocked = new Set(props.blocked ?? [])
  const setBlocked = (capability: CapabilityId, block: boolean) => {
    const next = new Set(blocked)
    if (block) next.add(capability)
    else next.delete(capability)
    props.onSetBlocked?.([...next])
  }

  const setFullControl = (enabled: boolean) => {
    if (!enabled) {
      setCustomizing(true)
      return
    }
    setCustomizing(false)
    const next: GrantMap = new Map()
    for (const cap of EVERYTHING) next.set(cap, null)
    if (active.has(ADMIN)) next.set(ADMIN, active.get(ADMIN) ?? null)
    save(next)
  }

  const toggleCapability = (capability: CapabilityId, enabled: boolean) => {
    const next: GrantMap = new Map(active)
    if (enabled) next.set(capability, null)
    else next.delete(capability)
    save(next)
  }

  const agentHarness = harnessScope(active.get('agent') ?? null)
  const setAgentHarness = (harness: string[] | null) => {
    const next: GrantMap = new Map(active)
    next.set('agent', withHarness(active.get('agent') ?? null, harness))
    save(next)
  }
  const toggleHarness = (id: string) => {
    const current = agentHarness ?? []
    const picked = current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    // Every harness picked is the same as no limit; none picked is not offered.
    setAgentHarness(picked.length >= harnessOptions.length ? null : picked)
  }

  const copyTargets = props.otherMembers.filter(
    (m) => m.key && m.key.toLowerCase() !== props.memberFingerprint.toLowerCase() && !m.entry,
  )
  const copyFromMember = (sourceFingerprint: string) => {
    const rows = props.allGrants.filter(
      (row) => row.memberFingerprint?.toLowerCase() === sourceFingerprint.toLowerCase() && !row.passedOn,
    )
    save(grantMap(rows))
  }

  const passOnOrigins = useMemo(() => {
    const member = props.memberFingerprint.toLowerCase()
    const origins = new Map<string, PassOnOrigin>()
    const originOf = (key: string, name: string): PassOnOrigin => {
      const id = key.toLowerCase()
      let entry = origins.get(id)
      if (!entry) {
        const kind = props.otherMembers.find((row) => row.key?.toLowerCase() === id)?.kind ?? 'node'
        entry = { key, name, kind, held: new Map(), active: new Map() }
        origins.set(id, entry)
      }
      return entry
    }
    // `held` lists open links first and then the shortest way, so the first step found for a capability is the one calls take.
    for (const row of props.held ?? []) {
      // A step never goes back to its provider or to a member already on its way.
      if (row.pathKeys.some((key) => key.toLowerCase() === member)) continue
      const entry = originOf(row.originKey, row.origin)
      const grant = { capability: row.capability, scope: parseScope(row.scope) }
      for (const capId of row.capability === '*' ? EVERYTHING : [row.capability as CapabilityId]) {
        if (!CAPABILITY_BY_ID.has(capId) || entry.held.has(capId)) continue
        entry.held.set(capId, { scope: grantScopeFor(grant, capId), path: row.path, reachable: row.reachable })
      }
    }
    for (const row of props.passedOnGrants) {
      if (!row.passedOn?.originKey) continue
      originOf(row.passedOn.originKey, row.passedOn.origin).active.set(row.capability, { scope: parseScope(row.scope), held: row.passedOn.held !== false })
    }
    return [...origins.values()]
  }, [props.held, props.otherMembers, props.memberFingerprint, props.passedOnGrants])

  /** Write the steps passed on from one origin: the ones kept as they are, the ones added at the scope this device holds. */
  const savePassedOn = (origin: PassOnOrigin, capabilities: readonly string[]) => {
    props.onSaveGrants(capabilities.map((capability) => ({
      capability,
      scope: origin.active.get(capability)?.scope ?? origin.held.get(capability as CapabilityId)?.scope ?? null,
    })), origin.key)
  }
  const togglePassedOn = (origin: PassOnOrigin, capability: string, enabled: boolean) => {
    const kept = [...origin.active.keys()].filter((id) => id !== capability)
    savePassedOn(origin, enabled ? [...kept, capability] : kept)
  }

  const showAdvanced = passOnOrigins.length > 0 || copyTargets.length > 0
  const visibleCapabilities = fullControl ? [ADMIN] : CAPABILITY_IDS

  const capabilityRow = (capId: CapabilityId) => {
    const label = t(`settings.remote.mesh.grants.capabilityNames.${capId}`)
    const offOnDevice = deviceDisabled.has(capId)
    const isBlocked = blocked.has(capId)
    const fromRole = capId === ADMIN && props.adminRole === true && !active.has(capId)
    const enabled = (active.has(capId) || fromRole) && !offOnDevice && !isBlocked
    const locked = offOnDevice || isBlocked
    const def = CAPABILITY_BY_ID.get(capId)
    const note = offOnDevice
      ? t('settings.remote.mesh.grants.offOnDevice')
      : isBlocked
        ? t('settings.remote.mesh.grants.blockedOnDevice')
        : fromRole
          ? t('settings.remote.mesh.grants.fromAdminRole')
          : null
    const scopable = capId === 'agent' && enabled && harnessOptions.length > 0
    return (
      <div key={capId} data-mesh-capability={capId}>
        <div className="flex items-center justify-between gap-3 px-3 py-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <span className="truncate">{label}</span>
              {def?.fullTrust && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span tabIndex={0} aria-label={t('settings.remote.mesh.grants.fullTrustBadge')} className="inline-flex shrink-0 text-warning">
                      <ShieldAlert className="size-3.5" />
                    </span>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs">{t('settings.remote.mesh.grants.fullTrustHint')}</TooltipContent>
                </Tooltip>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {t(`settings.remote.mesh.grants.capabilityDescriptions.${capId}`)}
            </p>
            {note && (
              <p className={cn('mt-0.5 flex items-center gap-1 text-[11px]', locked ? 'text-warning' : 'text-muted-foreground')}>
                {locked && <Lock className="size-3" />}
                {note}
              </p>
            )}
            {scopable && (
              <button
                type="button"
                aria-expanded={harnessOpen}
                className="mt-1 flex items-center gap-1 text-[11px] text-foreground hover:text-primary"
                onClick={() => setHarnessOpen((prev) => !prev)}
              >
                {t('settings.remote.mesh.grants.scopeHarnesses')}: {agentHarness ? agentHarness.join(', ') : t('settings.remote.mesh.grants.scopeAll')}
                {harnessOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
              </button>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {props.onSetBlocked && !offOnDevice && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="icon"
                    variant="ghost"
                    className={cn('size-6', isBlocked ? 'text-warning' : 'text-muted-foreground')}
                    aria-pressed={isBlocked}
                    aria-label={t(isBlocked ? 'settings.remote.mesh.grants.unblock' : 'settings.remote.mesh.grants.block', { capability: label })}
                    disabled={props.busy}
                    onClick={() => setBlocked(capId, !isBlocked)}
                  >
                    {isBlocked ? <Lock className="size-3.5" /> : <LockOpen className="size-3.5" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent className="max-w-xs">{t('settings.remote.mesh.grants.blockHint')}</TooltipContent>
              </Tooltip>
            )}
            <Switch
              checked={enabled}
              disabled={props.busy || locked}
              aria-label={label}
              // The role's `access` has no grant to delete: switching it off blocks it here.
              onCheckedChange={(checked) => (fromRole && !checked ? setBlocked(capId, true) : toggleCapability(capId, checked))}
            />
          </div>
        </div>
        {scopable && harnessOpen && (
          <div className="flex flex-wrap gap-1.5 px-3 pb-2.5" role="group" aria-label={t('settings.remote.mesh.grants.scopeHarnesses')}>
            <ScopePill selected={!agentHarness} disabled={props.busy} onClick={() => setAgentHarness(null)}>
              {t('settings.remote.mesh.grants.scopeAll')}
            </ScopePill>
            {harnessOptions.map((id) => {
              const selected = agentHarness?.includes(id) === true
              return (
                <ScopePill
                  key={id}
                  mono
                  selected={selected}
                  // The last one picked stays: an empty list would grant Agent with no harness.
                  disabled={props.busy || (selected && agentHarness?.length === 1)}
                  onClick={() => toggleHarness(id)}
                >
                  {id}
                </ScopePill>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  return (
    <TooltipProvider delayDuration={200}>
      <div className="space-y-2.5" data-mesh-grants-editor="">
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border/50 bg-muted/20 px-3 py-2.5">
          <div className="min-w-0">
            <div className="text-xs font-medium text-foreground">{t('settings.remote.mesh.grants.fullControl')}</div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">{t('settings.remote.mesh.grants.fullControlDescription')}</p>
          </div>
          <Switch
            checked={fullControl}
            disabled={props.busy}
            aria-label={t('settings.remote.mesh.grants.fullControl')}
            onCheckedChange={setFullControl}
          />
        </div>

        <div className="divide-y divide-border/40 rounded-lg border border-border/50 bg-muted/20">
          {visibleCapabilities.map(capabilityRow)}
        </div>

        {showAdvanced && (
          <div className="pt-1">
            <button
              type="button"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((prev) => !prev)}
              className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {advancedOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              {t('settings.remote.mesh.grants.advancedTitle')}
            </button>
            {advancedOpen && (
              <div className="mt-2 space-y-2.5">
                {copyTargets.length > 0 && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled={props.busy}>
                        <Copy className="size-3" />
                        {t('settings.remote.mesh.grants.copyFrom')}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      {copyTargets.map((target) => (
                        <DropdownMenuItem key={target.key} onClick={() => copyFromMember(target.key!)}>
                          {target.name}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                {passOnOrigins.length > 0 && (
                  <div className="space-y-1.5" data-mesh-forwarded-grants="">
                    <div className="px-0.5">
                      <div className="text-xs font-medium text-foreground">{t('settings.remote.mesh.grants.forwardedTitle')}</div>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {t('settings.remote.mesh.grants.forwardedDescription', { name: props.memberName })}
                      </p>
                    </div>
                    <div className="divide-y divide-border/40 rounded-lg border border-border/50 bg-muted/20">
                      {passOnOrigins.map((origin) => {
                        const expanded = expandedOrigins[origin.key] === true
                        // Steps whose chain is gone stay listed so they can be removed.
                        const rows = [...new Set<string>([...origin.held.keys(), ...origin.active.keys()])]
                        const way = [...origin.held.values()][0]
                        // `access` is passed on only by name, never with the rest.
                        const together = [...origin.held.keys()].filter((capId) => capId !== ADMIN)
                        return (
                          <div key={origin.key} className="px-3 py-2" data-forwarded-origin={origin.key}>
                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                aria-expanded={expanded}
                                className="flex min-w-0 items-center gap-1.5 text-left"
                                onClick={() => setExpandedOrigins((prev) => ({ ...prev, [origin.key]: !expanded }))}
                              >
                                {expanded
                                  ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                                  : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
                                <span className="truncate text-xs font-medium text-foreground">{origin.name}</span>
                                <Badge variant="outline" className="h-4 shrink-0 px-1.5 text-[10px]">
                                  {origin.kind === 'node'
                                    ? t('settings.remote.mesh.grants.originNode')
                                    : t('settings.remote.mesh.grants.originDesktop')}
                                </Badge>
                              </button>
                              <Switch
                                checked={origin.active.size > 0}
                                disabled={props.busy || (origin.active.size === 0 && together.length === 0)}
                                aria-label={origin.name}
                                onCheckedChange={(checked) => savePassedOn(origin, checked ? together : [])}
                              />
                            </div>
                            {way ? (
                              <p className="mt-1 pl-5 text-[11px] text-muted-foreground" data-forwarded-path="">
                                {t('settings.remote.mesh.grants.heldThrough', { path: [...way.path, props.memberName].join(' → ') })}
                                {!way.reachable && ` · ${t('settings.remote.mesh.grants.heldUnreachable')}`}
                              </p>
                            ) : (
                              <p className="mt-1 flex items-center gap-1 pl-5 text-[11px] text-warning" data-forwarded-not-held="">
                                <TriangleAlert className="size-3 shrink-0" />
                                {t('settings.remote.mesh.grants.notHeld', { name: origin.name })}
                              </p>
                            )}
                            {expanded && (
                              <div className="mt-2 space-y-1.5 border-t border-border/30 pt-2 pl-5">
                                {rows.map((capId) => {
                                  const capLabel = t(`settings.remote.mesh.grants.capabilityNames.${capId}`, { defaultValue: capId })
                                  const step = origin.active.get(capId)
                                  const held = origin.held.get(capId as CapabilityId)
                                  const harness = harnessScope(step?.scope ?? held?.scope ?? null)
                                  const lost = step !== undefined && (!step.held || !held)
                                  return (
                                    <div key={capId} className="flex items-center justify-between gap-2 py-0.5" data-forwarded-capability={capId}>
                                      <div className="min-w-0">
                                        <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                                          <span className="truncate">{capLabel}</span>
                                          {CAPABILITY_BY_ID.get(capId as CapabilityId)?.fullTrust && (
                                            <Tooltip>
                                              <TooltipTrigger asChild>
                                                <span tabIndex={0} aria-label={t('settings.remote.mesh.grants.fullTrustBadge')} className="inline-flex shrink-0 text-warning">
                                                  <ShieldAlert className="size-3" />
                                                </span>
                                              </TooltipTrigger>
                                              <TooltipContent className="max-w-xs">{t('settings.remote.mesh.grants.fullTrustHint')}</TooltipContent>
                                            </Tooltip>
                                          )}
                                        </span>
                                        {harness && (
                                          <span className="block truncate font-mono text-[10px] text-muted-foreground/80">
                                            {t('settings.remote.mesh.grants.scopeHarnesses')}: {harness.join(', ')}
                                          </span>
                                        )}
                                        {lost && (
                                          <span className="block truncate text-[10px] text-warning">
                                            {t('settings.remote.mesh.grants.stepNotCovered')}
                                          </span>
                                        )}
                                      </div>
                                      <Switch
                                        checked={step !== undefined}
                                        disabled={props.busy || (!step && !held)}
                                        aria-label={`${origin.name} ${capLabel}`}
                                        onCheckedChange={(checked) => togglePassedOn(origin, capId, checked)}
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
        )}
      </div>
    </TooltipProvider>
  )
}

function ScopePill(props: { selected: boolean; disabled: boolean; mono?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={props.selected}
      disabled={props.disabled}
      onClick={props.onClick}
      className={cn(
        'rounded-full border px-2.5 py-0.5 text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-60',
        props.mono && 'font-mono',
        props.selected
          ? 'border-primary/50 bg-primary/10 text-primary'
          : 'border-border text-muted-foreground hover:text-foreground',
      )}
    >
      {props.children}
    </button>
  )
}
