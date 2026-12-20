import type { NativeViewChartNode, NativeViewTone } from '@superone/shared/generative-ui/native-view'
import { evaluateNativeNumber, interpolateNativeText, type NativeViewState } from '@superone/shared/generative-ui/native-view-expr'

const TONE_FILL: Record<NativeViewTone, string> = {
  neutral: 'var(--primary, #3b82f6)',
  info: '#378ADD',
  success: '#639922',
  warning: '#EF9F27',
  danger: '#E24B4A',
}

const SERIES_PALETTE = ['#378ADD', '#0F6E56', '#534AB7', '#EF9F27', '#E24B4A', '#993556']

function formatTick(value: number, unit?: string): string {
  const rounded = Number.isInteger(value) ? String(value) : value.toFixed(1)
  return unit ? `${rounded}${unit}` : rounded
}

function buildPieSlices(items: Array<{ label: string; value: number; color: string }>) {
  const total = items.reduce((sum, item) => sum + item.value, 0) || 1
  const radius = 56
  const cx = 70
  const cy = 70
  let cumulative = 0
  return items.map((item) => {
    const startAngle = (cumulative / total) * Math.PI * 2 - Math.PI / 2
    cumulative += item.value
    const endAngle = (cumulative / total) * Math.PI * 2 - Math.PI / 2
    const largeArc = endAngle - startAngle > Math.PI ? 1 : 0
    const x1 = cx + radius * Math.cos(startAngle)
    const y1 = cy + radius * Math.sin(startAngle)
    const x2 = cx + radius * Math.cos(endAngle)
    const y2 = cy + radius * Math.sin(endAngle)
    const d = items.length === 1
      ? `M ${cx} ${cy - radius} A ${radius} ${radius} 0 1 1 ${cx - 0.01} ${cy - radius} Z`
      : `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z`
    return { ...item, d, pct: Math.round((item.value / total) * 100) }
  })
}

export function NativeViewChart({ node, state }: { node: NativeViewChartNode; state: NativeViewState }) {
  const height = node.height ?? 180
  const items = node.data.map((datum, idx) => ({
    label: interpolateNativeText(datum.label, state),
    value: Math.max(0, evaluateNativeNumber(datum.value, state)),
    color: datum.tone ? TONE_FILL[datum.tone] : SERIES_PALETTE[idx % SERIES_PALETTE.length],
  }))

  if (node.chartType === 'pie') {
    const slices = buildPieSlices(items)

    return (
      <div className="flex flex-wrap items-center gap-4">
        <svg viewBox="0 0 140 140" className="shrink-0" style={{ width: Math.min(height, 160), height: Math.min(height, 160) }}>
          {slices.map((slice, idx) => (
            <path key={`${slice.label}-${idx}`} d={slice.d} fill={slice.color} opacity={0.9} />
          ))}
        </svg>
        <div className="flex flex-1 flex-col gap-1.5 text-xs">
          {slices.map((slice, idx) => (
            <div key={`${slice.label}-${idx}`} className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2 text-foreground">
                <span className="inline-block size-2.5 rounded-sm" style={{ background: slice.color }} />
                {slice.label}
              </span>
              <span className="tabular-nums text-muted-foreground">
                {formatTick(slice.value, node.unit)} ({slice.pct}%)
              </span>
            </div>
          ))}
        </div>
      </div>
    )
  }

  const maxVal = Math.max(...items.map((item) => item.value), 1)
  const width = 440
  const padTop = 18
  const padBottom = 26
  const padX = 16
  const chartW = width - padX * 2
  const chartH = Math.max(60, height - padTop - padBottom)

  if (node.chartType === 'line') {
    const stepX = items.length > 1 ? chartW / (items.length - 1) : 0
    const points = items.map((item, idx) => ({
      ...item,
      x: padX + (items.length > 1 ? idx * stepX : chartW / 2),
      y: padTop + chartH - (item.value / maxVal) * chartH,
    }))
    const polyline = points.map((p) => `${p.x},${p.y}`).join(' ')
    const stroke = items[0]?.color ?? SERIES_PALETTE[0]
    return (
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" style={{ height }}>
        <line x1={padX} y1={padTop + chartH} x2={width - padX} y2={padTop + chartH} stroke="currentColor" strokeOpacity={0.15} strokeWidth={1} />
        <polyline fill="none" stroke={stroke} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" points={polyline} />
        {points.map((p, idx) => (
          <g key={`${p.label}-${idx}`}>
            <circle cx={p.x} cy={p.y} r={3.5} fill={p.color} />
            <text x={p.x} y={p.y - 7} textAnchor="middle" fontSize={10} fill="currentColor" opacity={0.75}>
              {formatTick(p.value, node.unit)}
            </text>
            <text x={p.x} y={height - 6} textAnchor="middle" fontSize={10} fill="currentColor" opacity={0.65}>
              {p.label}
            </text>
          </g>
        ))}
      </svg>
    )
  }

  const slotW = chartW / Math.max(items.length, 1)
  const barW = Math.min(44, Math.max(12, slotW * 0.62))
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full" style={{ height }}>
      <line x1={padX} y1={padTop + chartH} x2={width - padX} y2={padTop + chartH} stroke="currentColor" strokeOpacity={0.15} strokeWidth={1} />
      {items.map((item, idx) => {
        const barH = Math.max(2, (item.value / maxVal) * chartH)
        const x = padX + idx * slotW + (slotW - barW) / 2
        const y = padTop + chartH - barH
        return (
          <g key={`${item.label}-${idx}`}>
            <rect x={x} y={y} width={barW} height={barH} rx={4} fill={item.color} opacity={0.9} />
            <text x={x + barW / 2} y={y - 5} textAnchor="middle" fontSize={10} fill="currentColor" opacity={0.75}>
              {formatTick(item.value, node.unit)}
            </text>
            <text x={x + barW / 2} y={height - 6} textAnchor="middle" fontSize={10} fill="currentColor" opacity={0.65}>
              {item.label}
            </text>
          </g>
        )
      })}
    </svg>
  )
}
