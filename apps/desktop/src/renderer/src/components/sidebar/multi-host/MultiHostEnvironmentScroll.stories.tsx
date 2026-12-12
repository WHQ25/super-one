import { useEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent } from 'storybook/test'
import { projectRef } from '@superone/shared/environment'
import type { PinnedSessionEntry, SessionHistoryEntry } from '@superone/shared/agent-types'
import type { EnvironmentBucket, HostCheckout, SidebarSort } from '@/lib/multi-host/types'
import { PinnedSessionRow } from '@/components/sidebar/PinnedSessionRow'
import { SidebarCollapse } from '@/components/sidebar/SidebarCollapse'
import { SidebarFocusView } from '@/components/sidebar/SidebarFocusView'
import { SidebarSectionLabel } from '@/components/sidebar/SidebarSectionLabel'
import { applySidebarFocus, useSidebarFocusStore } from '@/stores/sidebar-focus'
import { moveEnvironment } from '@/lib/multi-host/arrange-environments'
import { MultiHostEnvironmentScroll } from './MultiHostEnvironmentScroll'
import { dragBy, environmentOrder, environmentSection } from './environment-drag-story-utils'

function makeCheckout(
  environmentId: string,
  connectionId: string,
  projectId: string,
  name: string,
): HostCheckout {
  const hostPath = connectionId === 'local' ? `/Users/dev/${name}` : `/srv/${name}`
  const pathKey = connectionId === 'local' ? hostPath : `remote:${connectionId}:${hostPath}`
  return {
    ref: projectRef(environmentId, projectId),
    environmentId,
    connectionId,
    projectId,
    name,
    pathKey,
    hostPath,
    repoIdentity: `git:https://github.com/acme/${name}.git`,
    addedAt: 1,
    lastOpened: 2,
  }
}

function makeBucket(
  environmentId: string,
  connectionId: string,
  label: string,
  checkouts: HostCheckout[],
  connection: EnvironmentBucket['connection'] = 'connected',
): EnvironmentBucket {
  return {
    environmentId,
    connectionId,
    label,
    kind: connectionId === 'local' ? 'local' : 'cli-node',
    connection,
    projectsStatus: connection === 'offline' ? 'idle' : 'ready',
    projectsError: null,
    checkouts,
  }
}

function makeSessions(prefix: string, titles: string[], parentIndex?: number): SessionHistoryEntry[] {
  const entries = titles.map((title, index): SessionHistoryEntry => ({
    sessionId: `${prefix}-s-${index}`,
    title,
    lastActiveAt: '2026-11-12T05:40:00.000Z',
    messageCount: index + 2,
    provider: 'claude',
    ...(parentIndex === index ? { childCount: 2 } : {}),
  }))
  if (parentIndex != null && entries[parentIndex]) {
    const parentId = entries[parentIndex]!.sessionId
    entries.push(
      {
        sessionId: `${parentId}-child-1`,
        parentSessionId: parentId,
        title: 'Verify multi-host scroll heights',
        lastActiveAt: '2026-11-12T05:41:00.000Z',
        messageCount: 3,
        provider: 'claude',
      },
      {
        sessionId: `${parentId}-child-2`,
        parentSessionId: parentId,
        title: 'Check transition timing under reduced motion',
        lastActiveAt: '2026-11-12T05:42:00.000Z',
        messageCount: 2,
        provider: 'claude',
      },
    )
  }
  return entries
}

function makeSettled(checkout: HostCheckout, count: number): PinnedSessionEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    sessionId: `${checkout.projectId}-settled-${index}`,
    title: `Archived task #${index + 1} in ${checkout.name}`,
    lastActiveAt: '2026-11-10T00:00:00.000Z',
    messageCount: 4,
    provider: 'claude',
    folderPath: checkout.pathKey,
    folderName: checkout.name,
    isSettled: true,
  }))
}

const macCheckouts = [
  makeCheckout('mac', 'local', 'mac-super-one', 'super-one'),
  makeCheckout('mac', 'local', 'mac-browser-use', 'browser-use'),
  makeCheckout('mac', 'local', 'mac-devspace', 'devspace'),
  makeCheckout('mac', 'local', 'mac-openusage', 'openusage'),
  makeCheckout('mac', 'local', 'mac-rea', 'rea'),
  makeCheckout('mac', 'local', 'mac-openui', 'openui'),
  makeCheckout('mac', 'local', 'mac-test-super-one', 'test-super-one'),
]

const vensenaSuperOne = makeCheckout('vensena', 'cli-vensena', 'ven-super-one', 'super-one')

const studioCheckouts = Array.from({ length: 9 }, (_, index) =>
  makeCheckout('studio', 'cli-studio', `studio-${index}`, `service-${index + 1}`),
)

const macSuperOneSessions = makeSessions(
  'mac-so',
  Array.from({ length: 12 }, (_, index) => `Sidebar layout refinement #${index + 1}`),
  0,
)

const openusageSessions = makeSessions(
  'mac-ou',
  Array.from({ length: 10 }, (_, index) => `Quota meter sync #${index + 1}`),
)

const browserUseSessions = makeSessions('mac-bu', [
  'Stabilize tab snapshot selector',
  'Reuse domain login memory',
  'Close temporary tabs on finish',
])

const devspaceSessions = makeSessions('mac-ds', [
  'Container port forwarding check',
  'Mount ssh agent socket',
])

const vensenaSessions = makeSessions('ven-so', ['调研远程节点 Harness 独立登录方案'])

interface HarnessProps {
  environments: EnvironmentBucket[]
  initialExpandedProjects: string[]
  initialCollapsedEnvironments?: string[]
  folderSessions: Record<string, SessionHistoryEntry[]>
  sessionsHasMore?: Record<string, boolean>
  settledSessions?: PinnedSessionEntry[]
  settledCounts?: Record<string, number>
  sidebarHeight: number
  withPinned?: boolean
  /** Headers drag to rearrange environments. */
  arrangeable?: boolean
}

const samplePin: PinnedSessionEntry = {
  sessionId: 'pin-story-1',
  title: '调研远程节点 Harness 独立登录方案',
  folderPath: vensenaSuperOne.pathKey,
  folderName: 'super-one',
  lastActiveAt: '2026-11-12T05:40:00.000Z',
  messageCount: 4,
}

function InteractiveSpaceHarness({
  environments: seedEnvironments,
  initialExpandedProjects,
  initialCollapsedEnvironments = [],
  folderSessions,
  sessionsHasMore,
  settledSessions,
  settledCounts,
  sidebarHeight,
  withPinned = false,
  arrangeable = false,
}: HarnessProps) {
  const [arranged, setArranged] = useState<EnvironmentBucket[] | null>(null)
  const environments = arranged ?? seedEnvironments
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(initialExpandedProjects))
  const [collapsedEnvs, setCollapsedEnvs] = useState<string[]>(initialCollapsedEnvironments)
  const [pinnedCollapsed, setPinnedCollapsed] = useState(true)
  const sort: SidebarSort = 'recent'
  const [activeSession, setActiveSession] = useState<{ folderPath: string; sessionId: string } | null>(null)
  const focusTarget = useSidebarFocusStore((state) => state.target)

  const initialExpandedKey = initialExpandedProjects.join('|')
  const initialCollapsedKey = initialCollapsedEnvironments.join('|')

  useEffect(() => {
    applySidebarFocus(null)
    return () => applySidebarFocus(null)
  }, [])

  // New initial args (story controls) reset the harness state in the same render.
  const [seededKeys, setSeededKeys] = useState({ expanded: initialExpandedKey, collapsed: initialCollapsedKey })
  if (seededKeys.expanded !== initialExpandedKey || seededKeys.collapsed !== initialCollapsedKey) {
    setSeededKeys({ expanded: initialExpandedKey, collapsed: initialCollapsedKey })
    if (seededKeys.expanded !== initialExpandedKey) setExpanded(new Set(initialExpandedProjects))
    if (seededKeys.collapsed !== initialCollapsedKey) setCollapsedEnvs(initialCollapsedEnvironments)
  }

  const toggleProject = (folderPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(folderPath)) next.delete(folderPath)
      else next.add(folderPath)
      return next
    })
  }

  const toggleEnvironment = (environmentId: string) => {
    setCollapsedEnvs((prev) =>
      prev.includes(environmentId)
        ? prev.filter((id) => id !== environmentId)
        : [...prev, environmentId],
    )
  }

  const sharedProps = {
    environments,
    sort,
    expandedProjectKeys: expanded,
    folderSessions,
    sessionsHasMore,
    settledSessions,
    settledCounts,
    loadingFolders: {},
    openingSession: activeSession,
    onToggleProject: toggleProject,
    onSwitchSession: (folderPath: string, sessionId: string) => setActiveSession({ folderPath, sessionId }),
    onPinSession: () => {},
    onSettleSession: () => {},
    onRenameSession: () => {},
    onDeleteSession: () => {},
    onEditProject: () => {},
    onRemoveProject: () => {},
    onNewSession: () => {},
    onRefreshEnvironment: () => {},
    onToggleConnection: () => {},
    onAddProject: () => {},
    connectionBusyId: null,
    refreshingConnectionId: null,
    ...(arrangeable ? {
      onMoveEnvironment: (activeId: string, overId: string) => setArranged((current) => moveEnvironment(current ?? seedEnvironments, activeId, overId) ?? current),
    } : {}),
  }

  return (
    <div
      data-slot="sidebar-story-frame"
      style={{ height: sidebarHeight }}
      className="flex w-72 resize-y flex-col overflow-hidden rounded-md border border-border bg-sidebar text-sidebar-foreground shadow-sm"
    >
      {focusTarget ? (
        <SidebarFocusView
          {...sharedProps}
          folders={[]}
          localHostLabel={environments.find((bucket) => bucket.kind === 'local')?.label ?? 'This computer'}
          onLoadFolderSessions={() => {}}
        />
      ) : (
        <>
          {withPinned && (
            <div className="flex min-w-0 shrink-0 flex-col px-2 pt-1 pb-1">
              <SidebarSectionLabel
                section="pinned"
                count={1}
                collapsed={pinnedCollapsed}
                onToggle={() => setPinnedCollapsed((value) => !value)}
              >
                Pinned
              </SidebarSectionLabel>
              <SidebarCollapse open={!pinnedCollapsed}>
                <PinnedSessionRow
                  session={samplePin}
                  isActive={false}
                  status=""
                  isUnseen={false}
                  onSwitchSession={() => {}}
                  onPinSession={() => {}}
                  onSettleSession={() => {}}
                  onRenameSession={() => {}}
                  onDeleteSession={() => {}}
                />
              </SidebarCollapse>
            </div>
          )}
          <div className="min-h-0 min-w-0 flex-1">
            <MultiHostEnvironmentScroll
              {...sharedProps}
              groupBy="environment"
              collapsedEnvironmentIds={collapsedEnvs}
              onToggleEnvironment={toggleEnvironment}
            />
          </div>
        </>
      )}
    </div>
  )
}

const meta = {
  title: 'Sidebar/MultiHostEnvironmentScroll',
  component: InteractiveSpaceHarness,
  argTypes: {
    sidebarHeight: {
      control: { type: 'range', min: 320, max: 960, step: 10 },
    },
  },
  args: {
    environments: [
      makeBucket('mac', 'local', '25s-MacBook-Pro.local', macCheckouts),
      makeBucket('vensena', 'cli-vensena', 'VensenA', [vensenaSuperOne]),
    ],
    initialExpandedProjects: [macCheckouts[0]!.pathKey, vensenaSuperOne.pathKey],
    initialCollapsedEnvironments: [],
    folderSessions: {
      [macCheckouts[0]!.pathKey]: macSuperOneSessions,
      [macCheckouts[1]!.pathKey]: browserUseSessions,
      [macCheckouts[2]!.pathKey]: devspaceSessions,
      [macCheckouts[3]!.pathKey]: openusageSessions,
      [vensenaSuperOne.pathKey]: vensenaSessions,
    },
    sessionsHasMore: {
      [macCheckouts[0]!.pathKey]: true,
      [vensenaSuperOne.pathKey]: true,
    },
    settledSessions: [
      ...makeSettled(macCheckouts[0]!, 6),
      ...makeSettled(vensenaSuperOne, 4),
    ],
    settledCounts: {
      [macCheckouts[0]!.pathKey]: 1049,
      [vensenaSuperOne.pathKey]: 69,
    },
    sidebarHeight: 680,
  },
} satisfies Meta<typeof InteractiveSpaceHarness>

export default meta
type Story = StoryObj<typeof meta>

/**
 * The top header is a pinned copy over the real one. Pressing the copy drags
 * its environment; while it moves, the real header shows and travels with it.
 */
export const ArrangeTopEnvironment: Story = {
  args: {
    arrangeable: true,
    initialCollapsedEnvironments: ['mac', 'vensena'],
    sidebarHeight: 420,
  },
  play: async ({ canvasElement }) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await expect(environmentOrder(canvasElement)).toEqual(['mac', 'vensena'])
    const pinned = canvasElement.querySelector<HTMLElement>('[data-slot="pinned-device-name"] button')!
    await expect(pinned).toBeTruthy()
    const mac = environmentSection(canvasElement, 'mac')
    const vensena = environmentSection(canvasElement, 'vensena')
    await dragBy(pinned, vensena.getBoundingClientRect().bottom - mac.getBoundingClientRect().top, async () => {
      await expect(canvasElement.querySelector('[data-slot="pinned-device-name"]')).toBeNull()
      const macHeader = mac.querySelector<HTMLElement>(':scope > [data-slot="environment-section-header"]')!
      await expect(macHeader).not.toHaveClass('invisible')
    })
    await expect(environmentOrder(canvasElement)).toEqual(['vensena', 'mac'])
  },
}

export const ScreenshotScenario: Story = {
  play: async ({ canvasElement }) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const macViewport = canvasElement.querySelector<HTMLElement>(
      '[data-environment-id="mac"] [data-environment-project-list] [data-slot="scroll-area-viewport"]',
    )!
    const vensenaViewport = canvasElement.querySelector<HTMLElement>(
      '[data-environment-id="vensena"] [data-environment-project-list] [data-slot="scroll-area-viewport"]',
    )!
    await expect(vensenaViewport.clientHeight).toBeLessThan(140)
    await expect(macViewport.clientHeight).toBeGreaterThan(400)
  },
}

export const WaterFillingThreeHosts: Story = {
  args: {
    environments: [
      makeBucket('mac', 'local', '25s-MacBook-Pro.local', macCheckouts),
      makeBucket('studio', 'cli-studio', 'Studio-M2-Ultra', studioCheckouts),
      makeBucket('vensena', 'cli-vensena', 'VensenA', [vensenaSuperOne]),
    ],
    sidebarHeight: 960,
  },
  play: async ({ canvasElement }) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const macList = canvasElement.querySelector<HTMLElement>('[data-environment-id="mac"] [data-environment-project-list]')!
    const studioViewport = canvasElement.querySelector<HTMLElement>(
      '[data-environment-id="studio"] [data-environment-project-list] [data-slot="scroll-area-viewport"]',
    )!
    const vensenaViewport = canvasElement.querySelector<HTMLElement>(
      '[data-environment-id="vensena"] [data-environment-project-list] [data-slot="scroll-area-viewport"]',
    )!
    await expect(vensenaViewport.clientHeight).toBeLessThan(140)
    await expect(studioViewport.clientHeight).toBe(studioViewport.scrollHeight)
    await expect(Number.parseFloat(macList.style.maxHeight)).toBeGreaterThan(324)
  },
}

export const SiblingProjectsInOneHost: Story = {
  args: {
    initialExpandedProjects: [
      macCheckouts[0]!.pathKey,
      macCheckouts[1]!.pathKey,
      macCheckouts[3]!.pathKey,
      vensenaSuperOne.pathKey,
    ],
    sidebarHeight: 780,
  },
}

export const TightPaneCapped: Story = {
  args: {
    environments: [
      makeBucket('mac', 'local', '25s-MacBook-Pro.local', macCheckouts),
      makeBucket('studio', 'cli-studio', 'Studio-M2-Ultra', studioCheckouts),
      makeBucket('vensena', 'cli-vensena', 'VensenA', [vensenaSuperOne]),
    ],
    sidebarHeight: 420,
  },
}

export const PinnedToggleKeepsLowerHostStill: Story = {
  args: {
    withPinned: true,
    environments: [
      makeBucket('mac', 'local', '25s-MacBook-Pro.local', [
        ...macCheckouts,
        makeCheckout('mac', 'local', 'mac-opencode', 'opencode'),
        makeCheckout('mac', 'local', 'mac-magpie', 'magpie'),
        makeCheckout('mac', 'local', 'mac-t3code', 't3code'),
        makeCheckout('mac', 'local', 'mac-desktop', 'agent-desktop'),
      ]),
      makeBucket('vensena', 'cli-vensena', 'VensenA', [vensenaSuperOne]),
    ],
    initialExpandedProjects: [vensenaSuperOne.pathKey],
    folderSessions: {
      [vensenaSuperOne.pathKey]: [
        ...vensenaSessions,
        {
          sessionId: 'ven-so-s-1',
          title: '实现跨端只读代码审查小程序',
          lastActiveAt: '2026-11-12T05:35:00.000Z',
          messageCount: 3,
          provider: 'claude',
        },
      ],
    },
    sidebarHeight: 620,
  },
  play: async ({ canvasElement }) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const vensenaHeader = canvasElement.querySelector<HTMLElement>('[data-environment-id="vensena"] > [data-slot="environment-section-header"]')!
    const initialTop = vensenaHeader.getBoundingClientRect().top
    const pinnedToggle = canvasElement.querySelector<HTMLElement>('[data-sidebar-section="pinned"]')!
    await userEvent.click(pinnedToggle)
    const samples: number[] = []
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
      samples.push(vensenaHeader.getBoundingClientRect().top)
    }
    await new Promise((resolve) => setTimeout(resolve, 180))
    const finalTop = vensenaHeader.getBoundingClientRect().top
    await expect(Math.abs(finalTop - initialTop)).toBeLessThanOrEqual(1)
    for (const top of samples) {
      await expect(Math.abs(top - initialTop)).toBeLessThanOrEqual(1)
    }
  },
}

export const DoubleClickFocusKeepsRowStill: Story = {
  args: {
    initialExpandedProjects: [macCheckouts[0]!.pathKey, vensenaSuperOne.pathKey],
    initialCollapsedEnvironments: [],
    sidebarHeight: 680,
  },
  play: async ({ canvasElement }) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const vensenaHeader = canvasElement.querySelector<HTMLElement>(
      '[data-environment-id="vensena"] > [data-slot="environment-section-header"]',
    )!
    const vensenaButton = vensenaHeader.querySelector<HTMLButtonElement>('button')!
    const initialTop = vensenaHeader.getBoundingClientRect().top

    await userEvent.click(vensenaButton)
    await new Promise((resolve) => setTimeout(resolve, 220))
    const midWindowTop = vensenaHeader.getBoundingClientRect().top
    await expect(Math.abs(midWindowTop - initialTop)).toBeLessThanOrEqual(1)

    await new Promise((resolve) => setTimeout(resolve, 350))
    const rebalancedTop = vensenaHeader.getBoundingClientRect().top
    await expect(rebalancedTop).toBeGreaterThan(initialTop + 20)

    await userEvent.dblClick(vensenaButton)
    await expect(canvasElement.querySelector('[data-sidebar-focus-title]')).toHaveTextContent('VensenA')
  },
}

/**
 * Click `toggle` and sample every frame through the double-click window. The
 * clicked row must stay put, and each watched list must ease one way only and
 * settle with the 120ms fold instead of moving again after the window.
 */
async function expectSingleMotion(toggle: HTMLElement, lists: HTMLElement[]) {
  const initialTop = toggle.getBoundingClientRect().top
  const initialHeights = lists.map((list) => list.getBoundingClientRect().height)
  await userEvent.click(toggle)
  const start = performance.now()
  const samples: { at: number; top: number; heights: number[] }[] = []
  while (performance.now() - start < 650) {
    await new Promise((resolve) => requestAnimationFrame(resolve))
    samples.push({
      at: performance.now() - start,
      top: toggle.getBoundingClientRect().top,
      heights: lists.map((list) => list.getBoundingClientRect().height),
    })
  }
  const finalHeights = samples.at(-1)!.heights
  for (const sample of samples) {
    await expect(Math.abs(sample.top - initialTop)).toBeLessThanOrEqual(1)
  }
  for (const [index, finalHeight] of finalHeights.entries()) {
    for (const sample of samples) {
      if (sample.at >= 250) await expect(Math.abs(sample.heights[index]! - finalHeight)).toBeLessThanOrEqual(1)
    }
  }
  for (const [index, finalHeight] of finalHeights.entries()) {
    const direction = Math.sign(finalHeight - initialHeights[index]!)
    let previous = initialHeights[index]!
    for (const sample of samples) {
      const height = sample.heights[index]!
      // Neither overshoots its end nor steps back on the way.
      await expect((height - previous) * direction).toBeGreaterThanOrEqual(-1)
      await expect((height - finalHeight) * direction).toBeLessThanOrEqual(1)
      previous = height
    }
  }
  const eased = lists.map((_, index) => samples.filter(({ heights }) => (
    Math.abs(heights[index]! - initialHeights[index]!) > 1 && Math.abs(heights[index]! - finalHeights[index]!) > 1
  )).length)
  return { initialHeights, finalHeights, eased }
}

const studioAboveMac = [
  makeBucket('studio', 'cli-studio', 'Studio-M2-Ultra', studioCheckouts),
  makeBucket('mac', 'local', '25s-MacBook-Pro.local', macCheckouts),
]

const studioServiceSessions = makeSessions('studio-0', [
  'Roll the ingest workers onto the new queue',
  'Trace slow cold starts in the build cache',
  'Rotate the staging database credentials',
  'Split the metrics exporter per region',
  'Backfill missing audit rows from last week',
  'Pin the base image digest in CI',
  'Shorten health-check intervals for the gateway',
  'Investigate flaky upload retries',
])

const environmentList = (canvasElement: HTMLElement, environmentId: string) => canvasElement.querySelector<HTMLElement>(
  `[data-environment-id="${environmentId}"] [data-environment-project-list]`,
)!

/** Collapsing the upper host grows the lower one in the same 120ms ease, with no second rebalance later. */
export const UpperToggleGrowsLowerHostWithFold: Story = {
  args: { environments: studioAboveMac },
  play: async ({ canvasElement }) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const studioButton = canvasElement.querySelector<HTMLElement>(
      '[data-environment-id="studio"] > [data-slot="environment-section-header"] button',
    )!
    const { initialHeights, finalHeights } = await expectSingleMotion(studioButton, [environmentList(canvasElement, 'mac')])
    await expect(finalHeights[0]!).toBeGreaterThan(initialHeights[0]! + 100)
  },
}

/** Opening a project takes room from the host below it while the session list folds open. */
export const ProjectToggleRebalancesLowerHostWithFold: Story = {
  args: {
    // Three projects fit before the open list makes this host overflow too.
    environments: [
      makeBucket('studio', 'cli-studio', 'Studio-M2-Ultra', studioCheckouts.slice(0, 3)),
      makeBucket('mac', 'local', '25s-MacBook-Pro.local', macCheckouts),
    ],
    initialExpandedProjects: [macCheckouts[0]!.pathKey],
    folderSessions: {
      [macCheckouts[0]!.pathKey]: macSuperOneSessions,
      [studioCheckouts[0]!.pathKey]: studioServiceSessions,
    },
  },
  play: async ({ canvasElement }) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const projectRow = canvasElement.querySelector<HTMLElement>(
      `[data-project-key="${studioCheckouts[0]!.pathKey}"] [class~="h-9"]`,
    )!
    const lists = [environmentList(canvasElement, 'studio'), environmentList(canvasElement, 'mac')]
    const opened = await expectSingleMotion(projectRow, lists)
    await expect(opened.finalHeights[0]!).toBeGreaterThan(opened.initialHeights[0]! + 100)
    await expect(opened.finalHeights[1]!).toBeLessThan(opened.initialHeights[1]! - 100)
    // The lower host eases through frames instead of stepping to its new height.
    await expect(opened.eased[1]!).toBeGreaterThan(1)

    // Wait out the double-click guard so the next click is a fresh toggle.
    await new Promise((resolve) => setTimeout(resolve, 300))
    const closed = await expectSingleMotion(projectRow, lists)
    await expect(closed.finalHeights[0]!).toBeLessThan(closed.initialHeights[0]! - 100)
    await expect(closed.finalHeights[1]!).toBeGreaterThan(closed.initialHeights[1]! + 100)
    await expect(closed.eased[1]!).toBeGreaterThan(1)
  },
}
