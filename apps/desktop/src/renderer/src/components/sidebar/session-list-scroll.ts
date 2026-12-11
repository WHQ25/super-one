import { observeElementRect } from '@tanstack/react-virtual'
import { SESSION_LIST_CAP_PX, shareListRoom } from '@superone/shared/list-room-share'
import { environmentSections, type EnvironmentSection } from '@/lib/multi-host/group-projects'
import { SIDEBAR_MORPH_TARGET_ATTRIBUTE } from './SidebarCollapse'
import type { EnvironmentBucket, SidebarSort } from '@/lib/multi-host/types'

/** One line plus the row's vertical padding. `measureElement` corrects a wrap or an open child list. */
export const SESSION_ROW_ESTIMATE = 32

/**
 * Active and settled lists share this cap. The viewport inherits it, so the
 * scrollport is the capped box. `overscroll-contain` stops the browser from
 * chaining a wheel into the sidebar on its own; `chainSessionListWheel`
 * forwards that wheel once this viewport is already at the edge, including
 * past a nested list that is also at its edge.
 */
const SESSION_LIST_SCROLL_BEHAVIOR =
  'sidebar-scroll min-h-0 min-w-0 [&_[data-slot=scroll-area-viewport]]:max-h-[inherit] [&_[data-slot=scroll-area-viewport]]:overscroll-contain [&_[data-slot=scroll-area-viewport]>div]:block!'

/** Tailwind `max-h-64` at the default 16px root. Keep that class aligned with it. */
export { SESSION_LIST_CAP_PX }

/** Root rows that fill the cap. A longer loaded list can take leftover pane height. */
export const SESSION_LIST_CAP_ROWS = SESSION_LIST_CAP_PX / SESSION_ROW_ESTIMATE

/** Environment headers and project rows are `h-9`. Session rows stay {@link SESSION_ROW_ESTIMATE}. */
export const MULTI_HOST_CHROME_ROW_PX = 36

export const SESSION_LIST_SCROLL_CLASS = `max-h-64 ${SESSION_LIST_SCROLL_BEHAVIOR}`

/** Shorter than the active list, so an expanded parent still fits inside it. */
export const SESSION_CHILD_LIST_SCROLL_CLASS = `max-h-36 ${SESSION_LIST_SCROLL_BEHAVIOR}`

/** Focus mode: the list is the pane, so it takes the parent's height instead of a cap. */
export const SESSION_LIST_FILL_CLASS = `h-full min-h-0 flex-1 ${SESSION_LIST_SCROLL_BEHAVIOR}`

export interface ProjectFocusListSize {
  environmentId: string
  /** Loaded root rows. `hasMore` means another page already exists past the cap. */
  sessionCount: number
  hasMore?: boolean
}

/**
 * `fill` — the only list, so it is the pane.
 * `cap` — shared `max-h-64`. Every environment already overflows it, or this list is shorter than it.
 * `px` — a long list growing into space the short lists leave, or shrinking so those lists stay on screen.
 */
export type ProjectFocusListMax =
  | { kind: 'fill' }
  | { kind: 'cap' }
  | { kind: 'px'; maxHeight: number }

const ENVIRONMENT_HEADING_PX = SESSION_ROW_ESTIMATE

function listIsLong(list: ProjectFocusListSize): boolean {
  return list.hasMore === true || list.sessionCount >= SESSION_LIST_CAP_ROWS
}

function pixelCap(maxHeight: number): ProjectFocusListMax {
  if (maxHeight <= 0 || maxHeight === SESSION_LIST_CAP_PX) return { kind: 'cap' }
  return { kind: 'px', maxHeight }
}

/**
 * Max height of each list that shares a pane.
 * The fixed cap stays only when more than one environment already has more
 * rows than that cap. Otherwise a short list keeps the cap (it does not
 * fill it) and a long list takes the pane that remains.
 * The only checkout list is the pane.
 */
export function projectFocusSessionListMaxHeights(
  lists: readonly ProjectFocusListSize[],
  availablePx: number,
): ProjectFocusListMax[] {
  if (lists.length === 0) return []
  if (lists.length === 1) return [{ kind: 'fill' }]

  const environments = new Map<string, ProjectFocusListSize[]>()
  for (const list of lists) {
    const group = environments.get(list.environmentId) ?? []
    group.push(list)
    environments.set(list.environmentId, group)
  }
  const overflows = lists.map(listIsLong)
  const everyEnvironmentIsLong = [...environments.values()].every((group) => group.some(listIsLong))
  if (environments.size > 1 && everyEnvironmentIsLong) return lists.map(() => ({ kind: 'cap' }))
  if (!(availablePx > 0)) return lists.map(() => ({ kind: 'cap' }))

  const headingPx = environments.size > 1 ? environments.size * ENVIRONMENT_HEADING_PX : 0
  const shortPx = lists.reduce((sum, list, index) => (
    overflows[index] ? sum : sum + list.sessionCount * SESSION_ROW_ESTIMATE
  ), 0)
  const longIndexes = overflows.flatMap((overflowsAt, index) => (overflowsAt ? [index] : []))
  const room = Math.max(0, availablePx - headingPx - shortPx)
  if (longIndexes.length === 0 || room <= 0) return lists.map(() => ({ kind: 'cap' }))

  const base = Math.floor(room / longIndexes.length)
  const lastLong = longIndexes[longIndexes.length - 1]
  let used = 0
  return lists.map((_, index) => {
    if (!overflows[index]) return { kind: 'cap' }
    const maxHeight = index === lastLong ? room - used : base
    if (index !== lastLong) used += base
    return pixelCap(maxHeight)
  })
}

export interface MultiHostSectionMeasure {
  /** Device content outside its active session lists: project rows, attention rows, Settled. */
  fixedPx: number
  /** Full content height of each mounted active session list, keyed by project path. */
  sessions: readonly { key: string; contentPx: number }[]
}

export interface MultiHostSectionSize extends MultiHostSectionMeasure {
  environmentId: string
  /** False when the device is collapsed or offline: only its header remains. */
  open: boolean
}

function sectionDemand(section: MultiHostSectionMeasure): number {
  return section.sessions.reduce((sum, list) => sum + list.contentPx, section.fixedPx)
}

/**
 * Unfocused multi-host: one project scroll per device, sized from measured
 * content. Every device first takes what it needs up to the shared cap. Any
 * room left goes to the devices that still overflow: each round fills the
 * smallest remaining need evenly, or splits the rest evenly when it cannot.
 * Session lists inside a device share that device's height the same way, so
 * none shrinks below the cap to fit sibling projects; the device scroll still
 * reaches those projects.
 */
export function multiHostProjectListMaxHeights(
  sections: readonly MultiHostSectionSize[],
  paneHeight: number,
): { projects: Map<string, ProjectFocusListMax>; sessions: Map<string, number> } {
  const projects = new Map<string, ProjectFocusListMax>(sections.map((section) => [section.environmentId, { kind: 'cap' }]))
  const sessions = new Map<string, number>()
  if (!(paneHeight > 0)) return { projects, sessions }
  const open = sections.filter((section) => section.open)
  const devices = shareListRoom(open.map(sectionDemand), paneHeight - sections.length * MULTI_HOST_CHROME_ROW_PX)
  open.forEach((section, index) => {
    const device = devices[index]!
    projects.set(section.environmentId, pixelCap(device))
    const lists = shareListRoom(section.sessions.map((list) => list.contentPx), device - section.fixedPx)
    section.sessions.forEach((list, listIndex) => {
      const maxHeight = lists[listIndex]!
      if (maxHeight > SESSION_LIST_CAP_PX) sessions.set(list.key, maxHeight)
    })
  })
  return { projects, sessions }
}

function scrollContent(scrollArea: Element): HTMLElement | null {
  return scrollArea.querySelector<HTMLElement>(':scope > [data-slot="scroll-area-viewport"] > *')
}

/**
 * Height a device's content will have once its easing project bodies settle,
 * minus what it shows now. Only the outermost easing box counts: its target
 * already includes whatever it contains.
 */
function unsettledMorphPx(content: Element): number {
  let px = 0
  for (const morph of content.querySelectorAll<HTMLElement>(`[${SIDEBAR_MORPH_TARGET_ATTRIBUTE}]`)) {
    const enclosing = morph.parentElement?.closest(`[${SIDEBAR_MORPH_TARGET_ATTRIBUTE}]`)
    if (enclosing && content.contains(enclosing)) continue
    const target = Number(morph.getAttribute(SIDEBAR_MORPH_TARGET_ATTRIBUTE))
    if (Number.isFinite(target)) px += target - morph.getBoundingClientRect().height
  }
  return px
}

/**
 * `settled` measures each device as it will be once its project bodies finish
 * easing, so a toggle can size every list for its end state on the first
 * frame. Without it the measure follows the ease, frame by frame.
 */
export function measureMultiHostSections(
  root: HTMLElement,
  track: (element: Element) => void,
  settled = false,
): Map<string, MultiHostSectionMeasure> {
  const sizes = new Map<string, MultiHostSectionMeasure>()
  for (const list of root.querySelectorAll('[data-environment-id] [data-environment-project-list]')) {
    const environmentId = list.closest('[data-environment-id]')?.getAttribute('data-environment-id')
    const content = scrollContent(list)
    if (!environmentId || !content) continue
    track(content)
    let boxesPx = 0
    const sessions: { key: string; contentPx: number }[] = []
    for (const active of content.querySelectorAll('[data-active-session-list]')) {
      const key = active.closest('[data-project-key]')?.getAttribute('data-project-key')
      const inner = scrollContent(active)
      if (!key || !inner) continue
      track(inner)
      boxesPx += active.getBoundingClientRect().height
      sessions.push({ key, contentPx: Math.ceil(inner.getBoundingClientRect().height) })
    }
    const contentPx = content.getBoundingClientRect().height
    // The easing box and its target are fractional mid-ease; the small slack keeps
    // their constant sum from rounding up a pixel on some frames.
    const fixedPx = settled
      ? Math.ceil(contentPx + unsettledMorphPx(content) - boxesPx - 0.01)
      : Math.ceil(contentPx - boxesPx)
    sizes.set(environmentId, { fixedPx, sessions })
  }
  return sizes
}

const HEIGHT_TRANSITION_MS = 120
export const MULTI_HOST_REBALANCE_DELAY_MS = 400

export interface MultiHostHeights {
  projects: Map<string, ProjectFocusListMax>
  sessions: Map<string, number>
}

/** Environment project lists and per-project session lists, by environment id and project path. */
export interface MultiHostListKeys {
  environments: ReadonlySet<string>
  sessions: ReadonlySet<string>
}

export interface MultiHostToggleState {
  collapsedEnvironmentIds: readonly string[]
  expandedProjectKeys: ReadonlySet<string>
}

function symmetricDifference(a: Iterable<string>, b: Iterable<string>): string[] {
  const left = new Set(a)
  const right = new Set(b)
  return [...[...left].filter((key) => !right.has(key)), ...[...right].filter((key) => !left.has(key))]
}

/** One environment or project toggled by a single click. */
export interface MultiHostToggle {
  environmentId: string
  /** Set when a project row, not its environment header, was toggled. */
  projectKey?: string
  /** The toggle opened the list instead of closing it. */
  opened: boolean
  /** Lists rendered before the toggled row. */
  above: MultiHostListKeys
}

/**
 * A row's top is the sum of the heights before it in the pane, so only the
 * lists in `above` can slide the clicked row out from under the pointer.
 * Returns null unless exactly one environment or project changed.
 */
export function multiHostToggle(
  sections: readonly EnvironmentSection[],
  prev: MultiHostToggleState,
  next: MultiHostToggleState,
): MultiHostToggle | null {
  const environmentChanges = symmetricDifference(prev.collapsedEnvironmentIds, next.collapsedEnvironmentIds)
  const projectChanges = symmetricDifference(prev.expandedProjectKeys, next.expandedProjectKeys)
  if (environmentChanges.length + projectChanges.length !== 1) return null
  const environments = new Set<string>()
  const sessions = new Set<string>()
  for (const { bucket, checkouts } of sections) {
    const environmentId = bucket.environmentId
    if (environmentId === environmentChanges[0]) {
      const opened = !next.collapsedEnvironmentIds.includes(environmentId)
      return { environmentId, opened, above: { environments, sessions } }
    }
    const projectKey = projectChanges[0]
    const projectIndex = checkouts.findIndex((checkout) => checkout.pathKey === projectKey)
    if (projectKey !== undefined && projectIndex >= 0) {
      for (const checkout of checkouts.slice(0, projectIndex)) sessions.add(checkout.pathKey)
      const opened = next.expandedProjectKeys.has(projectKey)
      return { environmentId, projectKey, opened, above: { environments, sessions } }
    }
    environments.add(environmentId)
    for (const checkout of checkouts) sessions.add(checkout.pathKey)
  }
  return null
}

/** `target`, with each held list kept at its height in `base`. */
export function holdMultiHostHeights(
  target: MultiHostHeights,
  base: MultiHostHeights,
  held: MultiHostListKeys,
): MultiHostHeights {
  const projects = new Map(target.projects)
  const sessions = new Map(target.sessions)
  for (const id of held.environments) {
    const max = base.projects.get(id)
    if (max) projects.set(id, max)
    else projects.delete(id)
  }
  for (const key of held.sessions) {
    const max = base.sessions.get(key)
    if (max != null) sessions.set(key, max)
    else sessions.delete(key)
  }
  return { projects, sessions }
}

export function heightSections(
  environments: readonly EnvironmentBucket[],
  sort: SidebarSort,
  collapsedIds: ReadonlySet<string>,
  measured: ReadonlyMap<string, MultiHostSectionMeasure>,
): MultiHostSectionSize[] {
  return environmentSections(environments, sort)
    .filter(({ bucket }) => bucket.connection !== 'offline')
    .map(({ bucket }) => {
      const open = !collapsedIds.has(bucket.environmentId)
      const size = open ? measured.get(bucket.environmentId) : undefined
      return { environmentId: bucket.environmentId, open, fixedPx: size?.fixedPx ?? 0, sessions: size?.sessions ?? [] }
    })
}

export function applyScrollMaxHeight(
  element: HTMLElement,
  maxHeight: number | undefined,
  animations?: Map<string, Animation>,
  key?: string,
): void {
  if (animations && key) {
    const active = animations.get(key)
    if (active) {
      active.cancel()
      animations.delete(key)
    }
  }
  element.style.maxHeight = maxHeight != null ? `${maxHeight}px` : ''
}

export function syncMultiHostHeightsToDom(
  viewport: HTMLElement,
  heights: { projects: ReadonlyMap<string, ProjectFocusListMax>; sessions: ReadonlyMap<string, number> },
  collapsedIds: ReadonlySet<string>,
  animations?: Map<string, Animation>,
): void {
  for (const section of viewport.querySelectorAll<HTMLElement>('[data-environment-id]')) {
    const environmentId = section.getAttribute('data-environment-id')
    if (!environmentId || collapsedIds.has(environmentId)) continue
    const list = section.querySelector<HTMLElement>('[data-environment-project-list]')
    if (list) {
      const max = heights.projects.get(environmentId)
      applyScrollMaxHeight(list, max?.kind === 'px' ? max.maxHeight : undefined, animations, `env:${environmentId}`)
    }
    for (const project of section.querySelectorAll<HTMLElement>('[data-project-key]')) {
      const projectKey = project.getAttribute('data-project-key')
      const active = project.querySelector<HTMLElement>('[data-active-session-list]')
      if (!projectKey || !active) continue
      applyScrollMaxHeight(active, heights.sessions.get(projectKey), animations, `session:${projectKey}`)
    }
  }
}

export function snapshotMultiHostHeights(
  viewport: HTMLElement,
  renderedHeights: ReadonlyMap<string, number>,
  animations: ReadonlyMap<string, Animation>,
): Map<string, number> {
  const snapshot = new Map(renderedHeights)
  for (const section of viewport.querySelectorAll<HTMLElement>('[data-environment-id]')) {
    const id = section.getAttribute('data-environment-id')
    if (!id) continue
    const list = section.querySelector<HTMLElement>('[data-environment-project-list]')
    if (list) {
      const height = list.getBoundingClientRect().height
      if (height > 0) snapshot.set(`env:${id}`, height)
    }
    for (const project of section.querySelectorAll<HTMLElement>('[data-project-key]')) {
      const pathKey = project.getAttribute('data-project-key')
      const active = project.querySelector<HTMLElement>('[data-active-session-list]')
      if (!pathKey || !active) continue
      const height = active.getBoundingClientRect().height
      if (height > 0) snapshot.set(`session:${pathKey}`, height)
    }
  }
  for (const [key, animation] of animations) {
    if (animation.playState !== 'running') continue
    if (key.startsWith('env:')) {
      const id = key.slice(4)
      for (const section of viewport.querySelectorAll<HTMLElement>('[data-environment-id]')) {
        if (section.getAttribute('data-environment-id') !== id) continue
        const list = section.querySelector<HTMLElement>('[data-environment-project-list]')
        if (list) snapshot.set(key, list.getBoundingClientRect().height)
        break
      }
    } else if (key.startsWith('session:')) {
      const pathKey = key.slice(8)
      for (const project of viewport.querySelectorAll<HTMLElement>('[data-project-key]')) {
        if (project.getAttribute('data-project-key') !== pathKey) continue
        const active = project.querySelector<HTMLElement>('[data-active-session-list]')
        if (active) snapshot.set(key, active.getBoundingClientRect().height)
        break
      }
    }
  }
  return snapshot
}

function animateElementMaxHeight(
  element: HTMLElement,
  key: string,
  prevHeights: ReadonlyMap<string, number>,
  renderedHeights: Map<string, number>,
  animations: Map<string, Animation>,
  skipAnimation: boolean,
): void {
  const active = animations.get(key)
  const from = active?.playState === 'running'
    ? element.getBoundingClientRect().height
    : prevHeights.get(key)
  if (active) {
    active.cancel()
    animations.delete(key)
  }
  const to = element.getBoundingClientRect().height
  renderedHeights.set(key, to)
  if (skipAnimation || from == null || !(from > 0) || !(to > 0) || Math.abs(from - to) < 0.5) return
  if (typeof element.animate !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const animation = element.animate(
    [{ maxHeight: `${from}px` }, { maxHeight: `${to}px` }],
    { duration: HEIGHT_TRANSITION_MS, easing: 'ease-out' },
  )
  animations.set(key, animation)
  animation.onfinish = () => {
    if (animations.get(key) === animation) animations.delete(key)
  }
  animation.oncancel = () => {
    if (animations.get(key) === animation) animations.delete(key)
  }
}

export function animateMultiHostHeightChanges(
  viewport: HTMLElement,
  collapsedIds: ReadonlySet<string>,
  /** Lists that just mounted inside an opening fold take their height at once. */
  newlyOpened: MultiHostListKeys,
  prevHeights: ReadonlyMap<string, number>,
  renderedHeights: Map<string, number>,
  animations: Map<string, Animation>,
): void {
  for (const section of viewport.querySelectorAll<HTMLElement>('[data-environment-id]')) {
    const environmentId = section.getAttribute('data-environment-id')
    if (!environmentId || collapsedIds.has(environmentId)) continue
    const skip = newlyOpened.environments.has(environmentId)
    const list = section.querySelector<HTMLElement>('[data-environment-project-list]')
    if (list) {
      animateElementMaxHeight(list, `env:${environmentId}`, prevHeights, renderedHeights, animations, skip)
    }
    for (const project of section.querySelectorAll<HTMLElement>('[data-project-key]')) {
      const projectKey = project.getAttribute('data-project-key')
      const active = project.querySelector<HTMLElement>('[data-active-session-list]')
      if (!projectKey || !active) continue
      animateElementMaxHeight(active, `session:${projectKey}`, prevHeights, renderedHeights, animations, skip || newlyOpened.sessions.has(projectKey))
    }
  }
}

export function syncProjectFocusHeightsToDom(
  pane: HTMLElement,
  keys: readonly string[],
  maxes: readonly ProjectFocusListMax[],
): void {
  const byKey = new Map(keys.map((key, index) => [key, maxes[index]]))
  for (const project of pane.querySelectorAll<HTMLElement>('[data-project-key]')) {
    const key = project.getAttribute('data-project-key')
    const active = project.querySelector<HTMLElement>('[data-active-session-list]')
    if (!key || !active) continue
    const max = byKey.get(key)
    applyScrollMaxHeight(active, max?.kind === 'px' ? max.maxHeight : undefined)
  }
}

/**
 * jsdom, and the frame before max-height resolves, report a 0px viewport.
 * Mounting the loaded rows keeps that frame from painting an empty list.
 * A laid-out viewport replaces this on the next observation.
 */
const UNMEASURED_VIEWPORT_HEIGHT = 100_000

/**
 * A row with no layout box (jsdom) must keep its estimate. Caching a 0px
 * measure collapses the window and drops the first rows.
 */
export function measureSessionListRow(
  element: HTMLElement,
  entry: ResizeObserverEntry | undefined,
  instance: {
    options: { estimateSize: (index: number) => number; horizontal?: boolean }
    indexFromElement: (node: HTMLElement) => number
  },
): number {
  const box = entry?.borderBoxSize?.[0]
  const measured = box
    ? (instance.options.horizontal ? box.inlineSize : box.blockSize)
    : element[instance.options.horizontal ? 'offsetWidth' : 'offsetHeight']
  if (measured > 0) return measured
  return instance.options.estimateSize(instance.indexFromElement(element))
}

export const observeSessionListRect: typeof observeElementRect = (instance, cb) => {
  return observeElementRect(instance, (rect) => {
    if (rect.height > 0) {
      cb(rect)
      return
    }
    cb({ width: rect.width || 240, height: UNMEASURED_VIEWPORT_HEIGHT })
  })
}

function canScrollY(el: HTMLElement, deltaY: number): boolean {
  const overflow = getComputedStyle(el).overflowY
  if (overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') return false
  const max = el.scrollHeight - el.clientHeight
  if (max <= 1) return false
  if (deltaY < 0) return el.scrollTop > 0
  return el.scrollTop < max - 1
}

/** The nearest ancestor that can still move in this wheel's direction. */
export function nextVerticalScrollport(start: HTMLElement, deltaY: number): HTMLElement | null {
  let current = start.parentElement
  while (current) {
    if (canScrollY(current, deltaY)) return current
    current = current.parentElement
  }
  return null
}

/**
 * While this list can still scroll, it keeps the wheel. At the top or bottom,
 * the same wheel moves the nearest ancestor that still has room, so a flick
 * continues into the project list instead of stopping dead.
 */
export function chainSessionListWheel(
  viewport: HTMLElement,
  event: { deltaY: number; ctrlKey?: boolean; metaKey?: boolean; stopPropagation: () => void },
): void {
  if (event.deltaY === 0 || event.ctrlKey || event.metaKey) return
  const max = viewport.scrollHeight - viewport.clientHeight
  const atEdge = event.deltaY < 0 ? viewport.scrollTop <= 0 : viewport.scrollTop >= max - 1
  if (!atEdge) {
    event.stopPropagation()
    return
  }
  const parent = nextVerticalScrollport(viewport, event.deltaY)
  if (parent) parent.scrollTop += event.deltaY
  event.stopPropagation()
}
