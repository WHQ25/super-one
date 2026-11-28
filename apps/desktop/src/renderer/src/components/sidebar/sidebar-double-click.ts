import type { MouseEvent as ReactMouseEvent } from 'react'

const DOUBLE_CLICK_GUARD_MS = 650

let lastFirstClick: { key: string; time: number } | null = null

export function recordSidebarFocusClick(event: ReactMouseEvent<Element>, key: string): void {
  if (event.detail !== 1) return
  lastFirstClick = { key, time: Date.now() }
}

export function shouldAllowSidebarFocusDoubleClick(event: ReactMouseEvent<Element>, key: string): boolean {
  if (
    event.detail >= 2
    && lastFirstClick !== null
    && lastFirstClick.key !== key
    && Date.now() - lastFirstClick.time <= DOUBLE_CLICK_GUARD_MS
  ) {
    return false
  }
  lastFirstClick = null
  return true
}

export function resetSidebarDoubleClick(): void {
  lastFirstClick = null
}
