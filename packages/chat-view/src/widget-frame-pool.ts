import { useCallback, useEffect, useState } from 'react'

export interface WidgetFramePoolEntry {
  id: string
  priority: number
  visible: boolean
  active: boolean
  lastUsedAt: number
  onChange: (active: boolean) => void
}

export class WidgetFramePool {
  private maxActive: number
  private clock = 0
  private entries = new Map<string, WidgetFramePoolEntry>()

  constructor(maxActive = 4) {
    this.maxActive = Math.max(1, maxActive)
  }

  setMaxActive(limit: number): void {
    this.maxActive = Math.max(1, limit)
    this.rebalance()
  }

  activeCount(): number {
    let count = 0
    for (const entry of this.entries.values()) {
      if (entry.active) count += 1
    }
    return count
  }

  isActive(id: string): boolean {
    return this.entries.get(id)?.active ?? true
  }

  register(
    id: string,
    options: { priority: number; visible: boolean; onChange: (active: boolean) => void },
  ): () => void {
    const entry: WidgetFramePoolEntry = {
      id,
      priority: options.priority,
      visible: options.visible,
      active: options.visible || this.activeCount() < this.maxActive,
      lastUsedAt: ++this.clock,
      onChange: options.onChange,
    }
    this.entries.set(id, entry)
    this.rebalance()
    return () => {
      this.entries.delete(id)
    }
  }

  update(id: string, patch: { visible?: boolean; priority?: number }): void {
    const entry = this.entries.get(id)
    if (!entry) return
    if (patch.priority !== undefined) entry.priority = patch.priority
    if (patch.visible !== undefined) {
      const becameVisible = patch.visible && !entry.visible
      entry.visible = patch.visible
      if (becameVisible) {
        entry.lastUsedAt = ++this.clock
        if (!entry.active) {
          entry.active = true
          entry.onChange(true)
        }
      }
    }
    this.rebalance()
  }

  resume(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    entry.lastUsedAt = ++this.clock
    if (!entry.active) {
      entry.active = true
      entry.onChange(true)
    }
    this.rebalance()
  }

  private rebalance(): void {
    const activeEntries = [...this.entries.values()].filter((e) => e.active)
    if (activeEntries.length <= this.maxActive) return
    const candidates = activeEntries
      .filter((e) => !e.visible)
      .sort((a, b) => (a.priority - b.priority) || (a.lastUsedAt - b.lastUsedAt))
    let excess = activeEntries.length - this.maxActive
    for (const candidate of candidates) {
      if (excess <= 0) break
      candidate.active = false
      candidate.onChange(false)
      excess -= 1
    }
  }
}

export const mobileWidgetFramePool = new WidgetFramePool(4)

export function widgetEvictionPriority(options: { isSVG: boolean; widgetCode: string; hasPersistedState: boolean }): number {
  const hasScript = /<script\b/i.test(options.widgetCode)
  if (options.isSVG || !hasScript) return 0
  if (options.hasPersistedState) return 1
  return 2
}

export function useWidgetFrameLease(
  id: string,
  node: HTMLElement | null,
  priority: number,
  pool: WidgetFramePool = mobileWidgetFramePool,
): { active: boolean; resume: () => void } {
  const supportsObserver = typeof IntersectionObserver !== 'undefined'
  const [active, setActive] = useState(true)

  useEffect(() => {
    const unregister = pool.register(id, {
      priority,
      visible: !supportsObserver || !node,
      onChange: setActive,
    })
    return unregister
  }, [id, pool, supportsObserver, node, priority])

  useEffect(() => {
    pool.update(id, { priority })
  }, [id, priority, pool])

  useEffect(() => {
    if (!supportsObserver || !node) return
    const observer = new IntersectionObserver(
      (records) => {
        const record = records[records.length - 1]
        if (!record) return
        pool.update(id, { visible: record.isIntersecting })
      },
      { rootMargin: '400px 0px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [id, node, pool, supportsObserver])

  const resume = useCallback(() => {
    pool.resume(id)
  }, [id, pool])

  return { active, resume }
}
