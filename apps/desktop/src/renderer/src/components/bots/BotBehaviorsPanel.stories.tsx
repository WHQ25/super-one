import { useMemo } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import type { BotBehaviorItemView, BotBehaviorMode, BotBehaviorRepoStatus, BotBehaviorViewRef, BotBehaviorsView, BotPipelineManifest, BotPipelineStep } from '@superone/shared/bot-program'
import { BOT_PIPELINE_EVENT_TYPES, flattenPipelineNodes } from '@superone/shared/bot-program'
import { botApiFixture } from './bot-api-fixture'
import { botFixture } from '../sidebar/bot-fixtures'
import { BotBehaviorsPanel } from './BotBehaviorsPanel'

function syncStoryBehaviors(pipeline: BotPipelineManifest, prev: BotBehaviorItemView[]): BotBehaviorItemView[] {
  const prevByKey = new Map(prev.map((item) => [`${item.eventType}:${item.id}`, item]))
  const out: BotBehaviorItemView[] = []
  for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
    for (const node of flattenPipelineNodes(pipeline[eventType] ?? [])) {
      const existing = prevByKey.get(`${eventType}:${node.id}`)
      out.push({
        ...(existing ?? {
          id: node.id,
          file: `${node.id}/index.ts`,
          absPath: `/Users/me/.superone/bots/bot-ci/behaviors/${node.id}/index.ts`,
          eventType,
        }),
        enabled: node.enabled !== false,
      })
    }
  }
  return out
}

const sampleRepo: BotBehaviorRepoStatus = {
  mode: 'custom',
  initialized: true,
  upstreamCommit: 'u2f9c0a1b2c3',
  mainCommit: 'c3d8e7f1a2b3',
  deployedCommit: 'c2b4a5d6e7f8',
  dirty: true,
  undeployedChanges: true,
  upstreamBehindCount: 1,
  hasUpstreamUpdate: true,
  revisions: [
    { hash: 'c3d8e7f1a2b3', shortHash: 'c3d8e7f', label: 'v3', message: 'Tighten PII regex timeout', createdAt: '2026-12-25T12:00:00.000Z', isDeployed: false, isHead: true },
    { hash: 'c2b4a5d6e7f8', shortHash: 'c2b4a5d', label: 'v2', message: 'Add mobile alert branch', createdAt: '2026-12-24T12:00:00.000Z', isDeployed: true, isHead: false },
    { hash: 'c1a0b9c8d7e6', shortHash: 'c1a0b9c', label: 'v1', message: 'Initial pipeline', createdAt: '2026-12-23T12:00:00.000Z', isDeployed: false, isHead: false },
  ],
}

function makeBehaviorsStoryApi(initialView?: BotBehaviorsView) {
  let current = initialView
  return {
    ...botApiFixture([botFixture()]),
    behaviors: async (_botId: string, ref?: BotBehaviorViewRef) => ({
      ...current!,
      selectedRef: ref ?? current!.selectedRef,
    }),
    setBehaviorMode: async (_botId: string, mode: BotBehaviorMode) => {
      current = {
        ...current!,
        repo: { ...(current!.repo ?? sampleRepo), mode },
      }
      return current
    },
    commitBehaviors: async () => {
      const repo = current!.repo ?? sampleRepo
      const nextHash = `c${repo.revisions.length + 1}a0b9c8d7e6`
      const nextRev = {
        hash: nextHash,
        shortHash: nextHash.slice(0, 7),
        label: `v${repo.revisions.length + 1}`,
        message: 'Commit behaviors',
        createdAt: '2026-12-26T12:00:00.000Z',
        isDeployed: false,
        isHead: true,
      }
      current = {
        ...current!,
        repo: {
          ...repo,
          dirty: false,
          undeployedChanges: true,
          mainCommit: nextHash,
          revisions: [nextRev, ...repo.revisions.map((r) => ({ ...r, isHead: false }))],
        },
        selectedRef: { kind: 'revision', hash: nextHash },
      }
      return current
    },
    deployBehaviors: async () => {
      const repo = current!.repo ?? sampleRepo
      const head = repo.revisions[0]
      current = {
        ...current!,
        repo: {
          ...repo,
          dirty: false,
          undeployedChanges: false,
          deployedCommit: head?.hash ?? repo.mainCommit,
          revisions: repo.revisions.map((rev, idx) => ({ ...rev, isDeployed: idx === 0 })),
        },
      }
      return current
    },
    rollbackBehaviors: async (_botId: string, commitHash: string) => {
      const repo = current!.repo ?? sampleRepo
      current = {
        ...current!,
        repo: {
          ...repo,
          deployedCommit: commitHash,
          undeployedChanges: repo.dirty || commitHash !== repo.mainCommit,
          revisions: repo.revisions.map((rev) => ({ ...rev, isDeployed: rev.hash === commitHash })),
        },
      }
      return current
    },
    rebaseBehaviors: async () => ({ started: true, sessionId: 'story-rebase-1' }),
    savePipeline: async (_botId: string, pipeline: BotPipelineManifest) => {
      current = {
        ...current!,
        pipeline,
        repo: current!.repo ? { ...current!.repo, dirty: true, undeployedChanges: true } : sampleRepo,
        behaviors: syncStoryBehaviors(pipeline, current!.behaviors),
      }
      return current
    },
    clearBehaviorLogs: async (_botId: string, behaviorFile?: string) => {
      current = {
        ...current!,
        logs: behaviorFile ? current!.logs.filter((log) => log.behaviorFile !== behaviorFile) : [],
      }
    },
  }
}

const baseView: BotBehaviorsView = {
  botId: 'bot-ci',
  homePath: '/Users/me/.superone/bots/bot-ci',
  behaviorsDir: '/Users/me/.superone/bots/bot-ci/behaviors',
  actionsDir: '/Users/me/.superone/bots/bot-ci/actions',
  pipelinePath: '/Users/me/.superone/bots/bot-ci/behaviors/pipeline.json',
  skillCount: 2,
  repo: sampleRepo,
  pipeline: {
    message_received: [
      {
        parallel: [
          ['topic', 'dispatch'],
          ['logger'],
        ],
      },
    ],
    session_settled: ['evolution'],
  },
  behaviors: [
    {
      id: 'topic',
      file: 'topic/index.ts',
      handlerFile: 'topic/index.ts',
      handlerAbsPath: '/Users/me/.superone/bots/bot-ci/behaviors/topic/index.ts',
      name: 'Topic check',
      description: 'Start a fresh session on topic shift',
      source: `export const meta = {\n  name: 'Topic check',\n  description: 'Start a fresh session on topic shift',\n}\n\nexport async function run(event, ctx) {\n  if (event?.newContext) return { state: { newSession: true } }\n  return {}\n}\n`,
      absPath: '/Users/me/.superone/bots/bot-ci/behaviors/topic/index.ts',
      eventType: 'message_received',
      enabled: true,
      testFile: 'topic/index.test.ts',
      testAbsPath: '/Users/me/.superone/bots/bot-ci/behaviors/topic/index.test.ts',
      testSource: `export async function test(t) {\n  const res = await t.runBehavior('./index.ts', { newContext: true })\n  t.equal(res?.state?.newSession, true)\n}\n`,
      lastStatus: 'completed',
      lastAction: 'continue',
      lastDurationMs: 18,
      lastTestOk: true,
    },
    {
      id: 'dispatch',
      file: 'dispatch/index.ts',
      name: 'Dispatch',
      description: 'Dispatch the message to the selected Home session using upstream branch state',
      absPath: '/Users/me/.superone/bots/bot-ci/behaviors/dispatch/index.ts',
      eventType: 'message_received',
      enabled: true,
      testFile: 'dispatch/index.test.ts',
      testAbsPath: '/Users/me/.superone/bots/bot-ci/behaviors/dispatch/index.test.ts',
      lastStatus: 'completed',
      lastAction: 'continue',
      lastDurationMs: 6,
      lastTestOk: true,
    },
    {
      id: 'logger',
      file: 'logger/index.ts',
      name: 'Event logger',
      description: 'Record inbound messages to audit trail',
      absPath: '/Users/me/.superone/bots/bot-ci/behaviors/logger/index.ts',
      eventType: 'message_received',
      enabled: true,
      lastStatus: 'completed',
      lastAction: 'continue',
      lastDurationMs: 4,
    },
    {
      id: 'evolution',
      file: 'evolution/index.ts',
      handlerFile: 'evolution/session_settled.ts',
      handlerAbsPath: '/Users/me/.superone/bots/bot-ci/behaviors/evolution/session_settled.ts',
      name: 'Evolution',
      description: 'Queue settled sessions and trigger self-evolution every 5 sessions',
      source: `export const meta = {\n  description: 'Queue settled sessions and trigger self-evolution every 5 sessions',\n}\n\nexport async function run(event, ctx) {\n  if (!event || event.type !== 'session_settled') return {}\n  return { queued: 1 }\n}\n`,
      absPath: '/Users/me/.superone/bots/bot-ci/behaviors/evolution/index.ts',
      eventType: 'session_settled',
      enabled: true,
      testFile: 'evolution/index.test.ts',
      testAbsPath: '/Users/me/.superone/bots/bot-ci/behaviors/evolution/index.test.ts',
      lastStatus: 'completed',
      lastAction: 'continue',
      lastDurationMs: 9,
      lastTestOk: true,
    },
  ],
  actions: [],
  logs: [
    {
      id: 'log-1',
      botId: 'bot-ci',
      eventType: 'message_received',
      behaviorId: 'topic',
      revisionId: 'f083bcd9a671c2f0',
      behaviorFile: 'topic/index.ts',
      status: 'completed',
      action: 'continue',
      durationMs: 18,
      createdAt: '2026-12-25T12:00:00.000Z',
    },
  ],
}

const meta = {
  title: 'Bots/BotBehaviorsPanel',
  component: BotBehaviorsPanel,
  args: {
    botId: 'bot-ci',
    api: botApiFixture([botFixture()]),
    onTitleChange: fn(),
  },
  render: function Render(args) {
    const api = useMemo(() => makeBehaviorsStoryApi(args.initialView), [args.initialView])
    return (
      <div className="h-[720px] w-[1040px] border border-border bg-card">
        <BotBehaviorsPanel {...args} api={api} />
      </div>
    )
  },
} satisfies Meta<typeof BotBehaviorsPanel>

export default meta
type Story = StoryObj<typeof meta>

export const Flowchart: Story = {
  args: { initialView: baseView },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByText('Topic check')).toBeVisible()
    await expect(canvas.getByText('Dispatch')).toBeVisible()
    await expect(canvas.getByText('Event logger')).toBeVisible()
    await expect(canvas.getByText('Evolution')).toBeVisible()
    await expect(canvasElement.querySelector('[data-event-node="message_received"]')).not.toBeNull()
    await expect(canvasElement.querySelector('[data-event-node="session_settled"]')).not.toBeNull()
    await expect(canvasElement.querySelector('[data-event-node="task_finished"]')).toBeNull()
    await expect(canvas.queryByTestId('behavior-inspector')).toBeNull()
    await expect(canvasElement.querySelector('[data-behavior-mode-toggle]')).toBeNull()
    await expect(canvasElement.querySelector('[data-behavior-rebase-btn]')).toBeNull()
    await expect(canvasElement.querySelector('[data-behavior-status-dot="draft"]')).not.toBeNull()
    await expect(canvas.getByRole('button', { name: 'Commit' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'pipeline.json' }))
    await expect(canvasElement.querySelector('[data-pipeline-inspector]')).not.toBeNull()
    await expect(canvasElement.querySelector('[data-pipeline-inspector]')).toHaveTextContent('"dispatch"')
    await userEvent.click(canvasElement.querySelector('[data-behavior-filter-trigger]')!)
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.click(await body.findByRole('option', { name: /^message_received/ }))
    await expect(canvas.getByText('Evolution')).toBeVisible()
    await expect(canvas.queryByText('Topic check')).toBeNull()
  },
}

export const CommittedNotDeployed: Story = {
  args: {
    initialView: {
      ...baseView,
      repo: { ...sampleRepo, dirty: false },
      selectedRef: { kind: 'revision', hash: sampleRepo.revisions[0]!.hash },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvasElement.querySelector('[data-behavior-version-trigger]')).toHaveTextContent('v3')
    await expect(canvasElement.querySelector('[data-behavior-status-dot="undeployed"]')).not.toBeNull()
    await expect(canvas.getByRole('button', { name: 'Deploy' })).toBeVisible()
  },
}

export const DefaultMode: Story = {
  args: {
    initialView: {
      ...baseView,
      repo: { ...sampleRepo, mode: 'default' },
    },
  },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-behavior-version-trigger]')).toHaveTextContent('Default Version')
    await expect(canvasElement.querySelector('[data-behavior-status-dot="deployed"]')).not.toBeNull()
    await expect(canvasElement.querySelector('[data-behavior-mode-toggle]')).toBeNull()
    await expect(canvasElement.querySelector('[data-behavior-default-notice]')).toBeNull()
    await userEvent.click(canvasElement.querySelector('[data-behavior-version-trigger]')!)
    const body = within(canvasElement.ownerDocument.body)
    const deployedMenuItem = await body.findByRole('menuitem', { name: /v2/ })
    await expect(deployedMenuItem.querySelector('[data-behavior-deployed-indicator]')).not.toBeNull()
  },
}

export const TaskFinished: Story = {
  args: { initialView: baseView },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-event-node="task_finished"]')).toBeNull()
    await userEvent.click(canvasElement.querySelector('[data-behavior-filter-trigger]')!)
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.click(await body.findByRole('option', { name: /^task_finished/ }))
    await userEvent.click(canvasElement.querySelector('[data-event-node="task_finished"]')!)
    const inspector = canvasElement.querySelector('[data-event-inspector="task_finished"]')
    await expect(inspector).toHaveTextContent('batchId: string')
    await expect(inspector).toHaveTextContent('ctx.tasks.inspect')
  },
}

export const NodeSelected: Story = {
  args: { initialView: baseView },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByText('Topic check'))
    await expect(canvasElement.querySelector('[data-behavior-inspector="topic"]')).not.toBeNull()
    await expect(canvasElement.querySelector('[data-behavior-inspector-description]')).toHaveTextContent('Start a fresh session on topic shift')
    await expect(canvasElement.querySelectorAll('[data-behavior-code-card]').length).toBe(2)
    await expect(canvasElement.querySelector('[data-behavior-code-editor]')).toHaveTextContent('newSession: true')
    await expect(canvasElement.querySelector('[data-behavior-code-card]')).not.toHaveTextContent('Read-Only')
    await expect(canvas.queryByRole('button', { name: 'Open file' })).toBeNull()
    await expect(canvas.queryByText('Execution mode')).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Earlier' })).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Later' })).toBeNull()
  },
}

export const NarrowLayout: Story = {
  args: {
    initialSelectedNodeId: 'topic',
    initialView: baseView,
  },
  render: function Render(args) {
    const api = useMemo(() => makeBehaviorsStoryApi(args.initialView), [args.initialView])
    return (
      <div className="h-[680px] w-[520px] border border-border bg-card">
        <BotBehaviorsPanel {...args} api={api} />
      </div>
    )
  },
}

export const RuntimeError: Story = {
  args: {
    initialSelectedNodeId: 'topic',
    initialView: {
      ...baseView,
      repo: sampleRepo,
      activeError: 'topic/index.ts: ReferenceError: currentTopic is not defined',
      behaviors: baseView.behaviors.map((b) =>
        b.id === 'topic' ? { ...b, lastStatus: 'failed', lastError: 'ReferenceError: currentTopic is not defined', lastTestOk: false } : b,
      ),
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.queryByTestId('behaviors-error-banner')).toBeNull()
    await expect(canvas.getByText('ReferenceError: currentTopic is not defined')).toBeVisible()
    await expect(canvasElement.querySelector('[data-behavior-version-trigger]')).toBeVisible()
  },
}

export const Empty: Story = {
  args: {
    initialView: {
      ...baseView,
      pipeline: { message_received: [], session_settled: [] },
      behaviors: [],
      logs: [],
      skillCount: 0,
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByText('No behaviors configured.')).toBeVisible()
    await expect(canvasElement.querySelector('[data-behavior-event]')).toBeNull()
  },
}

interface ComplexSpec {
  id: string
  name: string
  description: string
  enabled: boolean
  status: 'completed' | 'failed' | 'stopped'
  durationMs: number
  testOk?: boolean
  error?: string
  next?: string[]
}

const complexMessageSpecs: ComplexSpec[] = [
  { id: 'auth-check', name: 'Auth check', description: 'Verify sender identity and permissions', enabled: true, status: 'completed', durationMs: 6, testOk: true, next: ['rate-limit', 'audit-log', 'memory-prefetch'] },
  { id: 'rate-limit', name: 'Rate limit', description: 'Throttle bursty inbound requests', enabled: true, status: 'completed', durationMs: 4, testOk: true, next: ['spam-filter', 'sentiment-tag'] },
  { id: 'spam-filter', name: 'Spam filter', description: 'Drop duplicate or automated noise', enabled: true, status: 'completed', durationMs: 12, testOk: true, next: ['lang-detect', 'pii-redact'] },
  { id: 'lang-detect', name: 'Language detect', description: 'Identify primary user language', enabled: true, status: 'completed', durationMs: 9, testOk: true, next: ['topic'] },
  { id: 'topic', name: 'Topic check', description: 'Open a new session on topic shift', enabled: true, status: 'completed', durationMs: 18, testOk: true, next: ['intent-classify'] },
  { id: 'intent-classify', name: 'Intent classify', description: 'Detect coding, ops, or chat intent', enabled: true, status: 'completed', durationMs: 24, testOk: true, next: ['model-picker', 'quick-command'] },
  { id: 'model-picker', name: 'Model picker', description: 'Select runtime tier by complexity', enabled: true, status: 'completed', durationMs: 8, testOk: true, next: ['budget-guard', 'context-trim'] },
  { id: 'budget-guard', name: 'Budget guard', description: 'Stop dispatch when quota is spent', enabled: true, status: 'stopped', durationMs: 2, testOk: true, next: ['dispatch'] },
  { id: 'dispatch', name: 'Dispatch', description: 'Dispatch the message to the selected Home session using upstream branch state', enabled: true, status: 'completed', durationMs: 15, testOk: true },
  { id: 'context-trim', name: 'Context trim', description: 'Prune stale entries before handoff', enabled: false, status: 'completed', durationMs: 0, testOk: true },
  { id: 'quick-command', name: 'Quick command', description: 'Handle slash shortcuts directly', enabled: true, status: 'stopped', durationMs: 7, testOk: true },
  { id: 'pii-redact', name: 'PII redaction', description: 'Mask emails, phone numbers, API keys, and sensitive tokens across message text and parsed attachments before downstream handoff', enabled: true, status: 'failed', durationMs: 31, testOk: false, error: 'Regex timeout while scanning attachment text', next: ['notify-mobile', 'quota-sync'] },
  { id: 'notify-mobile', name: 'Notify mobile', description: 'Push urgent alerts to phone', enabled: true, status: 'completed', durationMs: 27, testOk: true },
  { id: 'quota-sync', name: 'Quota sync', description: 'Refresh remaining usage balance', enabled: true, status: 'completed', durationMs: 14 },
  { id: 'sentiment-tag', name: 'Sentiment tag', description: 'Classify message tone for analytics', enabled: true, status: 'completed', durationMs: 11, testOk: true },
  { id: 'audit-log', name: 'Audit log', description: 'Append incoming message metadata', enabled: true, status: 'completed', durationMs: 5, testOk: true, next: ['metrics-emit', 'trace-export'] },
  { id: 'metrics-emit', name: 'Emit metrics', description: 'Track latency and event counters', enabled: true, status: 'completed', durationMs: 3 },
  { id: 'trace-export', name: 'Trace export', description: 'Send spans to OTel collector', enabled: true, status: 'failed', durationMs: 120, testOk: false, error: 'ECONNREFUSED 127.0.0.1:4318' },
  { id: 'memory-prefetch', name: 'Memory prefetch', description: 'Warm relevant bot memory snippets', enabled: true, status: 'completed', durationMs: 42, testOk: true, next: ['cache-warm'] },
  { id: 'cache-warm', name: 'Cache warm', description: 'Preload prompt context into cache', enabled: true, status: 'completed', durationMs: 19, next: ['slack-mirror'] },
  { id: 'slack-mirror', name: 'Slack mirror', description: 'Forward transcripts to team channel', enabled: false, status: 'completed', durationMs: 0 },
]

const complexSettledSpecs: ComplexSpec[] = [
  { id: 'session-archive', name: 'Archive session', description: 'Save final transcript snapshot', enabled: true, status: 'completed', durationMs: 16, testOk: true, next: ['cost-tally', 'evolution'] },
  { id: 'cost-tally', name: 'Cost tally', description: 'Compute token usage and cost', enabled: true, status: 'completed', durationMs: 7, testOk: true, next: ['summary-digest', 'cleanup-tmp'] },
  { id: 'summary-digest', name: 'Summary digest', description: 'Generate concise session recap', enabled: true, status: 'completed', durationMs: 65, testOk: true },
  { id: 'cleanup-tmp', name: 'Cleanup temp', description: 'Remove scratch workspace files', enabled: true, status: 'completed', durationMs: 8 },
  { id: 'evolution', name: 'Evolution', description: 'Queue settled sessions for self-evolution', enabled: true, status: 'completed', durationMs: 9, testOk: true, next: ['artifact-index'] },
  { id: 'artifact-index', name: 'Index artifacts', description: 'Register created files for search', enabled: true, status: 'failed', durationMs: 44, testOk: false },
]

const complexMessagePipeline: BotPipelineStep[] = [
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
                        [
                          'model-picker',
                          {
                            parallel: [
                              ['budget-guard', 'dispatch'],
                              [{ id: 'context-trim', enabled: false }],
                            ],
                          },
                        ],
                        ['quick-command'],
                      ],
                    },
                  ],
                  [
                    'pii-redact',
                    {
                      parallel: [
                        ['notify-mobile'],
                        ['quota-sync'],
                      ],
                    },
                  ],
                ],
              },
            ],
            ['sentiment-tag'],
          ],
        },
      ],
      [
        'audit-log',
        {
          parallel: [
            ['metrics-emit'],
            ['trace-export'],
          ],
        },
      ],
      [
        'memory-prefetch',
        'cache-warm',
        { id: 'slack-mirror', enabled: false },
      ],
    ],
  },
]

const complexSettledPipeline: BotPipelineStep[] = [
  'session-archive',
  {
    parallel: [
      [
        'cost-tally',
        {
          parallel: [
            ['summary-digest'],
            ['cleanup-tmp'],
          ],
        },
      ],
      ['evolution', 'artifact-index'],
    ],
  },
]

export const LargePipeline20Behaviors: Story = {
  args: {
    initialView: {
      ...baseView,
      repo: sampleRepo,
      activeError: 'pii-redact/index.ts: Regex timeout while scanning attachment text',
      pipeline: {
        message_received: complexMessagePipeline,
        session_settled: complexSettledPipeline,
      },
      behaviors: [
        ...complexMessageSpecs.map((item) => ({
          id: item.id,
          file: `${item.id}/index.ts`,
          name: item.name,
          description: item.description,
          absPath: `/Users/me/.superone/bots/bot-ci/behaviors/${item.id}/index.ts`,
          eventType: 'message_received' as const,
          enabled: item.enabled,
          ...(item.testOk !== undefined ? {
            testFile: `${item.id}/index.test.ts`,
            testAbsPath: `/Users/me/.superone/bots/bot-ci/behaviors/${item.id}/index.test.ts`,
            lastTestOk: item.testOk,
            ...(item.testOk === false ? { lastTestError: item.error ?? 'Assertion failed' } : {}),
          } : {}),
          lastStatus: item.status,
          lastDurationMs: item.durationMs,
          ...(item.error ? { lastError: item.error } : {}),
        })),
        ...complexSettledSpecs.map((item) => ({
          id: item.id,
          file: `${item.id}/index.ts`,
          name: item.name,
          description: item.description,
          absPath: `/Users/me/.superone/bots/bot-ci/behaviors/${item.id}/index.ts`,
          eventType: 'session_settled' as const,
          enabled: item.enabled,
          ...(item.testOk !== undefined ? {
            testFile: `${item.id}/index.test.ts`,
            testAbsPath: `/Users/me/.superone/bots/bot-ci/behaviors/${item.id}/index.test.ts`,
            lastTestOk: item.testOk,
          } : {}),
          lastStatus: item.status,
          lastDurationMs: item.durationMs,
        })),
      ],
      logs: complexMessageSpecs.map((item, idx) => ({
        id: `log-complex-${idx}`,
        botId: 'bot-ci',
        eventType: 'message_received' as const,
        behaviorId: item.id,
        behaviorFile: `${item.id}/index.ts`,
        status: item.status,
        durationMs: item.durationMs,
        ...(item.error ? { error: item.error } : {}),
        createdAt: `2026-12-25T12:${String(idx).padStart(2, '0')}:00.000Z`,
      })),
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByText('Auth check')).toBeVisible()
    await expect(canvas.getByText('Dispatch')).toBeVisible()
    await expect(canvas.getByText('PII redaction')).toBeVisible()
    await expect(canvas.getByText('Notify mobile')).toBeVisible()
    await expect(canvas.getByText('Evolution')).toBeVisible()
  },
}

const inheritedView: BotBehaviorsView = {
  ...baseView,
  repo: {
    ...sampleRepo,
    dirty: false,
    undeployedChanges: false,
    baseId: '@superone/default',
    baseVersion: '1.1.0',
    baseSelector: 'latest',
    runningRevision: 'c2b4a5d6e7f8',
    revisions: [
      {
        hash: 'c2b4a5d6e7f8',
        shortHash: 'c2b4a5d',
        label: 'v2',
        message: 'Auto-update behaviors',
        createdAt: '2026-12-26T12:00:00.000Z',
        isDeployed: true,
        isHead: true,
        origin: 'auto_update',
        changedSummary: 'base 1.0.0->1.1.0, session-router 1.0.0->1.1.0',
      },
      {
        hash: 'c1a0b9c8d7e6',
        shortHash: 'c1a0b9c',
        label: 'v1',
        message: 'Add local message filter',
        createdAt: '2026-12-24T12:00:00.000Z',
        isDeployed: false,
        isHead: false,
        origin: 'agent',
        reason: 'Insert local message-filter before session-router and pin dispatch',
      },
    ],
  },
  selectedRef: { kind: 'revision', hash: 'c2b4a5d6e7f8' },
  declaration: {
    schemaVersion: 2,
    extends: { id: '@superone/default', version: 'latest' },
    dependencies: {
      dispatch: { source: 'builtin', version: '1.0.0' },
      'message-filter': { source: 'local' },
    },
    events: {
      message_received: { edits: [{ before: 'session-router', insert: 'message-filter' }] },
    },
  },
  pipeline: {
    message_received: ['evolution', 'message-filter', 'session-router', 'dispatch'],
    session_created: ['session-router'],
    session_settled: ['evolution'],
  },
  behaviors: [
    {
      id: 'message-filter',
      file: 'message-filter/index.ts',
      name: 'Message filter',
      description: 'Screen noisy notifications before routing',
      absPath: '/Users/me/.superone/bots/bot-ci/behaviors/message-filter/index.ts',
      eventType: 'message_received',
      enabled: true,
      sourceKind: 'local',
    },
    {
      id: 'session-router',
      file: 'session-router/index.ts',
      name: 'Session router',
      description: 'Route incoming messages and settle new sessions',
      absPath: '/Users/me/.superone/bots/bot-ci/behaviors/session-router/index.ts',
      eventType: 'message_received',
      enabled: true,
      sourceKind: 'builtin',
      version: '1.1.0',
      selector: 'latest',
    },
    {
      id: 'dispatch',
      file: 'dispatch/index.ts',
      name: 'Dispatch',
      description: 'Dispatch routed messages to sessions',
      absPath: '/Users/me/.superone/bots/bot-ci/behaviors/dispatch/index.ts',
      eventType: 'message_received',
      enabled: true,
      sourceKind: 'builtin',
      version: '1.0.0',
      selector: '1.0.0',
    },
    {
      id: 'session-router',
      file: 'session-router/index.ts',
      name: 'Session router',
      description: 'Handle session creation',
      absPath: '/Users/me/.superone/bots/bot-ci/behaviors/session-router/index.ts',
      eventType: 'session_created',
      enabled: true,
      sourceKind: 'builtin',
      version: '1.1.0',
      selector: 'latest',
    },
    {
      id: 'evolution',
      file: 'evolution/index.ts',
      name: 'Evolution',
      description: 'Self-evolution review trigger',
      absPath: '/Users/me/.superone/bots/bot-ci/behaviors/evolution/index.ts',
      eventType: 'session_settled',
      enabled: true,
      sourceKind: 'builtin',
      version: '1.0.0',
      selector: 'latest',
    },
  ],
}

export const InheritedAndPinned: Story = {
  args: {
    initialView: inheritedView,
    initialSelectedNodeId: 'dispatch',
  },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-behavior-inspector="dispatch"]')).not.toBeNull()
    await expect(canvasElement.querySelector('[data-behavior-source-badge="builtin"]')).toBeVisible()
    await expect(canvasElement.querySelector('[data-behavior-version-badge]')).toHaveTextContent('v1.0.0')
    await expect(canvasElement.querySelector('[data-behavior-policy-badge]')).toHaveTextContent('Pinned 1.0.0')
    await expect(canvasElement.querySelector('[data-behavior-readonly-badge]')).toBeVisible()
  },
}

export const ForkedAndConstrained: Story = {
  args: {
    initialSelectedNodeId: 'session-router',
    initialView: {
      ...inheritedView,
      selectedRef: { kind: 'draft' },
      repo: { ...inheritedView.repo!, dirty: true, undeployedChanges: true },
      constraints: [
        {
          id: 'uc-1',
          botId: 'bot-ci',
          scope: 'event_node',
          eventType: 'message_received',
          behaviorId: 'session-router',
          enabled: false,
          source: 'ui_toggle',
          createdAt: '2026-12-26T12:00:00.000Z',
        },
      ],
      behaviors: inheritedView.behaviors.map((item) =>
        item.id === 'session-router' && item.eventType === 'message_received'
          ? {
              ...item,
              enabled: false,
              sourceKind: 'fork' as const,
              provenance: { upstreamId: 'session-router', upstreamVersion: '1.0.0', upstreamDigest: 'a'.repeat(64), forkedAt: '2026-12-26T12:00:00.000Z' },
            }
          : item,
      ),
    },
  },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-behavior-active-release]')).toHaveTextContent('Active: v2')
    await expect(canvasElement.querySelector('[data-behavior-source-badge="fork"]')).toBeVisible()
    await expect(canvasElement.querySelector('[data-behavior-fork-provenance]')).toHaveTextContent('session-router@1.0.0')
    await expect(canvasElement.querySelector('[data-behavior-constraints-section]')).toBeVisible()
  },
}

export const BlockedUpdateDiagnostic: Story = {
  args: {
    initialView: {
      ...inheritedView,
      updateDiagnostic: {
        id: 'bdiag-1',
        botId: 'bot-ci',
        deployedRevision: 'c2b4a5d6e7f8',
        candidateKey: 'cand-1',
        code: 'missing_anchor',
        eventType: 'message_received',
        behaviorId: 'session-router',
        message:
          'Anchor "session-router" referenced by local edit on message_received was removed in base @superone/default@2.0.0; retained running release v2 without interrupting traffic.',
        blockedUpgrades: [
          {
            kind: 'base',
            id: '@superone/default',
            selector: 'latest',
            currentVersion: '1.1.0',
            candidateVersion: '2.0.0',
            code: 'missing_anchor',
            eventType: 'message_received',
            reason: 'Anchor "session-router" is not present in @superone/default@2.0.0',
          },
        ],
        firstSeenAt: '2026-12-26T12:00:00.000Z',
        lastSeenAt: '2026-12-26T12:00:00.000Z',
      },
    },
  },
  render: function Render(args) {
    const api = useMemo(() => makeBehaviorsStoryApi(args.initialView), [args.initialView])
    return (
      <div className="dark h-[680px] w-[520px] border border-border bg-card text-foreground">
        <BotBehaviorsPanel {...args} api={api} />
      </div>
    )
  },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-behavior-update-diagnostic]')).toBeVisible()
    await expect(canvasElement.querySelector('[data-behavior-diagnostic-code]')).toHaveTextContent('missing_anchor')
  },
}

export const HistoricalSelection: Story = {
  args: {
    initialView: {
      ...inheritedView,
      selectedRef: { kind: 'revision', hash: 'c1a0b9c8d7e6' },
    },
  },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-behavior-version-trigger]')).toHaveTextContent('v1')
    await expect(canvasElement.querySelector('[data-behavior-active-release]')).toHaveTextContent('Active: v2')
  },
}
