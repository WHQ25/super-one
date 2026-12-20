import type { NativeViewState } from './native-view-expr'

export type NativeViewTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

export type NativeViewAction =
  | { type: 'sendPrompt'; text: string }
  | { type: 'openLink'; url: string }
  | { type: 'setState'; patch: NativeViewState }

export interface NativeViewStackNode {
  type: 'stack'
  gap?: 'sm' | 'md' | 'lg'
  children: NativeViewNode[]
}

export interface NativeViewRowNode {
  type: 'row'
  gap?: 'sm' | 'md' | 'lg'
  justify?: 'start' | 'between' | 'end'
  children: NativeViewNode[]
}

export interface NativeViewGridNode {
  type: 'grid'
  columns?: number
  children: NativeViewNode[]
}

export interface NativeViewCardNode {
  type: 'card'
  title?: string
  subtitle?: string
  badge?: string
  featured?: boolean
  children: NativeViewNode[]
}

export interface NativeViewTextNode {
  type: 'text'
  value: string
  variant?: 'title' | 'heading' | 'body' | 'muted' | 'mono'
}

export interface NativeViewMetricNode {
  type: 'metric'
  label: string
  value: string
  delta?: string
  tone?: NativeViewTone
}

export interface NativeViewBadgeNode {
  type: 'badge'
  label: string
  tone?: NativeViewTone
}

export interface NativeViewDividerNode {
  type: 'divider'
}

export interface NativeViewTableColumn {
  key: string
  label: string
  align?: 'left' | 'right'
}

export interface NativeViewTableNode {
  type: 'table'
  columns: NativeViewTableColumn[]
  rows: Array<Record<string, string | number | boolean>>
  sortable?: boolean
  searchable?: boolean
}

export interface NativeViewChartDatum {
  label: string
  value: number | string
  tone?: NativeViewTone
}

export interface NativeViewChartNode {
  type: 'chart'
  chartType: 'bar' | 'line' | 'pie'
  data: NativeViewChartDatum[]
  height?: number
  unit?: string
}

export interface NativeViewSliderNode {
  type: 'slider'
  label: string
  bind: string
  min: number
  max: number
  step?: number
  unit?: string
}

export interface NativeViewToggleNode {
  type: 'toggle'
  label: string
  bind: string
  description?: string
}

export interface NativeViewSelectNode {
  type: 'select'
  label: string
  bind: string
  options: Array<{ label: string; value: string }>
}

export interface NativeViewTabsNode {
  type: 'tabs'
  bind?: string
  items: Array<{ id: string; label: string; children: NativeViewNode[] }>
}

export interface NativeViewButtonNode {
  type: 'button'
  label: string
  variant?: 'default' | 'primary'
  action: NativeViewAction
}

export type NativeViewNode =
  | NativeViewStackNode
  | NativeViewRowNode
  | NativeViewGridNode
  | NativeViewCardNode
  | NativeViewTextNode
  | NativeViewMetricNode
  | NativeViewBadgeNode
  | NativeViewDividerNode
  | NativeViewTableNode
  | NativeViewChartNode
  | NativeViewSliderNode
  | NativeViewToggleNode
  | NativeViewSelectNode
  | NativeViewTabsNode
  | NativeViewButtonNode

export interface NativeViewSpec {
  version: 1
  state?: NativeViewState
  children: NativeViewNode[]
}
