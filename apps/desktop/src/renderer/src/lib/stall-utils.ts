import { useState, useEffect, useRef } from 'react'
import { useChatStore } from '@/stores/chat'
import type { ChatMessage } from '@superone/shared/agent-types'
import type { StallLevel } from '@superone/chat-view/presenters/stall-color'

export { getStallColor, type StallLevel } from '@superone/chat-view/presenters/stall-color'

const STALL_WARNING_MS = 60_000
const STALL_CRITICAL_MS = 120_000

/** Mirrors the `transition-colors duration-500` the stall titles carry, plus a
 *  frame of slack, so the repaint remount lands after the color has settled. */
const STALL_COLOR_SETTLE_MS = 560

export function getStallLevel(lastEventAt: number): StallLevel {
  if (!lastEventAt) return 'normal'
  const gap = Date.now() - lastEventAt
  if (gap >= STALL_CRITICAL_MS) return 'critical'
  if (gap >= STALL_WARNING_MS) return 'warning'
  return 'normal'
}

/**
 * Chromium never repaints the `text-overflow: ellipsis` glyph on a color-only
 * style change: the drawn "…" keeps whatever color it was first painted with
 * until something else invalidates that region (hovering the row, a screenshot
 * capture). A session that stalls red and then recovers therefore renders white
 * text with a red "…" — the mismatch the sidebar showed.
 *
 * Feed this to React's `key` on the element that owns the truncation, so the
 * node is recreated whenever the stall color changes. A fresh layout object is
 * always painted from scratch, which is the only fix that does not depend on
 * Blink's paint-invalidation heuristics.
 *
 * The delayed half matters when the color is *animated*: the stall title carries
 * `transition-colors duration-500`, so at the instant the class changes the
 * painted color is still the old one. Remounting only then re-paints the "…"
 * red again and the transition slides the rest of the text to white behind it —
 * the original bug, one repaint later. So the key also flips once the transition
 * has settled, when the computed color has actually reached its target.
 *
 * Motion utilities share that class string. A turn ending drops them while the
 * color stays put; keying on the raw string remounts the title anyway and the
 * sidebar flashes. Only the color identity drives the key.
 */
const ELLIPSIS_MOTION_CLASS = /^(?:transition(?:-(?:colors|all|opacity|transform|shadow|none))?|duration-\S+|ease-\S+|delay-\S+)$/

function ellipsisColorKey(className: string): string {
  return className.split(/\s+/).filter((token) => token && !ELLIPSIS_MOTION_CLASS.test(token)).join(' ')
}

export function useEllipsisRepaintKey(colorClassName: string): string {
  const colorKey = ellipsisColorKey(colorClassName)
  const [settled, setSettled] = useState(colorKey)

  useEffect(() => {
    if (settled === colorKey) return
    const id = setTimeout(() => setSettled(colorKey), STALL_COLOR_SETTLE_MS)
    return () => clearTimeout(id)
  }, [colorKey, settled])

  return `${colorKey}|${settled}`
}

/**
 * Whether a streaming assistant turn is currently in an active extended-thinking
 * block. Extended thinking (especially summarized thinking on high-effort models)
 * legitimately goes minutes between summary deltas, so the 60s/120s stall
 * heuristic should not paint it amber/red until thinking ends.
 *
 * Scans backwards past interleaved subagent blocks (`parentToolUseId`) and stops
 * at the latest top-level block: once text or a tool call opens after thinking,
 * normal stall detection resumes immediately.
 */
export function isMessageStreamingThinking(
  message: Pick<ChatMessage, 'role' | 'status' | 'content'> | null | undefined,
): boolean {
  if (!message || message.role !== 'assistant' || message.status !== 'streaming') return false
  for (let i = message.content.length - 1; i >= 0; i--) {
    const block = message.content[i]
    if ('parentToolUseId' in block && block.parentToolUseId) continue
    return block.type === 'thinking'
  }
  return false
}

/** Whether a session's active streaming assistant message is currently thinking. */
export function isSessionStreamingThinking(
  session: { status?: string; messages?: readonly Pick<ChatMessage, 'role' | 'status' | 'content'>[] } | null | undefined,
): boolean {
  if (!session || session.status !== 'streaming' || !session.messages?.length) return false
  for (let i = session.messages.length - 1; i >= 0; i--) {
    const msg = session.messages[i]
    if (msg.role !== 'assistant') continue
    return isMessageStreamingThinking(msg)
  }
  return false
}

/**
 * 1 Hz stall-clock reader for a specific session (used by sidebar rows so they
 * do not subscribe to `lastEventAt` or `messages` at stream frequency). Returns
 * `0` (normal) while the session is actively in an extended-thinking block.
 */
export function readSessionStallLastEventAt(folderPath: string, sessionId: string): number {
  const session = useChatStore.getState().projectSessions[folderPath]?._sessions?.[sessionId]
  if (!session || isSessionStreamingThinking(session)) return 0
  return session.lastEventAt ?? 0
}

function readActiveLastEventAt(): number {
  const state = useChatStore.getState()
  if (!state.activeProject) return 0
  const project = state.projectSessions[state.activeProject]
  if (!project?._activeSessionId) return 0
  return readSessionStallLastEventAt(state.activeProject, project._activeSessionId)
}

/**
 * `lastEventAt` may be a plain number or a getter. Prefer the getter when the
 * caller renders per session (e.g. a sidebar row): `lastEventAt` is rewritten on
 * every content delta, so *subscribing* to it re-renders the caller at stream
 * frequency, while this hook only needs the value once per second.
 */
export function useStallLevel(active: boolean, lastEventAt?: number | (() => number)): StallLevel {
  const [level, setLevel] = useState<StallLevel>('normal')
  const lastEventAtRef = useRef(lastEventAt)
  lastEventAtRef.current = lastEventAt

  useEffect(() => {
    if (!active) {
      setLevel('normal')
      return
    }
    const tick = (): void => {
      const source = lastEventAtRef.current
      const ts = typeof source === 'function'
        ? source()
        : source !== undefined
          ? source
          : readActiveLastEventAt()
      setLevel(getStallLevel(ts))
    }
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [active])

  return level
}
