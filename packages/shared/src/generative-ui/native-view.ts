import type { NativeViewState } from './native-view-expr'
import type {
  NativeViewAction,
  NativeViewChartDatum,
  NativeViewChartNode,
  NativeViewNode,
  NativeViewSpec,
  NativeViewTableColumn,
  NativeViewTextNode,
  NativeViewTone,
} from './native-view-types'

export type * from './native-view-types'

const MAX_NODES = 200
const MAX_DEPTH = 12
const MAX_STATE_KEYS = 64
const TONES: ReadonlySet<string> = new Set(['neutral', 'info', 'success', 'warning', 'danger'])
const TEXT_VARIANTS: ReadonlySet<string> = new Set(['title', 'heading', 'body', 'muted', 'mono'])
const CHART_TYPES: ReadonlySet<string> = new Set(['bar', 'line', 'pie'])
const GAPS: ReadonlySet<string> = new Set(['sm', 'md', 'lg'])

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function parseTone(value: unknown): NativeViewTone | undefined {
  return typeof value === 'string' && TONES.has(value) ? value as NativeViewTone : undefined
}

function parseStateRecord(raw: unknown): NativeViewState | undefined {
  const rec = asRecord(raw)
  if (!rec) return undefined
  const out: NativeViewState = {}
  let count = 0
  for (const [key, value] of Object.entries(rec)) {
    if (count >= MAX_STATE_KEYS) break
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      out[key] = value
      count += 1
    }
  }
  return count > 0 ? out : undefined
}

function parseAction(raw: unknown): NativeViewAction | null {
  const rec = asRecord(raw)
  if (!rec || typeof rec.type !== 'string') return null
  if (rec.type === 'sendPrompt' && typeof rec.text === 'string' && rec.text.trim()) {
    return { type: 'sendPrompt', text: rec.text }
  }
  if (rec.type === 'openLink' && typeof rec.url === 'string' && /^https?:\/\//i.test(rec.url.trim())) {
    return { type: 'openLink', url: rec.url.trim() }
  }
  if (rec.type === 'setState') {
    const patch = parseStateRecord(rec.patch)
    if (patch) return { type: 'setState', patch }
  }
  return null
}

interface ParseContext {
  count: number
  strict: boolean
  error?: string
}

function parseChildren(raw: unknown, depth: number, ctx: ParseContext): NativeViewNode[] {
  if (!Array.isArray(raw)) return []
  const nodes: NativeViewNode[] = []
  for (const item of raw) {
    if (ctx.error) break
    const node = parseNode(item, depth + 1, ctx)
    if (node) nodes.push(node)
  }
  return nodes
}

function parseNode(raw: unknown, depth: number, ctx: ParseContext): NativeViewNode | null {
  if (depth > MAX_DEPTH) {
    if (ctx.strict) ctx.error = `[Error] @native/ui/view exceeds maximum nesting depth of ${MAX_DEPTH}.`
    return null
  }
  if (ctx.count >= MAX_NODES) {
    if (ctx.strict) ctx.error = `[Error] @native/ui/view exceeds maximum node count of ${MAX_NODES}.`
    return null
  }
  const rec = asRecord(raw)
  if (!rec || typeof rec.type !== 'string') return null
  ctx.count += 1

  switch (rec.type) {
    case 'stack':
      return {
        type: 'stack',
        ...(typeof rec.gap === 'string' && GAPS.has(rec.gap) ? { gap: rec.gap as 'sm' | 'md' | 'lg' } : {}),
        children: parseChildren(rec.children, depth, ctx),
      }
    case 'row':
      return {
        type: 'row',
        ...(typeof rec.gap === 'string' && GAPS.has(rec.gap) ? { gap: rec.gap as 'sm' | 'md' | 'lg' } : {}),
        ...(rec.justify === 'start' || rec.justify === 'between' || rec.justify === 'end' ? { justify: rec.justify } : {}),
        children: parseChildren(rec.children, depth, ctx),
      }
    case 'grid': {
      const cols = typeof rec.columns === 'number' && Number.isFinite(rec.columns)
        ? Math.max(1, Math.min(6, Math.trunc(rec.columns)))
        : undefined
      return {
        type: 'grid',
        ...(cols ? { columns: cols } : {}),
        children: parseChildren(rec.children, depth, ctx),
      }
    }
    case 'card':
      return {
        type: 'card',
        ...(typeof rec.title === 'string' ? { title: rec.title } : {}),
        ...(typeof rec.subtitle === 'string' ? { subtitle: rec.subtitle } : {}),
        ...(typeof rec.badge === 'string' ? { badge: rec.badge } : {}),
        ...(rec.featured === true ? { featured: true } : {}),
        children: parseChildren(rec.children, depth, ctx),
      }
    case 'text':
      if (typeof rec.value !== 'string') return null
      return {
        type: 'text',
        value: rec.value,
        ...(typeof rec.variant === 'string' && TEXT_VARIANTS.has(rec.variant)
          ? { variant: rec.variant as NativeViewTextNode['variant'] }
          : {}),
      }
    case 'metric':
      if (typeof rec.label !== 'string' || (typeof rec.value !== 'string' && typeof rec.value !== 'number')) return null
      return {
        type: 'metric',
        label: rec.label,
        value: String(rec.value),
        ...(typeof rec.delta === 'string' ? { delta: rec.delta } : {}),
        ...(parseTone(rec.tone) ? { tone: parseTone(rec.tone) } : {}),
      }
    case 'badge':
      if (typeof rec.label !== 'string') return null
      return {
        type: 'badge',
        label: rec.label,
        ...(parseTone(rec.tone) ? { tone: parseTone(rec.tone) } : {}),
      }
    case 'divider':
      return { type: 'divider' }
    case 'table': {
      if (!Array.isArray(rec.columns) || !Array.isArray(rec.rows)) return null
      const columns: NativeViewTableColumn[] = []
      for (const col of rec.columns) {
        const c = asRecord(col)
        if (!c || typeof c.key !== 'string' || typeof c.label !== 'string') continue
        columns.push({ key: c.key, label: c.label, ...(c.align === 'right' ? { align: 'right' } : {}) })
      }
      if (columns.length === 0) return null
      const rows: Array<Record<string, string | number | boolean>> = []
      for (const row of rec.rows.slice(0, 200)) {
        const r = asRecord(row)
        if (!r) continue
        const cleanRow: Record<string, string | number | boolean> = {}
        for (const col of columns) {
          const val = r[col.key]
          if (typeof val === 'string' || typeof val === 'boolean' || (typeof val === 'number' && Number.isFinite(val))) {
            cleanRow[col.key] = val
          }
        }
        rows.push(cleanRow)
      }
      return {
        type: 'table',
        columns,
        rows,
        ...(rec.sortable === true ? { sortable: true } : {}),
        ...(rec.searchable === true ? { searchable: true } : {}),
      }
    }
    case 'chart': {
      if (typeof rec.chartType !== 'string' || !CHART_TYPES.has(rec.chartType) || !Array.isArray(rec.data)) return null
      const data: NativeViewChartDatum[] = []
      for (const item of rec.data.slice(0, 64)) {
        const d = asRecord(item)
        if (!d || typeof d.label !== 'string') continue
        if (typeof d.value !== 'number' && typeof d.value !== 'string') continue
        data.push({
          label: d.label,
          value: d.value,
          ...(parseTone(d.tone) ? { tone: parseTone(d.tone) } : {}),
        })
      }
      if (data.length === 0) return null
      const height = typeof rec.height === 'number' && Number.isFinite(rec.height)
        ? Math.max(100, Math.min(420, Math.round(rec.height)))
        : undefined
      return {
        type: 'chart',
        chartType: rec.chartType as NativeViewChartNode['chartType'],
        data,
        ...(height ? { height } : {}),
        ...(typeof rec.unit === 'string' ? { unit: rec.unit } : {}),
      }
    }
    case 'slider': {
      if (typeof rec.label !== 'string' || typeof rec.bind !== 'string') return null
      if (typeof rec.min !== 'number' || typeof rec.max !== 'number' || !Number.isFinite(rec.min) || !Number.isFinite(rec.max)) return null
      if (rec.max <= rec.min) return null
      const step = typeof rec.step === 'number' && Number.isFinite(rec.step) && rec.step > 0 ? rec.step : undefined
      return {
        type: 'slider',
        label: rec.label,
        bind: rec.bind,
        min: rec.min,
        max: rec.max,
        ...(step ? { step } : {}),
        ...(typeof rec.unit === 'string' ? { unit: rec.unit } : {}),
      }
    }
    case 'toggle':
      if (typeof rec.label !== 'string' || typeof rec.bind !== 'string') return null
      return {
        type: 'toggle',
        label: rec.label,
        bind: rec.bind,
        ...(typeof rec.description === 'string' ? { description: rec.description } : {}),
      }
    case 'select': {
      if (typeof rec.label !== 'string' || typeof rec.bind !== 'string' || !Array.isArray(rec.options)) return null
      const options: Array<{ label: string; value: string }> = []
      for (const opt of rec.options) {
        const o = asRecord(opt)
        if (!o || typeof o.label !== 'string' || typeof o.value !== 'string') continue
        options.push({ label: o.label, value: o.value })
      }
      if (options.length === 0) return null
      return { type: 'select', label: rec.label, bind: rec.bind, options }
    }
    case 'tabs': {
      if (!Array.isArray(rec.items)) return null
      const items: Array<{ id: string; label: string; children: NativeViewNode[] }> = []
      for (const item of rec.items) {
        const t = asRecord(item)
        if (!t || typeof t.id !== 'string' || typeof t.label !== 'string') continue
        items.push({ id: t.id, label: t.label, children: parseChildren(t.children, depth, ctx) })
      }
      if (items.length === 0) return null
      return {
        type: 'tabs',
        ...(typeof rec.bind === 'string' ? { bind: rec.bind } : {}),
        items,
      }
    }
    case 'button': {
      if (typeof rec.label !== 'string') return null
      const action = parseAction(rec.action)
      if (!action) return null
      return {
        type: 'button',
        label: rec.label,
        ...(rec.variant === 'primary' ? { variant: 'primary' } : {}),
        action,
      }
    }
    default:
      return null
  }
}

export function parseNativeViewSpec(raw: unknown): NativeViewSpec | null {
  const rec = asRecord(raw)
  if (!rec || !Array.isArray(rec.children)) return null
  const ctx: ParseContext = { count: 0, strict: false }
  const children = parseChildren(rec.children, 0, ctx)
  if (children.length === 0) return null
  const state = parseStateRecord(rec.state)
  return {
    version: 1,
    ...(state ? { state } : {}),
    children,
  }
}

export function validateNativeViewSpec(raw: unknown): { spec?: NativeViewSpec; error?: string } {
  const rec = asRecord(raw)
  if (!rec || !Array.isArray(rec.children) || rec.children.length === 0) {
    return {
      error: '[Error] widget_show with @native/ui/view requires `data.children` (a non-empty array of view nodes) and optional `data.state`.',
    }
  }
  const ctx: ParseContext = { count: 0, strict: true }
  const children = parseChildren(rec.children, 0, ctx)
  if (ctx.error) return { error: ctx.error }
  if (children.length === 0) {
    return {
      error: '[Error] @native/ui/view `data.children` contained no valid nodes. Supported types: stack, row, grid, card, text, metric, badge, divider, table, chart, slider, toggle, select, tabs, button.',
    }
  }
  const state = parseStateRecord(rec.state)
  return {
    spec: {
      version: 1,
      ...(state ? { state } : {}),
      children,
    },
  }
}

function extractBalancedJson(source: string, start: number): { value: unknown; end: number } | null {
  const open = source[start]
  const close = open === '{' ? '}' : open === '[' ? ']' : ''
  if (!close) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < source.length; i++) {
    const ch = source[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === open) depth += 1
    else if (ch === close) {
      depth -= 1
      if (depth === 0) {
        try {
          return { value: JSON.parse(source.slice(start, i + 1)), end: i + 1 }
        } catch {
          return null
        }
      }
    }
  }
  return null
}

function extractCompletedArrayItems(source: string, arrayStart: number): unknown[] {
  const items: unknown[] = []
  let i = arrayStart + 1
  while (i < source.length) {
    while (i < source.length && /[\s,]/.test(source[i])) i += 1
    if (i >= source.length || source[i] === ']') break
    if (source[i] !== '{') break
    const extracted = extractBalancedJson(source, i)
    if (!extracted) break
    items.push(extracted.value)
    i = extracted.end
  }
  return items
}

export function parsePartialNativeViewInput(partialJson: string): { title: string; view: NativeViewSpec } | null {
  if (!/"template"\s*:\s*"@native\/ui\/view"/.test(partialJson)) return null
  const titleMatch = partialJson.match(/"title"\s*:\s*"((?:[^"\\]|\\.)*)"/)
  let title = 'view'
  if (titleMatch) {
    try { title = JSON.parse(`"${titleMatch[1]}"`) } catch { title = titleMatch[1] }
  }
  const dataIdx = partialJson.search(/"data"\s*:\s*\{/)
  if (dataIdx === -1) return null
  const dataSlice = partialJson.slice(dataIdx)

  let state: NativeViewState | undefined
  const stateMatch = /"state"\s*:\s*\{/.exec(dataSlice)
  if (stateMatch) {
    const braceIdx = dataSlice.indexOf('{', stateMatch.index)
    const parsedState = extractBalancedJson(dataSlice, braceIdx)
    if (parsedState) state = parseStateRecord(parsedState.value)
  }

  const childrenMatch = /"children"\s*:\s*\[/.exec(dataSlice)
  if (!childrenMatch) return null
  const bracketIdx = dataSlice.indexOf('[', childrenMatch.index)
  const items = extractCompletedArrayItems(dataSlice, bracketIdx)
  if (items.length === 0) return null
  const view = parseNativeViewSpec({ state, children: items })
  if (!view) return null
  return { title, view }
}
