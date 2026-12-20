import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  NativeViewAction,
  NativeViewNode,
  NativeViewSpec,
  NativeViewTableNode,
  NativeViewTabsNode,
  NativeViewTone,
} from '@superone/shared/generative-ui/native-view'
import { interpolateNativeText, type NativeViewState } from '@superone/shared/generative-ui/native-view-expr'
import { EmbeddedToolBody, EmbeddedToolView } from '@superone/ui/components/chat/embedded-tool-view'
import { useTranscriptState } from '@superone/ui/lib/chat/transcript-state'
import { ToolIcon } from '../presenters/ToolIcon'
import { NativeViewChart } from './NativeViewChart'

export interface NativeViewBlockProps {
  title: string
  view: NativeViewSpec
  toolUseId?: string
  streaming?: boolean
  onSendPrompt?: (text: string) => void
  onOpenLink?: (url: string) => void
}

const GAP_CLASS = { sm: 'gap-2', md: 'gap-3', lg: 'gap-4' } as const
const JUSTIFY_CLASS = { start: 'justify-start', between: 'justify-between', end: 'justify-end' } as const

const TONE_BADGE: Record<NativeViewTone, string> = {
  neutral: 'bg-muted text-muted-foreground',
  info: 'bg-blue-500/15 text-blue-600 dark:text-blue-400',
  success: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  warning: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  danger: 'bg-red-500/15 text-red-700 dark:text-red-400',
}

const TONE_TEXT: Record<NativeViewTone, string> = {
  neutral: 'text-muted-foreground',
  info: 'text-blue-600 dark:text-blue-400',
  success: 'text-emerald-700 dark:text-emerald-400',
  warning: 'text-amber-700 dark:text-amber-400',
  danger: 'text-red-700 dark:text-red-400',
}

function NativeViewTable({ node, state }: { node: NativeViewTableNode; state: NativeViewState }) {
  const [query, setQuery] = useState('')
  const [sortKey, setSortKey] = useState<string | null>(null)
  const [sortAsc, setSortAsc] = useState(true)

  const rows = useMemo(() => {
    const resolved = node.rows.map((row) => {
      const out: Record<string, string | number | boolean> = {}
      for (const col of node.columns) {
        const raw = row[col.key]
        out[col.key] = typeof raw === 'string' ? interpolateNativeText(raw, state) : (raw ?? '')
      }
      return out
    })
    const q = query.trim().toLowerCase()
    const filtered = q
      ? resolved.filter((row) => node.columns.some((col) => String(row[col.key] ?? '').toLowerCase().includes(q)))
      : resolved
    if (!sortKey) return filtered
    return [...filtered].sort((a, b) => {
      const av = a[sortKey]
      const bv = b[sortKey]
      if (typeof av === 'number' && typeof bv === 'number') return sortAsc ? av - bv : bv - av
      const cmp = String(av ?? '').localeCompare(String(bv ?? ''), undefined, { numeric: true })
      return sortAsc ? cmp : -cmp
    })
  }, [node.columns, node.rows, query, sortKey, sortAsc, state])

  const toggleSort = (key: string) => {
    if (!node.sortable) return
    if (sortKey === key) setSortAsc((prev) => !prev)
    else {
      setSortKey(key)
      setSortAsc(true)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {node.searchable && (
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter rows..."
          className="h-8 w-full max-w-xs rounded-md border border-border/60 bg-background px-2.5 text-xs text-foreground outline-none focus:border-border"
        />
      )}
      <div className="overflow-x-auto rounded-md border border-border/50">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-border/50 bg-muted/40">
              {node.columns.map((col) => (
                <th
                  key={col.key}
                  onClick={() => toggleSort(col.key)}
                  className={`px-3 py-2 font-medium text-muted-foreground ${col.align === 'right' ? 'text-right' : 'text-left'} ${node.sortable ? 'cursor-pointer select-none hover:text-foreground' : ''}`}
                >
                  {col.label}
                  {node.sortable && sortKey === col.key ? (sortAsc ? ' ↑' : ' ↓') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rIdx) => (
              <tr key={rIdx} className="border-b border-border/30 last:border-b-0">
                {node.columns.map((col) => (
                  <td
                    key={col.key}
                    className={`px-3 py-2 text-foreground tabular-nums ${col.align === 'right' ? 'text-right' : 'text-left'}`}
                  >
                    {String(row[col.key] ?? '')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

interface RenderContext {
  state: NativeViewState
  setKey: (key: string, value: string | number | boolean) => void
  runAction: (action: NativeViewAction) => void
}

function NativeViewTabs({ node, ctx }: { node: NativeViewTabsNode; ctx: RenderContext }) {
  const [localTab, setLocalTab] = useState(node.items[0]?.id ?? '')
  const boundValue = node.bind && typeof ctx.state[node.bind] === 'string' ? String(ctx.state[node.bind]) : undefined
  const activeId = boundValue && node.items.some((item) => item.id === boundValue)
    ? boundValue
    : (node.items.some((item) => item.id === localTab) ? localTab : (node.items[0]?.id ?? ''))
  const activeItem = node.items.find((item) => item.id === activeId) ?? node.items[0]

  const selectTab = (id: string) => {
    setLocalTab(id)
    if (node.bind) ctx.setKey(node.bind, id)
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="inline-flex w-fit flex-wrap gap-1 rounded-md bg-muted/60 p-1" role="tablist">
        {node.items.map((item) => {
          const selected = item.id === activeId
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => selectTab(item.id)}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${selected ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {interpolateNativeText(item.label, ctx.state)}
            </button>
          )
        })}
      </div>
      {activeItem && (
        <div className="flex flex-col gap-3">
          {activeItem.children.map((child, idx) => (
            <RenderNode key={`${activeItem.id}-${idx}`} node={child} ctx={ctx} />
          ))}
        </div>
      )}
    </div>
  )
}

function RenderNode({ node, ctx }: { node: NativeViewNode; ctx: RenderContext }) {
  switch (node.type) {
    case 'stack':
      return (
        <div className={`flex flex-col ${GAP_CLASS[node.gap ?? 'md']}`}>
          {node.children.map((child, idx) => <RenderNode key={idx} node={child} ctx={ctx} />)}
        </div>
      )
    case 'row':
      return (
        <div className={`flex flex-wrap items-center ${GAP_CLASS[node.gap ?? 'md']} ${JUSTIFY_CLASS[node.justify ?? 'start']}`}>
          {node.children.map((child, idx) => <RenderNode key={idx} node={child} ctx={ctx} />)}
        </div>
      )
    case 'grid':
      return (
        <div
          className="grid gap-3"
          style={{
            gridTemplateColumns: node.columns
              ? `repeat(${node.columns}, minmax(0, 1fr))`
              : 'repeat(auto-fit, minmax(160px, 1fr))',
          }}
        >
          {node.children.map((child, idx) => <RenderNode key={idx} node={child} ctx={ctx} />)}
        </div>
      )
    case 'card':
      return (
        <div className={`flex flex-col gap-2.5 rounded-lg bg-card p-3.5 ${node.featured ? 'border-2 border-blue-500/70' : 'border border-border/60'}`}>
          {(node.title || node.subtitle || node.badge) && (
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                {node.title && <div className="text-sm font-medium text-foreground">{interpolateNativeText(node.title, ctx.state)}</div>}
                {node.subtitle && <div className="text-xs text-muted-foreground">{interpolateNativeText(node.subtitle, ctx.state)}</div>}
              </div>
              {node.badge && (
                <span className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium ${node.featured ? TONE_BADGE.info : TONE_BADGE.neutral}`}>
                  {interpolateNativeText(node.badge, ctx.state)}
                </span>
              )}
            </div>
          )}
          {node.children.map((child, idx) => <RenderNode key={idx} node={child} ctx={ctx} />)}
        </div>
      )
    case 'text': {
      const text = interpolateNativeText(node.value, ctx.state)
      const cls = node.variant === 'title'
        ? 'text-base font-medium text-foreground'
        : node.variant === 'heading'
          ? 'text-sm font-medium text-foreground'
          : node.variant === 'muted'
            ? 'text-xs text-muted-foreground'
            : node.variant === 'mono'
              ? 'font-mono text-xs text-foreground'
              : 'text-sm text-foreground'
      return <p className={`m-0 leading-relaxed ${cls}`}>{text}</p>
    }
    case 'metric':
      return (
        <div className="flex flex-col gap-1 rounded-md bg-muted/50 px-3.5 py-3">
          <span className="text-xs text-muted-foreground">{interpolateNativeText(node.label, ctx.state)}</span>
          <span className="text-xl font-medium tabular-nums text-foreground">{interpolateNativeText(node.value, ctx.state)}</span>
          {node.delta && (
            <span className={`text-xs font-medium tabular-nums ${TONE_TEXT[node.tone ?? 'neutral']}`}>
              {interpolateNativeText(node.delta, ctx.state)}
            </span>
          )}
        </div>
      )
    case 'badge':
      return (
        <span className={`inline-flex w-fit items-center rounded-md px-2 py-0.5 text-xs font-medium ${TONE_BADGE[node.tone ?? 'neutral']}`}>
          {interpolateNativeText(node.label, ctx.state)}
        </span>
      )
    case 'divider':
      return <hr className="my-0.5 border-0 border-t border-border/50" />
    case 'table':
      return <NativeViewTable node={node} state={ctx.state} />
    case 'chart':
      return <NativeViewChart node={node} state={ctx.state} />
    case 'slider': {
      const raw = ctx.state[node.bind]
      const current = typeof raw === 'number' && Number.isFinite(raw) ? raw : node.min
      const step = node.step ?? 1
      return (
        <label className="flex flex-col gap-1.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">{interpolateNativeText(node.label, ctx.state)}</span>
            <span className="font-medium tabular-nums text-foreground">
              {current}{node.unit ?? ''}
            </span>
          </div>
          <input
            type="range"
            min={node.min}
            max={node.max}
            step={step}
            value={current}
            onChange={(e) => ctx.setKey(node.bind, Number(e.target.value))}
            className="w-full accent-primary"
          />
        </label>
      )
    }
    case 'toggle': {
      const checked = Boolean(ctx.state[node.bind])
      return (
        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-md bg-muted/30 px-3 py-2 text-xs">
          <div className="min-w-0">
            <div className="font-medium text-foreground">{interpolateNativeText(node.label, ctx.state)}</div>
            {node.description && <div className="text-muted-foreground">{interpolateNativeText(node.description, ctx.state)}</div>}
          </div>
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => ctx.setKey(node.bind, e.target.checked)}
            className="size-4 accent-primary"
          />
        </label>
      )
    }
    case 'select': {
      const raw = ctx.state[node.bind]
      const current = typeof raw === 'string' ? raw : (node.options[0]?.value ?? '')
      return (
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">{interpolateNativeText(node.label, ctx.state)}</span>
          <select
            value={current}
            onChange={(e) => ctx.setKey(node.bind, e.target.value)}
            className="h-8 rounded-md border border-border/60 bg-background px-2 text-xs text-foreground outline-none focus:border-border"
          >
            {node.options.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </label>
      )
    }
    case 'tabs':
      return <NativeViewTabs node={node} ctx={ctx} />
    case 'button':
      return (
        <button
          type="button"
          onClick={() => ctx.runAction(node.action)}
          className={`inline-flex items-center rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
            node.variant === 'primary'
              ? 'bg-primary text-primary-foreground hover:opacity-90'
              : 'border border-border/60 bg-transparent text-foreground hover:bg-muted/60'
          }`}
        >
          {interpolateNativeText(node.label, ctx.state)}
        </button>
      )
  }
}

export function NativeViewBlock({
  title,
  view,
  toolUseId,
  streaming = false,
  onSendPrompt,
  onOpenLink,
}: NativeViewBlockProps) {
  const { t } = useTranslation()
  const key = toolUseId || title
  const [collapsed, setCollapsed] = useTranscriptState(`native-view-collapsed-${key}`, false)
  const [overrides, setOverrides] = useTranscriptState<NativeViewState>(`native-view-state-${key}`, {})

  const mergedState = useMemo<NativeViewState>(
    () => ({ ...(view.state ?? {}), ...overrides }),
    [view.state, overrides],
  )

  const ctx = useMemo<RenderContext>(() => ({
    state: mergedState,
    setKey: (stateKey, value) => {
      setOverrides((prev) => ({ ...prev, [stateKey]: value }))
    },
    runAction: (action) => {
      if (action.type === 'sendPrompt') {
        onSendPrompt?.(interpolateNativeText(action.text, mergedState))
        return
      }
      if (action.type === 'openLink') {
        onOpenLink?.(action.url)
        return
      }
      setOverrides((prev) => ({ ...prev, ...action.patch }))
    },
  }), [mergedState, onOpenLink, onSendPrompt, setOverrides])

  const displayTitle = title.replace(/_/g, ' ')

  return (
    <div data-native-widget="view" data-tool-use-id={toolUseId}>
      <EmbeddedToolView
        title={streaming ? `${displayTitle}…` : displayTitle}
        icon={<ToolIcon icon="widget" className="size-3 shrink-0" />}
        collapsed={collapsed}
        onToggleCollapsed={() => setCollapsed((value) => !value)}
        expandLabel={t('tooltips.expandView')}
        collapseLabel={t('tooltips.collapseView')}
      >
        <EmbeddedToolBody collapsed={collapsed}>
          <div className="flex flex-col gap-3 p-1">
            {view.children.map((node, idx) => (
              <RenderNode key={idx} node={node} ctx={ctx} />
            ))}
          </div>
        </EmbeddedToolBody>
      </EmbeddedToolView>
    </div>
  )
}
