import type { TermInstance } from '@/stores/terminal'
import { applyTerminalEvent, createBaseXterm, forwardTerminalInput } from '@/components/coding/term-instance'
import { getActivityTermInstance, setActivityTermInstance } from '@/lib/activity/activity-term-instances'

export function ensureActivityTermInstance(terminalId: string): TermInstance {
  const existing = getActivityTermInstance(terminalId)
  if (existing) return existing
  const { xterm, fit, search } = createBaseXterm()
  const inst: TermInstance = { xterm, fit, search, lastSeq: 0, writable: true, chunks: new Map() }
  forwardTerminalInput(inst, terminalId)
  setActivityTermInstance(terminalId, inst)
  return inst
}

export function feedActivityTerminal(terminalId: string, event: Parameters<typeof applyTerminalEvent>[1]): void {
  const inst = getActivityTermInstance(terminalId)
  if (inst) applyTerminalEvent(inst, event)
}
