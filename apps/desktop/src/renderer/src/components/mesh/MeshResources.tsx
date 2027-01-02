import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, Cpu, Gpu, Globe, MemoryStick, Monitor, MousePointer2, Smartphone, Sparkles, type LucideIcon } from 'lucide-react'
import { slugForBrandKey } from '@superone/shared/agent-mention-tags'
import type { EnvironmentGpu, EnvironmentGpuLoad, EnvironmentListItem, EnvironmentMachine, EnvironmentUsageSample } from '@superone/shared/environment'
import type { CapabilityId } from '@superone/shared/environment/capability-catalog'
import { resolveSessionIconFromBrandKey } from '@superone/ui/components/harness/resolve-session-icon'
import { cn } from '@superone/ui/lib/utils'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@superone/ui/components/ui/tooltip'
import { formatMemoryBytes } from '../sidebar/multi-host/EnvironmentHoverCard'

const USAGE_REFRESH_MS = 5_000

const TOOLS: ReadonlyArray<{ id: Exclude<CapabilityId, 'agent' | 'access'>; icon: LucideIcon }> = [
  { id: 'browser', icon: Globe },
  { id: 'computer', icon: MousePointer2 },
  { id: 'device', icon: Smartphone },
  { id: 'ai.provider', icon: Sparkles },
]

/** What a device gives the others to use: a tile for each agent and tool. */
export function MeshResourceTiles(props: { capabilities: readonly string[]; harnessIds: readonly string[] }) {
  const { t } = useTranslation()
  const tools = TOOLS.filter((tool) => props.capabilities.includes(tool.id))
  const agent = props.capabilities.includes('agent')
  const agentHint = t('settings.remote.mesh.grants.capabilityDescriptions.agent')
  return (
    <TooltipProvider delayDuration={200}>
      <ul className="grid grid-cols-3 gap-2" data-mesh-resources="">
        {agent && props.harnessIds.length === 0 && (
          <Tile label={t('settings.remote.mesh.personal.agent')} hint={agentHint} icon={<Bot className="size-4 text-muted-foreground" />} />
        )}
        {agent && props.harnessIds.map((id) => {
          const Icon = resolveSessionIconFromBrandKey(id)
          return (
            <Tile
              key={id}
              label={slugForBrandKey(id, id).displayName}
              hint={agentHint}
              icon={Icon ? <Icon status="default" renderLevel="compact" size={18} /> : <Bot className="size-4 text-muted-foreground" />}
            />
          )
        })}
        {tools.map(({ id, icon: Icon }) => (
          <Tile
            key={id}
            label={t(`settings.remote.mesh.personal.tools.${id}`)}
            hint={t(`settings.remote.mesh.grants.capabilityDescriptions.${id}`)}
            icon={<Icon className="size-4 text-muted-foreground" />}
          />
        ))}
      </ul>
    </TooltipProvider>
  )
}

function Tile(props: { label: string; hint: string; icon: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <li
          tabIndex={0}
          className="flex min-w-0 flex-col items-center gap-1.5 rounded-lg border border-border/50 bg-muted/20 px-1 py-2.5 text-center outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="flex h-[18px] items-center" aria-hidden>{props.icon}</span>
          <span className="w-full truncate text-[11px] text-foreground">{props.label}</span>
        </li>
      </TooltipTrigger>
      <TooltipContent>{props.hint}</TooltipContent>
    </Tooltip>
  )
}

/** The machine's load, read again while it is shown. `undefined` until the first answer, `null` when it gives none. */
function useMachineUsage(connectionId: string | undefined): EnvironmentUsageSample | null | undefined {
  const [state, setState] = useState<{ id: string; usage: EnvironmentUsageSample | null } | null>(null)
  useEffect(() => {
    if (!connectionId) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      if (!document.hidden) {
        const usage = (await window.environment?.memory?.(connectionId, { gpu: true }).catch(() => null)) ?? null
        if (cancelled) return
        setState({ id: connectionId, usage })
      }
      timer = setTimeout(() => void read(), USAGE_REFRESH_MS)
    }
    void read()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [connectionId])
  if (!connectionId) return null
  return state?.id === connectionId ? state.usage : undefined
}

interface GpuGroup extends EnvironmentGpu {
  count: number
  percent: number | null
  usedMemoryBytes: number | null
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)

/** One entry for each model: memory is added up and load averaged over the GPUs that report it. */
export function groupGpus(machine: EnvironmentMachine, loads: readonly EnvironmentGpuLoad[] = []): GpuGroup[] {
  const gpus: EnvironmentGpu[] = machine.gpuDetails ?? (machine.gpus ?? []).map((name) => ({ name }))
  return [...new Set(gpus.map((gpu) => gpu.name))].map((name) => {
    const same = gpus.filter((gpu) => gpu.name === name)
    const live = loads.filter((load) => load.name === name)
    const percents = live.flatMap((load) => load.percent ?? [])
    const used = live.flatMap((load) => load.usedMemoryBytes ?? [])
    const memoryBytes = sum(same.flatMap((gpu) => gpu.memoryBytes ?? []))
    return {
      ...same[0]!,
      ...(memoryBytes ? { memoryBytes } : {}),
      count: same.length,
      percent: percents.length ? Math.round(sum(percents) / percents.length) : null,
      usedMemoryBytes: used.length ? sum(used) : null,
    }
  })
}

const modelName = (gpu: GpuGroup) => (gpu.count > 1 ? `${gpu.name} × ${gpu.count}` : gpu.name)

/** How busy the machine is while the device can be asked, above what it is made of. */
export function MeshMachine(props: { environment: EnvironmentListItem | undefined; online: boolean }) {
  const { t } = useTranslation()
  const machine = props.environment?.machine
  const usage = useMachineUsage(props.online ? props.environment?.connectionId : undefined)
  if (!machine) return null
  const loading = usage === undefined
  const total = machine.memoryBytes
  const used = usage?.freeBytes == null ? null : Math.max(0, total - usage.freeBytes)
  // Apple silicon has one memory for CPU and GPU, so its GPU has no memory of its own to show.
  const memoryLabel = machine.cpuModel?.trim().startsWith('Apple ') ? t('settings.remote.mesh.personal.unifiedMemory') : t('settings.remote.mesh.personal.memory')
  const gpuLabel = t('settings.remote.mesh.personal.gpu')
  const vramLabel = t('settings.remote.mesh.personal.vram')
  const cores = (count: number) => t('sidebar.environmentHover.cpuCores', { count })
  const memoryGauge = (bytes: number | null, size: number) => ({
    percent: bytes === null || size <= 0 ? null : Math.min(100, Math.round((bytes / size) * 100)),
    amount: bytes === null ? undefined : formatMemoryBytes(bytes),
  })
  const gpus = groupGpus(machine, usage?.gpus)
  const busyGpus = gpus.filter((gpu) => gpu.percent !== null || gpu.usedMemoryBytes !== null || (loading && (gpu.cores || gpu.memoryBytes)))
  const shown = (gauge: GaugeValue) => loading || gauge.percent !== null
  const gpuGauges = (gpu: GpuGroup, name?: string): GaugeValue[] => [
    { label: gpuLabel, title: name && `${name} · ${gpuLabel}`, percent: gpu.percent },
    ...(gpu.memoryBytes ? [{ label: vramLabel, title: name && `${name} · ${vramLabel}`, ...memoryGauge(gpu.usedMemoryBytes, gpu.memoryBytes) }] : []),
  ].filter(shown)
  // One model goes beside the CPU and memory. Several each get a named box, so it is clear whose memory is whose.
  const boxed = busyGpus.length > 1
  const gauges = [
    { label: t('settings.remote.mesh.personal.cpu'), percent: usage?.cpuPercent ?? null },
    { label: memoryLabel, ...memoryGauge(used, total) },
    ...(boxed ? [] : busyGpus.flatMap((gpu) => gpuGauges(gpu))),
  ].filter(shown)
  return (
    <div className="divide-y divide-border/50 rounded-lg border border-border/50 bg-muted/20" data-mesh-machine="">
      {(gauges.length > 0 || boxed) && (
        <div className="space-y-3 p-2 pt-3">
          <Gauges values={gauges} />
          {boxed && (
            <ul className="grid grid-cols-2 gap-2">
              {busyGpus.map((gpu) => {
                const name = modelName(gpu)
                return (
                  <li key={gpu.name} className="min-w-0 space-y-2 rounded-md border border-border/50 py-2" data-mesh-gpu="">
                    <p className="truncate px-2 text-center text-[11px] text-muted-foreground" title={name}>{name.replace(/^NVIDIA (GeForce )?/, '')}</p>
                    <Gauges values={gpuGauges(gpu, name)} />
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
      <dl className="space-y-2 px-3 py-2.5">
        <Fact icon={Monitor} label={t('settings.remote.mesh.personal.os')} values={[machine.os]} />
        <Fact icon={Cpu} label={t('settings.remote.mesh.personal.cpu')} values={[machine.cpuModel?.trim(), cores(machine.cpuCores)]} />
        <Fact icon={MemoryStick} label={memoryLabel} values={[formatMemoryBytes(total)]} />
        {gpus.map((gpu) => (
          <Fact
            key={gpu.name}
            icon={Gpu}
            label={gpuLabel}
            values={[
              modelName(gpu),
              gpu.cores && cores(gpu.cores),
              gpu.memoryBytes && t('settings.remote.mesh.personal.gpuMemory', { total: formatMemoryBytes(gpu.memoryBytes) }),
            ]}
          />
        ))}
      </dl>
    </div>
  )
}

interface GaugeValue {
  label: string
  percent: number | null
  /** The amount behind the percent, inside the dial. */
  amount?: string
  /** The full name, when the label alone leaves open what it belongs to. */
  title?: string
}

function Gauges(props: { values: GaugeValue[] }) {
  return (
    <ul className={cn('flex justify-around', props.values.length > 3 ? '*:w-20' : '*:max-w-24')}>
      {props.values.map((gauge) => <Gauge key={gauge.label} {...gauge} />)}
    </ul>
  )
}

/** A dial open at the bottom: 270 of its 360 degrees carry the scale. An empty dial waits for its value. */
function Gauge(props: GaugeValue) {
  const { t } = useTranslation()
  const { label, percent, amount, title = label } = props
  const hint = amount ? `${title} · ${t('settings.remote.mesh.personal.memoryUsed', { used: amount })}` : title
  const arc = { cx: 32, cy: 32, r: 27, fill: 'none', strokeWidth: 5, strokeLinecap: 'round' as const, pathLength: 360 }
  return (
    <li className="flex flex-col items-center text-center" title={hint}>
      <div
        className="relative size-[72px]"
        {...(percent === null ? { 'aria-hidden': true } : { role: 'meter', 'aria-label': title, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent, ...(amount ? { 'aria-valuetext': `${percent}%, ${amount}` } : {}) })}
      >
        <svg viewBox="0 0 64 64" className="size-full rotate-[135deg]" aria-hidden>
          <circle {...arc} className="stroke-muted" strokeDasharray="270 360" />
          {percent !== null && percent > 0 && (
            <circle
              {...arc}
              className={cn('transition-[stroke-dasharray] duration-500', percent >= 90 ? 'stroke-destructive' : percent >= 75 ? 'stroke-warning' : 'stroke-success')}
              strokeDasharray={`${percent * 2.7} 360`}
            />
          )}
        </svg>
        {percent !== null && <span className="absolute inset-0 flex items-center justify-center pb-2 text-sm font-semibold tabular-nums text-foreground">{percent}%</span>}
        {amount && <span className="absolute inset-x-0 bottom-[17px] text-[10px] leading-none tracking-tight tabular-nums text-muted-foreground">{amount}</span>}
      </div>
      <span className="w-full truncate text-xs font-medium text-foreground">{label}</span>
    </li>
  )
}

/** One line about the machine. A long model name wraps instead of being cut. */
function Fact(props: { icon: LucideIcon; label: string; values: Array<string | number | undefined> }) {
  const { icon: Icon, label } = props
  return (
    <div className="flex gap-2 text-xs">
      <dt className="flex shrink-0 items-start gap-2 font-medium text-foreground">
        <Icon className="size-4 text-muted-foreground" aria-hidden />
        {label}
      </dt>
      <dd className="min-w-0 flex-1 break-words text-right text-muted-foreground">{props.values.filter(Boolean).join(' · ')}</dd>
    </div>
  )
}
