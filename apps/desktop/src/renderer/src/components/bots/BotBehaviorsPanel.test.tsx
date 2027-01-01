// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { BotBehaviorsView, BotPipelineStep } from '@superone/shared/bot-program'
import { botApiFixture } from './bot-api-fixture'
import { botFixture } from '../sidebar/bot-fixtures'
import { BotBehaviorsPanel, layoutBehaviorTree } from './BotBehaviorsPanel'

afterEach(() => {
  cleanup()
})

const VIEW: BotBehaviorsView = {
  botId: 'bot-ci',
  homePath: '/bots/bot-ci',
  behaviorsDir: '/bots/bot-ci/behaviors',
  actionsDir: '/bots/bot-ci/actions',
  pipelinePath: '/bots/bot-ci/behaviors/pipeline.json',
  skillCount: 1,
  activeError: 'topic/index.ts: boom',
  pipeline: {
    message_received: ['topic', 'logger'],
    session_settled: ['evolution'],
  },
  repo: {
    mode: 'custom',
    initialized: true,
    upstreamCommit: 'u1',
    mainCommit: 'c2',
    deployedCommit: 'c1',
    dirty: true,
    undeployedChanges: true,
    upstreamBehindCount: 1,
    hasUpstreamUpdate: true,
    revisions: [
      { hash: 'c2', shortHash: 'c2', label: 'v2', message: 'Updated topic check', createdAt: '2026-12-25T12:00:00.000Z', isDeployed: false, isHead: true },
      { hash: 'c1', shortHash: 'c1', label: 'v1', message: 'Initial pipeline', createdAt: '2026-12-24T12:00:00.000Z', isDeployed: true, isHead: false },
    ],
  },
  behaviors: [
    {
      id: 'topic',
      file: 'topic/index.ts',
      handlerFile: 'topic/index.ts',
      handlerAbsPath: '/bots/bot-ci/behaviors/topic/index.ts',
      name: 'Topic check',
      description: 'Start a fresh session on topic shift',
      source: `export async function run(event) {\n  return { state: { topic: event.text } }\n}\n`,
      absPath: '/bots/bot-ci/behaviors/topic/index.ts',
      eventType: 'message_received',
      enabled: true,
      testFile: 'topic/index.test.ts',
      testAbsPath: '/bots/bot-ci/behaviors/topic/index.test.ts',
      testSource: `export async function test(t) {\n  t.ok(true)\n}\n`,
      lastStatus: 'failed',
      lastError: 'boom',
    },
    {
      id: 'logger',
      file: 'logger/index.ts',
      name: 'Event logger',
      description: 'Record inbound events',
      absPath: '/bots/bot-ci/behaviors/logger/index.ts',
      eventType: 'message_received',
      enabled: true,
    },
  ],
  actions: [{ name: 'ping', file: 'ping.ts', absPath: '/bots/bot-ci/actions/ping.ts' }],
  logs: [],
}

describe('BotBehaviorsPanel', () => {
  it('hides edit controls until a flowchart node is selected and keeps actions separate', async () => {
    const user = userEvent.setup()
    const dryRunBehavior = vi.fn(async () => ({
      ok: true,
      scope: 'behaviors' as const,
      file: 'topic/index.ts',
      decision: { action: 'continue' as const },
      trace: [{ kind: 'kv.get' as const, target: 'currentTopic', detail: 'Fix CI' }],
      durationMs: 4,
    }))
    const deployBehaviors = vi.fn(async () => ({
      ...VIEW,
      repo: { ...VIEW.repo!, dirty: false, undeployedChanges: false, deployedCommit: 'c2' },
    }))
    const rebaseBehaviors = vi.fn(async () => ({ started: true, sessionId: 'rebase-1' }))
    const api = { ...botApiFixture([botFixture()]), dryRunBehavior, deployBehaviors, rebaseBehaviors }
    render(
      <BotBehaviorsPanel
        botId="bot-ci"
        api={api}
        initialView={VIEW}
      />,
    )

    expect(screen.queryByTestId('behaviors-error-banner')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Run logs' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Version history' })).toBeNull()
    expect(document.querySelector('[data-behavior-mode-toggle]')).toBeNull()
    const versionTrigger = document.querySelector<HTMLButtonElement>('[data-behavior-version-trigger]')
    expect(versionTrigger).not.toBeNull()
    expect(versionTrigger?.textContent).toBe('Draft')
    expect(versionTrigger?.className).not.toContain('border')
    expect(versionTrigger?.className).not.toContain('bg-background')
    expect(versionTrigger?.querySelector('svg')?.getAttribute('class')).toContain('group-data-[state=open]:rotate-180')
    expect(versionTrigger?.querySelector('[data-behavior-status-dot="draft"]')?.className).toContain('bg-amber-500')
    expect(screen.queryByRole('button', { name: /Rebase/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Commit' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Deploy' })).toBeTruthy()
    expect(screen.getByText('Topic check')).toBeTruthy()
    expect(screen.getByText('Start a fresh session on topic shift')).toBeTruthy()
    expect(screen.getByText('Event logger')).toBeTruthy()
    expect(screen.queryByText('ping.ts')).toBeNull()
    expect(screen.queryByText('Execution mode')).toBeNull()

    const topicButton = screen.getByRole('button', { name: /Topic check/ })
    await user.hover(topicButton)
    await new Promise((r) => setTimeout(r, 320))
    expect(screen.queryByRole('tooltip')).toBeNull()
    await user.unhover(topicButton)

    const descEl = screen.getByText('Start a fresh session on topic shift')
    Object.defineProperty(descEl, 'scrollHeight', { value: 60, configurable: true })
    Object.defineProperty(descEl, 'clientHeight', { value: 30, configurable: true })
    await user.hover(topicButton)
    await waitFor(() => {
      expect(screen.getByRole('tooltip').textContent).toContain('Start a fresh session on topic shift')
    })

    await user.click(topicButton)
    const nodeInspector = document.querySelector('[data-behavior-inspector="topic"]')
    expect(nodeInspector).not.toBeNull()
    expect(nodeInspector?.className).toContain('@4xl:w-[680px]')
    expect(nodeInspector?.className).toContain('inset-0')
    expect(document.querySelector('[data-behavior-inspector-description]')?.textContent).toBe('Start a fresh session on topic shift')
    const codeCards = nodeInspector?.querySelectorAll('[data-behavior-code-card]')
    expect(codeCards?.length).toBe(2)
    expect(codeCards?.[0]?.textContent).toContain('topic/index.ts')
    expect(codeCards?.[0]?.textContent).not.toContain('Read-Only')
    expect(codeCards?.[0]?.querySelector('[data-behavior-code-editor]')?.textContent).toContain('topic: event.text')
    expect(codeCards?.[1]?.textContent).toContain('topic/index.test.ts')
    expect(codeCards?.[1]?.textContent).not.toContain('Read-Only')
    expect(codeCards?.[1]?.querySelector('[data-behavior-code-editor]')?.textContent).toContain('t.ok(true)')
    expect(screen.queryByRole('button', { name: 'Open file' })).toBeNull()
    expect(screen.queryByText('Execution mode')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Earlier' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Dry run' })).toBeNull()
    expect(Array.from(nodeInspector!.querySelectorAll('button')).some((b) => b.textContent?.includes('topic/index.test.ts'))).toBe(false)
    expect(nodeInspector?.querySelector('[role="switch"]')).not.toBeNull()

    const messageEventBtn = document.querySelector<HTMLButtonElement>('[data-event-node="message_received"]')!
    await user.hover(messageEventBtn)
    await waitFor(() => {
      expect(screen.getByRole('tooltip').textContent).toContain('message_received')
    })
    await user.click(messageEventBtn)
    const eventInspector = document.querySelector('[data-event-inspector="message_received"]')
    expect(eventInspector?.className).toContain('@4xl:w-[680px]')
    expect(eventInspector?.className).toContain('inset-0')
    expect(document.querySelector('[data-event-payload-code]')?.className).toContain('[&_code]:!text-xs')
    expect(eventInspector?.textContent).toContain('requestId: string')
    expect(eventInspector?.textContent).toContain('Trigger')
    expect(eventInspector?.textContent).toContain('ctx.sessions.send')
    expect(eventInspector?.textContent).toContain('ctx.sessions.dispatch')
    expect(eventInspector?.textContent).toContain('ctx.home.post')
    expect(eventInspector?.textContent).not.toContain('Context API')
    expect(screen.queryByText('Execution mode')).toBeNull()
    expect(document.querySelector('[data-event-node="task_finished"]')).toBeNull()

    await user.click(document.querySelector<HTMLButtonElement>('[data-behavior-filter-trigger]')!)
    await user.click(await screen.findByRole('option', { name: /^task_finished/ }))
    await user.keyboard('{Escape}')
    await user.click(document.querySelector<HTMLButtonElement>('[data-event-node="task_finished"]')!)
    const finished = document.querySelector('[data-event-inspector="task_finished"]')
    expect(finished?.textContent).toContain('batchId: string')
    expect(finished?.textContent).toContain('ctx.tasks.inspect')
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(document.querySelector('[data-event-node="message_received"]')).not.toBeNull()
    expect(document.querySelector('[data-event-node="session_settled"]')).not.toBeNull()

    const filterBtn = document.querySelector<HTMLButtonElement>('[data-behavior-filter-trigger]')!
    await user.click(filterBtn)
    await user.type(await screen.findByPlaceholderText('Search events…'), 'settled')
    expect(screen.queryByRole('option', { name: /^message_received/ })).toBeNull()
    await user.click(await screen.findByRole('option', { name: /session_settled/ }))
    expect(document.querySelector('[data-event-node="message_received"]')).not.toBeNull()
    expect(document.querySelector('[data-event-node="session_settled"]')).toBeNull()

    await user.click(await screen.findByRole('button', { name: 'All' }))
    await user.clear(await screen.findByPlaceholderText('Search events…'))
    expect(document.querySelector('[data-event-node="session_settled"]')).not.toBeNull()

    await user.click(screen.getByRole('tab', { name: 'Behavior' }))
    await user.type(await screen.findByPlaceholderText('Search behaviors…'), 'topic')
    await user.click(await screen.findByRole('option', { name: /Topic check/ }))
    expect(document.querySelector('[data-behavior-filter-view="topic"]')).not.toBeNull()
    expect(document.querySelector('[data-behavior-event="message_received"] [data-behavior-node="topic"]')?.hasAttribute('data-behavior-dimmed')).toBe(false)
    expect(document.querySelector('[data-behavior-event="message_received"] [data-behavior-node="logger"]')?.hasAttribute('data-behavior-dimmed')).toBe(true)
  })

  it('switches versions as view-only previews, commits draft, and deploys only when requested', async () => {
    const user = userEvent.setup()
    let repoState = { ...VIEW.repo! }
    const makeView = (ref: { kind: 'default' } | { kind: 'draft' } | { kind: 'revision'; hash: string }): BotBehaviorsView => ({
      ...VIEW,
      pipeline: ref.kind === 'default' ? { message_received: ['default-step'], session_settled: [] } : VIEW.pipeline,
      repo: { ...repoState, revisions: repoState.revisions.map((r) => ({ ...r })) },
      selectedRef: ref,
    })
    const behaviors = vi.fn(async (_botId: string, ref?: { kind: 'default' } | { kind: 'draft' } | { kind: 'revision'; hash: string }) =>
      makeView(ref ?? { kind: 'draft' }),
    )
    const commitBehaviors = vi.fn(async () => {
      const nextRev = {
        hash: 'c3',
        shortHash: 'c3',
        label: 'v3',
        message: 'Commit behaviors',
        createdAt: '2026-12-26T12:00:00.000Z',
        isDeployed: false,
        isHead: true,
      }
      repoState = {
        ...repoState,
        dirty: false,
        undeployedChanges: true,
        mainCommit: 'c3',
        revisions: [nextRev, ...repoState.revisions.map((r) => ({ ...r, isHead: false }))],
      }
      return makeView({ kind: 'revision', hash: 'c3' })
    })
    const setBehaviorMode = vi.fn(async (_botId: string, mode: 'default' | 'custom') => {
      repoState = { ...repoState, mode }
      return makeView(mode === 'default' ? { kind: 'default' } : { kind: 'revision', hash: repoState.deployedCommit! })
    })
    const rollbackBehaviors = vi.fn(async (_botId: string, hash: string) => {
      repoState = {
        ...repoState,
        deployedCommit: hash,
        undeployedChanges: repoState.dirty || hash !== repoState.mainCommit,
        revisions: repoState.revisions.map((rev) => ({ ...rev, isDeployed: rev.hash === hash })),
      }
      return makeView({ kind: 'revision', hash })
    })
    const api = { ...botApiFixture([botFixture()]), behaviors, commitBehaviors, setBehaviorMode, rollbackBehaviors }
    render(<BotBehaviorsPanel botId="bot-ci" api={api} initialView={makeView({ kind: 'draft' })} />)

    const getVersionTrigger = () => document.querySelector<HTMLButtonElement>('[data-behavior-version-trigger]')!
    expect(document.querySelector('[data-behavior-mode-toggle]')).toBeNull()
    expect(getVersionTrigger().textContent).toBe('Draft')
    expect(getVersionTrigger().querySelector('[data-behavior-status-dot="draft"]')?.className).toContain('bg-amber-500')

    await user.click(getVersionTrigger())
    expect(await screen.findByText('Versions')).toBeTruthy()
    await user.click(await screen.findByRole('menuitem', { name: 'Default Version' }))
    expect(behaviors).toHaveBeenLastCalledWith('bot-ci', { kind: 'default' })
    expect(setBehaviorMode).not.toHaveBeenCalled()
    expect(rollbackBehaviors).not.toHaveBeenCalled()
    expect(getVersionTrigger().textContent).toBe('Default Version')
    expect(getVersionTrigger().querySelector('[data-behavior-status-dot="undeployed"]')?.className).toContain('bg-destructive')
    expect(screen.getByRole('button', { name: 'Deploy' })).toBeTruthy()

    await user.click(getVersionTrigger())
    await user.click(await screen.findByRole('menuitem', { name: /v1/ }))
    expect(rollbackBehaviors).not.toHaveBeenCalled()
    expect(getVersionTrigger().textContent).toBe('v1')
    expect(getVersionTrigger().querySelector('[data-behavior-status-dot="deployed"]')?.className).toContain('bg-emerald-500')
    expect(screen.queryByRole('button', { name: 'Deploy' })).toBeNull()

    await user.click(getVersionTrigger())
    await user.click(await screen.findByRole('menuitem', { name: /Draft/ }))
    expect(getVersionTrigger().textContent).toBe('Draft')
    await user.click(screen.getByRole('button', { name: 'Commit' }))
    expect(commitBehaviors).toHaveBeenCalledWith('bot-ci')
    expect(getVersionTrigger().textContent).toBe('v3')
    expect(getVersionTrigger().querySelector('[data-behavior-status-dot="undeployed"]')?.className).toContain('bg-destructive')
    expect(screen.getByRole('button', { name: 'Deploy' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Deploy' }))
    expect(rollbackBehaviors).toHaveBeenCalledWith('bot-ci', 'c3')
    expect(getVersionTrigger().querySelector('[data-behavior-status-dot="deployed"]')?.className).toContain('bg-emerald-500')
    expect(screen.queryByRole('button', { name: 'Deploy' })).toBeNull()

    await user.click(getVersionTrigger())
    await user.click(await screen.findByRole('menuitem', { name: 'Default Version' }))
    expect(getVersionTrigger().querySelector('[data-behavior-status-dot="undeployed"]')?.className).toContain('bg-destructive')
    await user.click(screen.getByRole('button', { name: 'Deploy' }))
    expect(setBehaviorMode).toHaveBeenCalledWith('bot-ci', 'default')
    expect(getVersionTrigger().querySelector('[data-behavior-status-dot="deployed"]')?.className).toContain('bg-emerald-500')
    expect(screen.queryByRole('button', { name: 'Deploy' })).toBeNull()
  })

  it('keeps Draft and Default options selectable when revision history is empty', async () => {
    const user = userEvent.setup()
    const behaviors = vi.fn(async (_botId: string, ref?: { kind: 'default' } | { kind: 'draft' } | { kind: 'revision'; hash: string }) => ({
      ...VIEW,
      repo: { ...VIEW.repo!, dirty: false, revisions: [] },
      selectedRef: ref ?? { kind: 'draft' },
    }))
    const api = { ...botApiFixture([botFixture()]), behaviors }
    render(
      <BotBehaviorsPanel
        botId="bot-ci"
        api={api}
        initialView={{ ...VIEW, repo: { ...VIEW.repo!, dirty: false, revisions: [] } }}
      />,
    )

    const getVersionTrigger = () => document.querySelector<HTMLButtonElement>('[data-behavior-version-trigger]')!
    await user.click(getVersionTrigger())
    expect(await screen.findByText('Versions')).toBeTruthy()
    await user.click(await screen.findByRole('menuitem', { name: 'Default Version' }))
    expect(behaviors).toHaveBeenLastCalledWith('bot-ci', { kind: 'default' })
    expect(getVersionTrigger().textContent).toBe('Default Version')

    await user.click(getVersionTrigger())
    await user.click(await screen.findByRole('menuitem', { name: 'Draft' }))
    expect(behaviors).toHaveBeenLastCalledWith('bot-ci', { kind: 'draft' })
    expect(getVersionTrigger().textContent).toBe('Draft')
  })

  it('opens pipeline.json in the inspector side panel showing the selected version content', async () => {
    const user = userEvent.setup()
    const defaultPipeline = { message_received: ['default-step'], session_settled: [] }
    const baseClean: BotBehaviorsView = {
      ...VIEW,
      repo: { ...VIEW.repo!, dirty: false, undeployedChanges: false },
      selectedRef: { kind: 'revision', hash: 'c1' },
    }
    const behaviors = vi.fn(async (_botId: string, ref?: { kind: 'default' } | { kind: 'draft' } | { kind: 'revision'; hash: string }) => ({
      ...baseClean,
      pipeline: ref?.kind === 'default' ? defaultPipeline : VIEW.pipeline,
      selectedRef: ref ?? { kind: 'revision', hash: 'c1' },
    }))
    const api = { ...botApiFixture([botFixture()]), behaviors }
    render(<BotBehaviorsPanel botId="bot-ci" api={api} initialView={baseClean} />)

    expect(document.querySelector('[data-behavior-status-dot="deployed"]')?.className).toContain('bg-emerald-500')
    expect(document.querySelector('[data-pipeline-inspector]')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'pipeline.json' }))
    const inspector = document.querySelector('[data-pipeline-inspector]')
    expect(inspector).not.toBeNull()
    expect(inspector?.className).toContain('@4xl:w-[680px]')
    expect(inspector?.className).toContain('inset-0')
    expect(inspector?.querySelector('[data-behavior-code-card]')).not.toBeNull()
    expect(inspector?.querySelector('[data-behavior-code-card] [role="button"]')?.textContent).toContain('pipeline.json')
    expect(inspector?.querySelector('[data-behavior-code-editor]')?.textContent).toContain('"topic"')
    expect(inspector?.textContent).not.toContain('Open file')

    await user.click(document.querySelector<HTMLButtonElement>('[data-behavior-filter-trigger]')!)
    await user.click(await screen.findByRole('option', { name: /session_settled/ }))
    expect(document.querySelector('[data-pipeline-inspector]')).not.toBeNull()

    await user.click(document.querySelector<HTMLButtonElement>('[data-behavior-version-trigger]')!)
    await user.click(await screen.findByRole('menuitem', { name: 'Draft' }))
    expect(behaviors).toHaveBeenLastCalledWith('bot-ci', { kind: 'draft' })
    expect(document.querySelector<HTMLButtonElement>('[data-behavior-version-trigger]')?.textContent).toBe('Draft')
    expect(screen.queryByRole('button', { name: 'Commit' })).toBeNull()

    await user.click(document.querySelector<HTMLButtonElement>('[data-behavior-version-trigger]')!)
    await user.click(await screen.findByRole('menuitem', { name: 'Default Version' }))
    await waitFor(() => {
      expect(document.querySelector('[data-pipeline-inspector]')?.textContent).toContain('"default-step"')
    })
    expect(document.querySelector('[data-pipeline-inspector]')?.textContent).not.toContain('Open file')

    await user.click(document.querySelector<HTMLButtonElement>('[data-behavior-pipeline-btn]')!)
    expect(document.querySelector('[data-pipeline-inspector]')).toBeNull()
  })

  it('allows deploying directly from Draft without committing first', async () => {
    const user = userEvent.setup()
    const deployedRev = {
      hash: 'c3',
      shortHash: 'c3',
      label: 'v3',
      message: 'Deploy behaviors',
      createdAt: '2026-12-26T12:00:00.000Z',
      isDeployed: true,
      isHead: true,
    }
    const deployBehaviors = vi.fn(async () => ({
      ...VIEW,
      repo: {
        ...VIEW.repo!,
        dirty: false,
        undeployedChanges: false,
        mainCommit: 'c3',
        deployedCommit: 'c3',
        revisions: [deployedRev, ...VIEW.repo!.revisions.map((r) => ({ ...r, isDeployed: false, isHead: false }))],
      },
      selectedRef: { kind: 'revision' as const, hash: 'c3' },
    }))
    const api = { ...botApiFixture([botFixture()]), deployBehaviors }
    render(<BotBehaviorsPanel botId="bot-ci" api={api} initialView={{ ...VIEW, selectedRef: { kind: 'draft' } }} />)

    expect(screen.getByRole('button', { name: 'Commit' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Deploy' }))

    expect(deployBehaviors).toHaveBeenCalledWith('bot-ci')
    expect(document.querySelector('[data-behavior-version-trigger]')?.textContent).toBe('v3')
    expect(document.querySelector('[data-behavior-status-dot="deployed"]')?.className).toContain('bg-emerald-500')
    expect(screen.queryByRole('button', { name: 'Deploy' })).toBeNull()
  })

  it('shows all event handlers for a behavior when filtering by behavior', async () => {
    const user = userEvent.setup()
    const multiView: BotBehaviorsView = {
      ...VIEW,
      pipeline: {
        message_received: ['evolution', 'topic'],
        session_settled: ['evolution'],
      },
      behaviors: [
        ...VIEW.behaviors,
        {
          id: 'evolution',
          file: 'evolution/index.ts',
          handlerFile: 'evolution/message.ts',
          name: 'Evolution',
          description: 'Handle /learn commands',
          absPath: '/bots/bot-ci/behaviors/evolution/index.ts',
          eventType: 'message_received',
          enabled: true,
          source: 'export async function run() {}\n',
        },
        {
          id: 'evolution',
          file: 'evolution/index.ts',
          handlerFile: 'evolution/session_settled.ts',
          name: 'Evolution',
          description: 'Trigger review every 5 sessions',
          absPath: '/bots/bot-ci/behaviors/evolution/index.ts',
          eventType: 'session_settled',
          enabled: true,
          source: 'export async function run() {}\n',
        },
      ],
    }
    render(<BotBehaviorsPanel botId="bot-ci" api={botApiFixture([botFixture()])} initialView={multiView} />)

    await user.click(document.querySelector<HTMLButtonElement>('[data-behavior-filter-trigger]')!)
    await user.click(screen.getByRole('tab', { name: 'Behavior' }))
    await user.click(await screen.findByRole('option', { name: /Evolution/ }))

    expect(document.querySelector('[data-behavior-filter-view="evolution"]')).not.toBeNull()
    expect(document.querySelector('[data-behavior-event="message_received"] [data-behavior-node="evolution"]')?.hasAttribute('data-behavior-dimmed')).toBe(false)
    expect(document.querySelector('[data-behavior-event="message_received"] [data-behavior-node="topic"]')?.hasAttribute('data-behavior-dimmed')).toBe(true)
    expect(document.querySelector('[data-behavior-event="session_settled"] [data-behavior-node="evolution"]')?.hasAttribute('data-behavior-dimmed')).toBe(false)

    await user.click(document.querySelector<HTMLButtonElement>('[data-behavior-event="session_settled"] [data-behavior-node="evolution"]')!)
    expect(document.querySelector('[data-behavior-inspector="evolution"]')?.textContent).toContain('Trigger review every 5 sessions')
  })

  it('packs multi-level branching trees tightly with zero node or trunk overlap', () => {
    const steps: BotPipelineStep[] = [
      'auth-check',
      {
        parallel: [
          [
            'rate-limit',
            {
              parallel: [
                [
                  'spam-filter',
                  {
                    parallel: [
                      [
                        'lang-detect',
                        'topic',
                        'intent-classify',
                        {
                          parallel: [
                            ['model-picker', { parallel: [['budget-guard'], ['context-trim']] }],
                            ['quick-command'],
                          ],
                        },
                      ],
                      ['pii-redact', { parallel: [['notify-mobile'], ['quota-sync']] }],
                    ],
                  },
                ],
                ['sentiment-tag'],
              ],
            },
          ],
          ['audit-log', { parallel: [['metrics-emit'], ['trace-export']] }],
          ['memory-prefetch', 'cache-warm', 'slack-mirror'],
        ],
      },
    ]

    const layout = layoutBehaviorTree('message_received', steps)
    expect(layout.nodes).toHaveLength(20)
    expect(layout.rowCount).toBe(5)
    expect(layout.nodes.find((n) => n.node.id === 'budget-guard')?.row).toBe(0)
    expect(new Set(layout.nodes.map((n) => n.width)).size).toBe(1)
    expect(layout.eventWidth).toBe(layout.nodes[0]!.width)

    const occupied = new Set<string>()
    for (const placed of layout.nodes) {
      const key = `${placed.col}:${placed.row}`
      expect(occupied.has(key)).toBe(false)
      occupied.add(key)
    }

    for (let i = 0; i < layout.edges.length; i += 1) {
      const a = layout.edges[i]!
      const aBottom = a.children[a.children.length - 1]!.centerY
      for (let j = i + 1; j < layout.edges.length; j += 1) {
        const b = layout.edges[j]!
        if (a.trunkX !== b.trunkX) continue
        const bBottom = b.children[b.children.length - 1]!.centerY
        expect(aBottom < b.parentCenterY || bBottom < a.parentCenterY).toBe(true)
      }
    }
  })

  it('shows timeoutMs, actionsRevision, event-scoped logs, and expandable trace entries in the node inspector', async () => {
    const user = userEvent.setup()
    const traceView: BotBehaviorsView = {
      ...VIEW,
      pipeline: {
        message_received: ['evolution'],
        session_settled: ['evolution'],
      },
      behaviors: [
        {
          id: 'evolution',
          file: 'evolution/index.ts',
          handlerFile: 'evolution/message.ts',
          name: 'Evolution',
          description: 'Handle /learn',
          actionsRevision: 'v2',
          timeoutMs: 15000,
          absPath: '/bots/bot-ci/behaviors/evolution/index.ts',
          eventType: 'message_received',
          enabled: true,
          source: 'export async function run() {}\n',
        },
        {
          id: 'evolution',
          file: 'evolution/index.ts',
          handlerFile: 'evolution/session_settled.ts',
          name: 'Evolution',
          description: 'Review settled sessions',
          absPath: '/bots/bot-ci/behaviors/evolution/index.ts',
          eventType: 'session_settled',
          enabled: true,
          source: 'export async function run() {}\n',
        },
      ],
      logs: [
        {
          id: 'log-msg-1',
          revisionId: 'f083bcd9a671c2f0',
          botId: 'bot-ci',
          eventType: 'message_received',
          behaviorId: 'evolution',
          behaviorFile: 'evolution/index.ts',
          status: 'failed',
          durationMs: 15001,
          error: 'Behavior timed out after 15000ms',
          trace: [{ kind: 'home.read', target: 'read', detail: { limit: 12 } }],
          createdAt: '2026-04-01T00:00:00.000Z',
        },
        {
          id: 'log-settled-1',
          botId: 'bot-ci',
          eventType: 'session_settled',
          behaviorId: 'evolution',
          behaviorFile: 'evolution/index.ts',
          status: 'completed',
          action: 'continue',
          durationMs: 12,
          createdAt: '2026-04-01T00:00:01.000Z',
        },
      ],
    }
    render(<BotBehaviorsPanel botId="bot-ci" api={botApiFixture([botFixture()])} initialView={traceView} />)

    await user.click(document.querySelector<HTMLButtonElement>('[data-behavior-event="message_received"] [data-behavior-node="evolution"]')!)
    const inspector = document.querySelector('[data-behavior-inspector="evolution"]')!
    expect(inspector.querySelector('[data-behavior-inspector-timeout]')?.textContent).toBe('15000ms')
    expect(inspector.querySelector('[data-behavior-inspector-actions-rev]')?.textContent).toBe('actions@v2')
    expect(inspector.textContent).toContain('Behavior timed out after 15000ms')
    expect(inspector.textContent).toContain('f083bcd9a671')
    expect(inspector.textContent).not.toContain('12ms')
    expect(inspector.querySelector('[data-behavior-log-trace]')?.textContent).toContain('trace (1)')
    expect(inspector.querySelector('[data-behavior-log-trace]')?.textContent).toContain('home.read')
  })

  it('displays active release vs historical/draft state, source/version/policy/fork provenance, constraints, blocked diagnostics, and calls toggleBehaviorNode without flattening', async () => {
    const user = userEvent.setup()
    const richView: BotBehaviorsView = {
      ...VIEW,
      selectedRef: { kind: 'draft' },
      repo: {
        ...VIEW.repo!,
        baseId: '@superone/default',
        baseVersion: '1.1.0',
        baseSelector: 'latest',
        runningRevision: 'c1',
        revisions: [
          {
            hash: 'c2',
            shortHash: 'c2',
            label: 'v2',
            message: 'Auto-update',
            createdAt: '2026-12-25T12:00:00.000Z',
            isDeployed: false,
            isHead: true,
            origin: 'auto_update',
            changedSummary: 'base 1.0.0->1.1.0',
          },
          {
            hash: 'c1',
            shortHash: 'c1',
            label: 'v1',
            message: 'Initial',
            createdAt: '2026-12-24T12:00:00.000Z',
            isDeployed: true,
            isHead: false,
            origin: 'agent',
            reason: 'Pin dispatch and fork router',
          },
        ],
      },
      declaration: {
        schemaVersion: 2,
        extends: { id: '@superone/default', version: 'latest' },
        dependencies: {
          topic: {
            source: 'local',
            provenance: { upstreamId: 'session-router', upstreamVersion: '1.0.0', upstreamDigest: 'a'.repeat(64), forkedAt: '2026-12-25T12:00:00.000Z' },
          },
          logger: { source: 'builtin', version: '1.0.0' },
        },
      },
      constraints: [
        {
          id: 'uc-1',
          botId: 'bot-ci',
          scope: 'event_node',
          eventType: 'message_received',
          behaviorId: 'topic',
          enabled: false,
          source: 'ui_toggle',
          createdAt: '2026-12-25T12:00:00.000Z',
        },
      ],
      updateDiagnostic: {
        id: 'bdiag-1',
        botId: 'bot-ci',
        deployedRevision: 'c1',
        candidateKey: 'cand-1',
        code: 'missing_anchor',
        message: 'A very long diagnostic explanation '.repeat(8),
        blockedUpgrades: [
          {
            kind: 'base',
            id: '@superone/default',
            selector: 'latest',
            currentVersion: '1.1.0',
            candidateVersion: '2.0.0',
            code: 'missing_anchor',
            reason: 'Anchor removed in 2.0.0',
          },
        ],
        firstSeenAt: '2026-12-25T12:00:00.000Z',
        lastSeenAt: '2026-12-25T12:00:00.000Z',
      },
      behaviors: [
        {
          ...VIEW.behaviors[0]!,
          sourceKind: 'fork',
          provenance: { upstreamId: 'session-router', upstreamVersion: '1.0.0', upstreamDigest: 'a'.repeat(64), forkedAt: '2026-12-25T12:00:00.000Z' },
        },
        {
          ...VIEW.behaviors[1]!,
          sourceKind: 'builtin',
          version: '1.0.0',
          selector: '1.0.0',
        },
      ],
    }

    const toggleBehaviorNode = vi.fn(async () => ({
      ...richView,
      selectedRef: { kind: 'draft' as const },
    }))
    const api = { ...botApiFixture([botFixture()]), toggleBehaviorNode }
    render(<BotBehaviorsPanel botId="bot-ci" api={api} initialView={richView} />)

    expect(document.querySelector('[data-behavior-active-release]')?.textContent).toContain('Active: v1')
    expect(document.querySelector('[data-behavior-update-diagnostic]')).not.toBeNull()
    expect(document.querySelector('[data-behavior-diagnostic-code]')?.textContent).toBe('missing_anchor')
    expect(document.querySelector('[data-behavior-node-constrained]')).not.toBeNull()

    await user.click(document.querySelector<HTMLButtonElement>('[data-behavior-version-trigger]')!)
    expect(document.querySelector('[data-behavior-revision-origin="auto_update"]')?.textContent).toBe('Auto-Update')
    await user.keyboard('{Escape}')

    await user.click(document.querySelector<HTMLButtonElement>('[data-behavior-pipeline-btn]')!)
    expect(document.querySelector('[data-behavior-base-badge]')?.textContent).toContain('@superone/default@1.1.0')
    expect(document.querySelector('[data-pipeline-constraints]')?.textContent).toContain('message_received/topic')

    await user.click(document.querySelector<HTMLButtonElement>('[data-behavior-node="topic"]')!)
    expect(document.querySelector('[data-behavior-source-badge="fork"]')).not.toBeNull()
    expect(document.querySelector('[data-behavior-fork-provenance]')?.textContent).toContain('session-router@1.0.0')
    expect(document.querySelector('[data-behavior-constraints-section]')).not.toBeNull()

    const toggleSwitch = document.querySelector<HTMLButtonElement>('[data-behavior-inspector="topic"] [role="switch"]')!
    await user.click(toggleSwitch)
    expect(toggleBehaviorNode).toHaveBeenCalledWith('bot-ci', 'message_received', 'topic', false)

    await user.click(document.querySelector<HTMLButtonElement>('[data-behavior-node="logger"]')!)
    expect(document.querySelector('[data-behavior-source-badge="builtin"]')).not.toBeNull()
    expect(document.querySelector('[data-behavior-version-badge]')?.textContent).toBe('v1.0.0')
    expect(document.querySelector('[data-behavior-policy-badge]')?.textContent).toContain('Pinned 1.0.0')

    cleanup()
    render(
      <BotBehaviorsPanel
        botId="bot-ci"
        api={api}
        initialView={{ ...richView, selectedRef: { kind: 'revision', hash: 'c1' } }}
        initialSelectedNodeId="logger"
      />,
    )
    expect(document.querySelector('[data-behavior-inspector="logger"]')?.getAttribute('data-behavior-readonly')).toBe('true')
    expect(document.querySelector('[data-behavior-readonly-badge]')).not.toBeNull()
    expect(document.querySelector<HTMLButtonElement>('[data-behavior-inspector="logger"] [role="switch"]')?.disabled).toBe(true)
  })

  it('handles loading, error retry, and empty panel states cleanly', async () => {
    const user = userEvent.setup()
    let failOnce = true
    const behaviors = vi.fn(async () => {
      if (failOnce) {
        failOnce = false
        throw new Error('Failed to load behaviors')
      }
      return {
        ...VIEW,
        pipeline: { message_received: [], session_settled: [] },
        behaviors: [],
        logs: [],
      }
    })
    render(<BotBehaviorsPanel botId="bot-ci" api={{ ...botApiFixture([botFixture()]), behaviors }} />)
    expect(await screen.findByText('Failed to load behaviors')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(screen.getByText('No behaviors configured.')).toBeTruthy()
    })
    expect(document.querySelector('[data-behavior-event]')).toBeNull()

    await user.click(document.querySelector<HTMLButtonElement>('[data-behavior-filter-trigger]')!)
    await user.click(screen.getByRole('button', { name: 'All' }))
    expect(screen.getAllByText('No behaviors subscribed to this event.').length).toBeGreaterThan(0)
  })

  it('shows only events with behaviors until the filter includes the rest', async () => {
    const user = userEvent.setup()
    render(<BotBehaviorsPanel botId="bot-ci" api={botApiFixture([botFixture()])} initialView={VIEW} />)

    expect(document.querySelector('[data-behavior-event="message_received"]')).not.toBeNull()
    expect(document.querySelector('[data-behavior-event="session_settled"]')).not.toBeNull()
    expect(document.querySelector('[data-behavior-event="task_finished"]')).toBeNull()
    expect(document.querySelectorAll('[data-behavior-event]')).toHaveLength(2)

    await user.click(document.querySelector<HTMLButtonElement>('[data-behavior-filter-trigger]')!)
    await user.click(await screen.findByRole('option', { name: /^task_finished/ }))
    expect(document.querySelector('[data-behavior-event="task_finished"]')).not.toBeNull()
    expect(screen.getByText('No behaviors subscribed to this event.')).toBeTruthy()
    expect(document.querySelector('[data-behavior-event="message_received"]')).not.toBeNull()

    await user.click(screen.getByRole('button', { name: 'All' }))
    expect(document.querySelectorAll('[data-behavior-event]').length).toBeGreaterThan(2)
  })
})
