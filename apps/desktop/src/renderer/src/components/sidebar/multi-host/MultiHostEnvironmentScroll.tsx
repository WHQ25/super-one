import { useCallback, useContext, useEffect, useInsertionEffect, useLayoutEffect, useRef, useState, type ComponentProps, type PointerEvent as ReactPointerEvent } from 'react'
import { ScrollArea } from '@superone/ui/components/ui/scroll-area'
import { environmentSections } from '@/lib/multi-host/group-projects'
import type { EnvironmentBucket } from '@/lib/multi-host/types'
import {
  animateMultiHostHeightChanges,
  heightSections,
  holdMultiHostHeights,
  measureMultiHostSections,
  MULTI_HOST_REBALANCE_DELAY_MS,
  multiHostProjectListMaxHeights,
  multiHostToggle,
  snapshotMultiHostHeights,
  syncMultiHostHeightsToDom,
  type MultiHostHeights,
  type MultiHostListKeys,
  type MultiHostSectionMeasure,
  type MultiHostToggleState,
} from '@/components/sidebar/session-list-scroll'
import {
  EnvironmentDragBridgeContext,
  EnvironmentHeader,
  MultiHostListMountContext,
  MultiHostProjectList,
  OfflineEnvironmentGroup,
  type EnvironmentDragBridge,
} from './MultiHostProjectList'

const EMPTY_ID_SET = new Set<string>()
const NO_LISTS: MultiHostListKeys = { environments: EMPTY_ID_SET, sessions: EMPTY_ID_SET }

function scrolledEnvironmentList(viewport: HTMLElement, environmentId: string): boolean {
  for (const section of viewport.querySelectorAll<HTMLElement>('[data-environment-id]')) {
    if (section.getAttribute('data-environment-id') !== environmentId) continue
    const list = section.querySelector('[data-environment-project-list] > [data-slot="scroll-area-viewport"]')
    return (list?.scrollTop ?? 0) > 0
  }
  return false
}

type ListProps = ComponentProps<typeof MultiHostProjectList>

/**
 * Keeps the active device name at the top of the multi-host list without
 * painting a bar. The name is a sibling of the scrollport, and the scrollport
 * clips its top band to that name so project rows end at the name's lower edge.
 */
export function MultiHostEnvironmentScroll(props: ListProps) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const pinRef = useRef<HTMLDivElement>(null)
  const pinnedIdRef = useRef<string | null>(null)
  const obscuredKeyRef = useRef('')
  const [pinnedId, setPinnedId] = useState<string | null>(null)
  const [obscuredIds, setObscuredIds] = useState<string[]>([])
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragBridge] = useState<EnvironmentDragBridge>(() => ({ handles: new Map(), onDraggingChange: setDraggingId }))
  const [paneHeight, setPaneHeight] = useState(0)
  const [sectionSizes, setSectionSizes] = useState<ReadonlyMap<string, MultiHostSectionMeasure>>()
  const [, setRebalanceTick] = useState(0)
  const paneHeightRef = useRef(0)
  const sectionSizesRef = useRef<ReadonlyMap<string, MultiHostSectionMeasure> | undefined>(undefined)
  const renderedHeightsRef = useRef(new Map<string, number>())
  const animationsRef = useRef(new Map<string, Animation>())
  const measureNowRef = useRef<((skipDomSync?: boolean) => ReadonlyMap<string, MultiHostSectionMeasure> | undefined) | null>(null)
  const lastHeightsRef = useRef<MultiHostHeights | null>(null)
  const frozenHeightsRef = useRef<MultiHostHeights | null>(null)
  // Set while a toggle holds only the lists above its row: `base` is what they
  // showed before the click, `opened` the list it opened. Null with frozen
  // heights holds every list.
  const heldListsRef = useRef<{ base: MultiHostHeights; keys: MultiHostListKeys; opened: MultiHostListKeys } | null>(null)
  const rebalanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latestPropsRef = useRef(props)
  // Children's mount layout effects measure through these props, so they are
  // current before any layout effect runs.
  useInsertionEffect(() => {
    latestPropsRef.current = props
  })

  const collapsedKey = props.collapsedEnvironmentIds.join('\0')
  const expandedProjectKey = [...props.expandedProjectKeys].sort().join('\0')
  const toggleKey = `${collapsedKey}\x01${expandedProjectKey}`
  const prevToggleKeyRef = useRef(toggleKey)
  const prevToggleStateRef = useRef<MultiHostToggleState>(props)

  const liveHeights = props.groupBy === 'environment' && !props.flat && sectionSizes
    ? multiHostProjectListMaxHeights(
        heightSections(props.environments, props.sort, new Set(props.collapsedEnvironmentIds), sectionSizes),
        paneHeight,
      )
    : null

  /* eslint-disable react-hooks/refs -- a toggle freezes the heights it last rendered until its layout effect releases the lists below the clicked row and the debounced rebalance releases the rest; the measurement observers and timers own these refs between renders, so they cannot move into state */
  if (prevToggleKeyRef.current !== toggleKey && frozenHeightsRef.current === null && lastHeightsRef.current !== null) {
    frozenHeightsRef.current = {
      projects: new Map(lastHeightsRef.current.projects),
      sessions: new Map(lastHeightsRef.current.sessions),
    }
  }

  const displayedHeights = frozenHeightsRef.current ?? liveHeights
  if (frozenHeightsRef.current === null && liveHeights !== null) {
    lastHeightsRef.current = liveHeights
  }
  /* eslint-enable react-hooks/refs -- end of the render-time height freeze */

  const computeCurrentHeights = (
    sizes: ReadonlyMap<string, MultiHostSectionMeasure> | undefined,
    pane: number,
  ) => {
    const current = latestPropsRef.current
    if (current.groupBy !== 'environment' || current.flat || !sizes) return null
    const collapsed = new Set(current.collapsedEnvironmentIds)
    return multiHostProjectListMaxHeights(
      heightSections(current.environments, current.sort, collapsed, sizes),
      pane,
    )
  }

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const content = viewport?.firstElementChild
    if (!viewport || !content || typeof ResizeObserver === 'undefined') return
    const tracked = new Set<Element>()
    const observedBoxes = new Set<Element>()
    let lastKey = ''
    const boxObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const target = entry.target as HTMLElement
        const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height
        if (target.hasAttribute('data-environment-project-list')) {
          const envId = target.closest('[data-environment-id]')?.getAttribute('data-environment-id')
          if (envId) renderedHeightsRef.current.set(`env:${envId}`, height)
        } else if (target.hasAttribute('data-active-session-list')) {
          const projectKey = target.closest('[data-project-key]')?.getAttribute('data-project-key')
          if (projectKey) renderedHeightsRef.current.set(`session:${projectKey}`, height)
        }
      }
    })
    const syncBoxes = () => {
      for (const element of observedBoxes) {
        if (element.isConnected) continue
        boxObserver.unobserve(element)
        observedBoxes.delete(element)
      }
      for (const box of viewport.querySelectorAll('[data-environment-project-list], [data-active-session-list]')) {
        if (observedBoxes.has(box)) continue
        observedBoxes.add(box)
        boxObserver.observe(box)
      }
    }
    const measure = (skipDomSync = false) => {
      for (const element of tracked) {
        if (element.isConnected) continue
        observer.unobserve(element)
        tracked.delete(element)
      }
      syncBoxes()
      // Through a toggle's window, size for where the project bodies settle so
      // the lists ease once with them instead of chasing every frame.
      const next = measureMultiHostSections(viewport, (element) => {
        if (tracked.has(element)) return
        tracked.add(element)
        observer.observe(element)
      }, frozenHeightsRef.current !== null)
      const key = JSON.stringify([...next])
      if (key === lastKey) return sectionSizesRef.current
      lastKey = key
      sectionSizesRef.current = next
      if (frozenHeightsRef.current !== null) {
        const held = heldListsRef.current
        if (!held) return next
        const target = computeCurrentHeights(next, paneHeightRef.current)
        if (target) {
          // Late content (sessions that finish loading) eases like the toggle did.
          const prevHeights = snapshotMultiHostHeights(viewport, renderedHeightsRef.current, animationsRef.current)
          const heights = holdMultiHostHeights(target, held.base, held.keys)
          const collapsed = new Set(latestPropsRef.current.collapsedEnvironmentIds)
          frozenHeightsRef.current = heights
          syncMultiHostHeightsToDom(viewport, heights, collapsed, animationsRef.current)
          animateMultiHostHeightChanges(
            viewport,
            collapsed,
            held.opened,
            prevHeights,
            renderedHeightsRef.current,
            animationsRef.current,
          )
        }
        setSectionSizes(next)
        return next
      }
      if (!skipDomSync) {
        const heights = computeCurrentHeights(next, paneHeightRef.current)
        if (heights) {
          lastHeightsRef.current = heights
          syncMultiHostHeightsToDom(
            viewport,
            heights,
            new Set(latestPropsRef.current.collapsedEnvironmentIds),
            animationsRef.current,
          )
        }
      }
      setSectionSizes(next)
      return next
    }
    measureNowRef.current = measure
    const observer = new ResizeObserver(() => measure(true))
    tracked.add(content)
    observer.observe(content)
    measure()
    return () => {
      measureNowRef.current = null
      observer.disconnect()
      boxObserver.disconnect()
    }
  }, [])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const read = () => {
      // The list's own padding stays inside the pane. Counting it as height
      // leaves a few pixels of scroll at the ends once the devices fit.
      const content = viewport.firstElementChild?.firstElementChild as HTMLElement | null
      const style = content ? getComputedStyle(content) : null
      const padding = style
        ? Math.ceil((parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0))
        : 0
      const rectHeight = viewport.getBoundingClientRect().height
      const viewportHeight = rectHeight > 0 ? rectHeight : viewport.clientHeight
      const next = Math.max(0, viewportHeight - padding)
      if (next === paneHeightRef.current) return
      paneHeightRef.current = next
      if (rebalanceTimerRef.current !== null) {
        clearTimeout(rebalanceTimerRef.current)
        rebalanceTimerRef.current = null
      }
      frozenHeightsRef.current = null
      heldListsRef.current = null
      const heights = computeCurrentHeights(sectionSizesRef.current, next)
      if (heights) {
        lastHeightsRef.current = heights
        syncMultiHostHeightsToDom(
          viewport,
          heights,
          new Set(latestPropsRef.current.collapsedEnvironmentIds),
          animationsRef.current,
        )
      }
      setPaneHeight((current) => (current === next ? current : next))
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(read)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [])

  useEffect(() => () => {
    if (rebalanceTimerRef.current !== null) {
      clearTimeout(rebalanceTimerRef.current)
      rebalanceTimerRef.current = null
    }
  }, [])

  /**
   * Snapshot what is painted, then apply `heights` and ease each list from
   * that snapshot. `measured` runs between the two because measuring may
   * reach the DOM first.
   */
  const animateToHeights = (
    viewport: HTMLElement,
    measured: (sizes: ReadonlyMap<string, MultiHostSectionMeasure> | undefined) => MultiHostHeights | null,
    opened: MultiHostListKeys,
  ) => {
    const prevHeights = snapshotMultiHostHeights(viewport, renderedHeightsRef.current, animationsRef.current)
    const sizes = measureNowRef.current?.(true) ?? sectionSizesRef.current
    const heights = measured(sizes)
    if (heights) {
      const collapsed = new Set(latestPropsRef.current.collapsedEnvironmentIds)
      syncMultiHostHeightsToDom(viewport, heights, collapsed, animationsRef.current)
      animateMultiHostHeightChanges(viewport, collapsed, opened, prevHeights, renderedHeightsRef.current, animationsRef.current)
    }
    if (sizes) setSectionSizes(sizes)
  }

  useLayoutEffect(() => {
    if (prevToggleKeyRef.current === toggleKey) return
    prevToggleKeyRef.current = toggleKey
    const prevToggle = prevToggleStateRef.current
    const nextToggle = latestPropsRef.current
    prevToggleStateRef.current = nextToggle
    const pendingRebalance = rebalanceTimerRef.current
    const windowOpen = pendingRebalance !== null
    if (windowOpen) clearTimeout(pendingRebalance)
    // A second toggle inside the window holds every list where it is now.
    heldListsRef.current = null
    rebalanceTimerRef.current = setTimeout(() => {
      rebalanceTimerRef.current = null
      heldListsRef.current = null
      const viewport = viewportRef.current
      if (!viewport) {
        frozenHeightsRef.current = null
        return
      }
      animateToHeights(viewport, (sizes) => {
        const heights = computeCurrentHeights(sizes, paneHeightRef.current)
        frozenHeightsRef.current = null
        if (heights) lastHeightsRef.current = heights
        return heights
      }, NO_LISTS)
      setRebalanceTick((tick) => tick + 1)
    }, MULTI_HOST_REBALANCE_DELAY_MS)

    // The lists after the clicked row cannot move it, so they take their new
    // height now, easing with the fold. Only the lists above it wait out the
    // double-click window. A scrolled pane can clamp its scroll as lists
    // shrink, which moves every row, so it keeps holding everything.
    const viewport = viewportRef.current
    const base = frozenHeightsRef.current
    if (windowOpen || !viewport || !base || viewport.scrollTop > 0) return
    const toggle = multiHostToggle(
      environmentSections(nextToggle.environments, nextToggle.sort),
      prevToggle,
      nextToggle,
    )
    if (!toggle) return
    // A project's own host also holds when its scroll could clamp, or when the
    // project closes: the body is still tall on the first frame, so a raised
    // cap would show it growing before it folds.
    const holdsOwnHost = toggle.projectKey !== undefined
      && (!toggle.opened || scrolledEnvironmentList(viewport, toggle.environmentId))
    const keys = holdsOwnHost
      ? { ...toggle.above, environments: new Set([...toggle.above.environments, toggle.environmentId]) }
      : toggle.above
    const opened = !toggle.opened
      ? NO_LISTS
      : toggle.projectKey !== undefined
        ? { environments: EMPTY_ID_SET, sessions: new Set([toggle.projectKey]) }
        : { environments: new Set([toggle.environmentId]), sessions: EMPTY_ID_SET }
    animateToHeights(viewport, (sizes) => {
      const target = computeCurrentHeights(sizes, paneHeightRef.current)
      if (!target) return null
      heldListsRef.current = { base, keys, opened }
      frozenHeightsRef.current = holdMultiHostHeights(target, base, keys)
      return frozenHeightsRef.current
    }, opened)
  }, [toggleKey])

  const handleListMount = useCallback(() => {
    measureNowRef.current?.()
  }, [])

  const layoutKey = [
    props.groupBy,
    props.sort,
    props.environments.map((bucket) => `${bucket.environmentId}:${bucket.connection}:${bucket.projectsStatus}:${bucket.checkouts.length}`).join('|'),
    props.collapsedEnvironmentIds.join('|'),
    props.expandedProjectKeys.size,
  ].join('~')

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const frame = frameRef.current
    if (!viewport || !frame) return

    const update = () => {
      const top = viewport.getBoundingClientRect().top
      const headers = [...viewport.querySelectorAll<HTMLElement>('[data-environment-id] > [data-slot="environment-section-header"]')]
      let current: HTMLElement | null = null
      let next: HTMLElement | null = null
      for (const header of headers) {
        if (header.getBoundingClientRect().height < 1) continue
        const y = header.getBoundingClientRect().top
        if (y <= top + 0.5) current = header
        else if (!next) next = header
      }
      if (!current || current.getBoundingClientRect().height < 1) {
        frame.style.setProperty('--device-name-clip', '0px')
        if (pinRef.current) pinRef.current.style.transform = ''
        if (pinnedIdRef.current !== null) {
          pinnedIdRef.current = null
          setPinnedId(null)
        }
        if (obscuredKeyRef.current !== '') {
          obscuredKeyRef.current = ''
          setObscuredIds([])
        }
        return
      }

      const height = current.getBoundingClientRect().height
      let overlap = 0
      if (next) {
        const nextTop = next.getBoundingClientRect().top
        if (nextTop < top + height) overlap = Math.min(height, top + height - nextTop)
      }
      const clip = Math.max(0, height - overlap)
      frame.style.setProperty('--device-name-clip', `${clip}px`)
      if (pinRef.current) pinRef.current.style.transform = overlap > 0 ? `translateY(${-overlap}px)` : ''

      const id = current.parentElement?.getAttribute('data-environment-id') ?? null
      if (id !== pinnedIdRef.current) {
        pinnedIdRef.current = id
        setPinnedId(id)
      }
      const obscured = headers.flatMap((header) => {
        const box = header.getBoundingClientRect()
        if (box.height < 1 || box.bottom > top + clip + 0.5) return []
        const sectionId = header.parentElement?.getAttribute('data-environment-id')
        return sectionId ? [sectionId] : []
      })
      const key = obscured.join('\0')
      if (key !== obscuredKeyRef.current) {
        obscuredKeyRef.current = key
        setObscuredIds(obscured)
      }
    }

    update()
    viewport.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(viewport)
    const content = viewport.firstElementChild
    if (content) observer.observe(content)
    return () => {
      viewport.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [layoutKey])

  // While a header is dragged, the real headers show and move with their sections.
  const pinned = draggingId ? null : props.environments.find((bucket) => bucket.environmentId === pinnedId) ?? null
  const shownObscuredIds = draggingId ? NO_IDS : obscuredIds
  const offlineSections = props.groupBy === 'environment' && !props.flat
    ? environmentSections(props.environments, props.sort).filter((section) => section.bucket.connection === 'offline')
    : []

  return (
    // pt-1 and top-1 stay equal. With AppDrawer's mb-1 the gap is 8px.
    // The offline group is a sibling under the scroll. Opening it shortens the host list.
    <div ref={frameRef} className="device-name-clip relative flex h-full min-h-0 min-w-0 flex-col pt-1">
      {/* The viewport's child is `display: table`, whose border-spacing leaves a sliver of scroll at both ends. */}
      <ScrollArea type="scroll" edgeFade viewportRef={viewportRef} className="sidebar-scroll min-h-0 min-w-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!">
        <MultiHostListMountContext.Provider value={handleListMount}>
          <EnvironmentDragBridgeContext.Provider value={dragBridge}>
          <MultiHostProjectList
            {...props}
            obscuredEnvironmentIds={shownObscuredIds}
            paneHeight={paneHeight}
            sectionSizes={sectionSizes}
            environmentHeights={displayedHeights}
          />
          </EnvironmentDragBridgeContext.Provider>
        </MultiHostListMountContext.Provider>
      </ScrollArea>
      {offlineSections.length > 0 && (
        <OfflineEnvironmentGroup
          sections={offlineSections}
          sort={props.sort}
          obscuredEnvironmentIds={shownObscuredIds}
          refreshingConnectionId={props.refreshingConnectionId}
          connectionBusyId={props.connectionBusyId}
          upgradingLabels={props.upgradingLabels}
          onRefreshEnvironment={props.onRefreshEnvironment}
          onToggleConnection={props.onToggleConnection}
          onAddProject={props.onAddProject}
        />
      )}
      {pinned && (
        <div ref={pinRef} data-slot="pinned-device-name" className="pointer-events-none absolute inset-x-0 top-1 z-10 px-2">
          <div className="pointer-events-auto">
            <EnvironmentDragBridgeContext.Provider value={dragBridge}>
              <PinnedHeader {...props} bucket={pinned} />
            </EnvironmentDragBridgeContext.Provider>
          </div>
        </div>
      )}
    </div>
  )
}

const NO_IDS: string[] = []

function PinnedHeader({ bucket, ...props }: ListProps & { bucket: EnvironmentBucket }) {
  const offline = bucket.connection === 'offline'
  const collapsed = props.collapsedEnvironmentIds.includes(bucket.environmentId)
  const bridge = useContext(EnvironmentDragBridgeContext)
  // The covered section owns the drag; its listeners are read when the press lands.
  const dragHandle = bridge && props.onMoveEnvironment
    ? { onPointerDown: (event: ReactPointerEvent) => bridge.handles.get(bucket.environmentId)?.onPointerDown?.(event) }
    : undefined
  return (
    <EnvironmentHeader
      bucket={bucket}
      dragHandle={dragHandle}
      expanded={!offline && !collapsed}
      connectionBusy={props.connectionBusyId === bucket.connectionId}
      onToggle={() => {
        if (offline) return
        props.onToggleEnvironment(bucket.environmentId)
      }}
      onRefresh={() => props.onRefreshEnvironment(bucket.connectionId)}
      onToggleConnection={() => props.onToggleConnection(bucket.connectionId, bucket.connection)}
      onAddProject={() => props.onAddProject(bucket.connectionId)}
      upgradingLabel={props.upgradingLabels?.[bucket.connectionId]}
      folderSessions={props.folderSessions}
      childSessions={props.childSessions}
    />
  )
}
