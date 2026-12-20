/** Track live sleep items without marking their turn idle or projecting an old item as live. */
export function trackCodexTurnSleep(onChange: (sleeping: boolean) => void) {
  let sleepingItemId: string | undefined
  return {
    update(item: Record<string, unknown>, started: boolean) {
      if (typeof item.id !== 'string' || !item.id) return
      if (started) {
        if (!sleepingItemId) onChange(true)
        sleepingItemId = item.id
      } else if (sleepingItemId === item.id) {
        sleepingItemId = undefined
        onChange(false)
      }
    },
    clear() {
      if (!sleepingItemId) return
      sleepingItemId = undefined
      onChange(false)
    },
  }
}
