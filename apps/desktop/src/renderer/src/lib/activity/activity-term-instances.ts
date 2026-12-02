import { disposeTermInstance, type TermInstance } from '@/stores/terminal'

// Activity-panel terminals keep their own instance registry, fully decoupled
// from the bottom terminal panel (which keys off useTerminalStore.instances).
// window.terminal.onTerminalEvent is a global broadcast and each track only
// writes to xterms it owns, so a terminalId living here is invisible to the
// bottom panel's listener — the two tracks never double-write the same buffer.
// The registry never loads xterm: instances are created by the lazy terminal
// panel (`components/activity/activity-terminal`), so closing a tab stays cheap.
const activityInstances = new Map<string, TermInstance>()

export function getActivityTermInstance(terminalId: string): TermInstance | undefined {
  return activityInstances.get(terminalId)
}

export function setActivityTermInstance(terminalId: string, inst: TermInstance): void {
  activityInstances.set(terminalId, inst)
}

export function disposeActivityTermInstance(terminalId: string): void {
  const inst = activityInstances.get(terminalId)
  if (!inst) return
  disposeTermInstance(inst)
  activityInstances.delete(terminalId)
}
