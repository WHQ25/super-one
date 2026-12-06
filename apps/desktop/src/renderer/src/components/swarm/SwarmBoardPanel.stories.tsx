import type { Meta, StoryObj } from '@storybook/react'
import type { SwarmBoardSnapshot } from '@superone/shared/swarm-board-types'
import { SwarmBoardPanel } from './SwarmBoardPanel'

const liveSnapshot: SwarmBoardSnapshot = {
  sessionId: 'demo-swarm-session',
  title: 'BLACK-SAIL Storm System',
  isLive: true,
  headSeq: 10,
  plan: {
    goal: {
      title: 'Add BLACK-SAIL Storm System',
      line: 'WeatherManager, storm waves, wind sailing, rain/fog/audio FX, HUD wind dial.',
    },
    tasks: {
      weather: 'Create WeatherManager autoload with 20s Calm/Storm blend',
      ocean: 'Wire wave_scale uniform into ocean shader and sync buoyancy',
      sailing: 'Add wind-relative speed and storm roll to Ship',
      verifier: 'Verify file ownership, headless parse/load, and autotests',
    },
    threads: [
      {
        id: 't-core',
        title: 'Weather Core & Ocean Waves',
        goal: 'Smooth 20s Calm/Storm state driving synchronized GPU and CPU wave scaling.',
        tasks: ['weather', 'ocean'],
      },
      {
        id: 't-verify',
        title: 'Wind Sailing & Verification',
        goal: 'Ships react to wind and storms while verifier validates all checks.',
        tasks: ['sailing', 'verifier'],
      },
    ],
  },
  members: [
    {
      name: 'coordinator',
      conversationId: 'c-coord',
      role: 'coordinator',
      model: 'gemini-4-hydrogen-medium',
      killed: false,
      isWorking: false,
      lastReadSeq: 10,
      lastPostSeq: 7,
      lastPostText: 'All workers assigned; monitor watching for stalls.',
    },
    {
      name: 'weather',
      conversationId: 'c-weather',
      role: 'worker',
      model: 'gemini-4-hydrogen-medium',
      killed: false,
      isWorking: false,
      taskDescription: 'Create WeatherManager autoload with 20s Calm/Storm blend',
      lastPostSeq: 8,
      lastPostText: '[done] Implemented WeatherManager autoload and registered it in project.godot.',
    },
    {
      name: 'ocean',
      conversationId: 'c-ocean',
      role: 'worker',
      model: 'gemini-4-hydrogen-medium',
      killed: false,
      isWorking: false,
      taskDescription: 'Wire wave_scale uniform into ocean shader and sync buoyancy',
      lastPostSeq: 9,
      lastPostText: '[done] Wired ocean shader and wave buoyancy to WeatherManager.wave_scale.',
    },
    {
      name: 'sailing',
      conversationId: 'c-sailing',
      role: 'worker',
      model: 'gemini-4-hydrogen-medium',
      killed: false,
      isWorking: false,
      taskDescription: 'Add wind-relative speed and storm roll to Ship',
      lastPostSeq: 10,
      lastPostText: '[done] Updated ship handling in scripts/ship/ship.gd.',
    },
    {
      name: 'verifier',
      conversationId: 'c-verifier',
      role: 'worker',
      model: 'gemini-4-hydrogen-medium',
      killed: false,
      isWorking: true,
      taskDescription: 'Verify file ownership, headless parse/load, and autotests',
      currentAction: 'Read scripts/core/weather_manager.gd',
    },
  ],
  messages: [
    {
      seq: 1,
      agent: 'coordinator',
      text: '@weather Create WeatherManager autoload with 20s Calm/Storm blend.',
      time: '2026-11-26 12:35:00',
      kind: 'brief',
      mentions: ['weather'],
      isDone: false,
    },
    {
      seq: 8,
      agent: 'weather',
      text: '@verifier [done] Implemented WeatherManager autoload and registered it in project.godot.',
      time: '2026-11-26 12:37:12',
      mentions: ['verifier'],
      isDone: true,
    },
    {
      seq: 9,
      agent: 'ocean',
      text: '@verifier [done] Wired ocean shader and wave buoyancy to WeatherManager.wave_scale.',
      time: '2026-11-26 12:38:05',
      mentions: ['verifier'],
      isDone: true,
    },
    {
      seq: 10,
      agent: 'sailing',
      text: '@verifier [done] Updated ship handling in scripts/ship/ship.gd.',
      time: '2026-11-26 12:39:18',
      mentions: ['verifier'],
      isDone: true,
    },
  ],
}

const meta: Meta<typeof SwarmBoardPanel> = {
  title: 'Activity/SwarmBoardPanel',
  component: SwarmBoardPanel,
  decorators: [
    (Story) => (
      <div className="h-[680px] w-[520px] border border-border bg-background">
        <Story />
      </div>
    ),
  ],
}

export default meta
type Story = StoryObj<typeof SwarmBoardPanel>

export const Live: Story = {
  args: {
    sessionId: 'demo-swarm-session',
    initialSnapshot: liveSnapshot,
  },
}

export const Completed: Story = {
  args: {
    sessionId: 'demo-swarm-session',
    initialSnapshot: {
      ...liveSnapshot,
      isLive: false,
      members: liveSnapshot.members.map((m) => ({ ...m, isWorking: false, currentAction: undefined })),
      messages: [
        ...liveSnapshot.messages,
        {
          seq: 11,
          agent: 'verifier',
          text: '@coordinator [done] All checks pass.',
          time: '2026-11-26 12:40:02',
          mentions: ['coordinator'],
          isDone: true,
        },
      ],
      headSeq: 11,
    },
  },
}

export const Empty: Story = {
  args: {
    sessionId: 'empty-session',
    initialSnapshot: null,
  },
}

export const NarrowLayout: Story = {
  args: {
    sessionId: 'demo-swarm-session',
    initialSnapshot: liveSnapshot,
  },
  decorators: [
    (Story) => (
      <div className="h-[640px] w-[340px] border border-border bg-background">
        <Story />
      </div>
    ),
  ],
}

const multiPhaseSnapshot: SwarmBoardSnapshot = {
  sessionId: 'multi-phase-swarm',
  title: 'Multi-Phase Platform Migration',
  isLive: false,
  headSeq: 12,
  planHistory: [
    {
      stepIndex: 2,
      plan: {
        goal: { title: 'Platform Migration', line: 'Phase 1: Discovery and schema audit.' },
        tasks: {
          auditor: 'Audit legacy schemas',
          mapper: 'Map service dependencies',
        },
        threads: [
          { id: 't-audit', title: 'Schema Audit', tasks: ['auditor'] },
          { id: 't-deps', title: 'Dependency Map', tasks: ['mapper'] },
        ],
      },
    },
    {
      stepIndex: 8,
      plan: {
        goal: { title: 'Platform Migration', line: 'Phase 2: Backend and API rewrite.' },
        tasks: {
          storage: 'Migrate storage engine',
          gateway: 'Update API gateway',
          auth: 'Rotate auth middleware',
        },
        threads: [
          { id: 't-storage', title: 'Storage Engine', tasks: ['storage'] },
          { id: 't-gateway', title: 'API Gateway', tasks: ['gateway', 'auth'] },
        ],
      },
    },
    {
      stepIndex: 14,
      plan: {
        goal: { title: 'Platform Migration', line: 'Phase 3: UI rollout and verification.' },
        tasks: {
          ui: 'Update dashboard views',
          e2e: 'Run end-to-end suite',
          perf: 'Benchmark latency',
          docs: 'Publish migration guide',
        },
        threads: [
          { id: 't-ui', title: 'Dashboard UI', tasks: ['ui'] },
          { id: 't-e2e', title: 'E2E Verification', tasks: ['e2e'] },
          { id: 't-perf', title: 'Latency Benchmarks', tasks: ['perf'] },
          { id: 't-docs', title: 'Migration Guide', tasks: ['docs'] },
        ],
      },
    },
  ],
  plan: {
    goal: { title: 'Platform Migration', line: 'Phase 3: UI rollout and verification.' },
    tasks: {
      ui: 'Update dashboard views',
      e2e: 'Run end-to-end suite',
      perf: 'Benchmark latency',
      docs: 'Publish migration guide',
    },
    threads: [
      { id: 't-ui', title: 'Dashboard UI', tasks: ['ui'] },
      { id: 't-e2e', title: 'E2E Verification', tasks: ['e2e'] },
      { id: 't-perf', title: 'Latency Benchmarks', tasks: ['perf'] },
      { id: 't-docs', title: 'Migration Guide', tasks: ['docs'] },
    ],
  },
  members: [
    { name: 'coordinator', conversationId: 'c-0', role: 'coordinator', killed: false, isWorking: false },
    { name: 'auditor', conversationId: 'c-1', role: 'worker', killed: true, isWorking: false },
    { name: 'mapper', conversationId: 'c-2', role: 'worker', killed: true, isWorking: false },
    { name: 'storage', conversationId: 'c-3', role: 'worker', killed: true, isWorking: false },
    { name: 'gateway', conversationId: 'c-4', role: 'worker', killed: true, isWorking: false },
    { name: 'auth', conversationId: 'c-5', role: 'worker', killed: true, isWorking: false },
    { name: 'ui', conversationId: 'c-6', role: 'worker', killed: false, isWorking: false },
    { name: 'e2e', conversationId: 'c-7', role: 'worker', killed: false, isWorking: false },
    { name: 'perf', conversationId: 'c-8', role: 'worker', killed: false, isWorking: false },
    { name: 'docs', conversationId: 'c-9', role: 'worker', killed: false, isWorking: false },
  ],
  messages: [
    { seq: 1, agent: 'coordinator', text: '@auditor @mapper Start Phase 1 audit.', time: '2026-12-06 10:00:00', mentions: ['auditor', 'mapper'], isDone: false },
    { seq: 2, agent: 'auditor', text: '@coordinator [done] Legacy schema audit complete.', time: '2026-12-06 10:02:10', mentions: ['coordinator'], isDone: true },
    { seq: 3, agent: 'mapper', text: '@coordinator [done] Dependency graph exported.', time: '2026-12-06 10:03:45', mentions: ['coordinator'], isDone: true },
    { seq: 4, agent: 'coordinator', text: '@storage @gateway @auth Begin Phase 2 backend rewrite.', time: '2026-12-06 10:04:15', mentions: ['storage', 'gateway', 'auth'], isDone: false },
    { seq: 5, agent: 'storage', text: '@gateway [done] Storage engine migrated.', time: '2026-12-06 10:08:20', mentions: ['gateway'], isDone: true },
    { seq: 6, agent: 'gateway', text: '@coordinator [done] Gateway updated.', time: '2026-12-06 10:09:40', mentions: ['coordinator'], isDone: true },
    { seq: 7, agent: 'auth', text: '@coordinator [done] Auth middleware rotated.', time: '2026-12-06 10:10:05', mentions: ['coordinator'], isDone: true },
    { seq: 8, agent: 'coordinator', text: '@ui @e2e @perf @docs Start Phase 3 rollout.', time: '2026-12-06 10:11:00', mentions: ['ui', 'e2e', 'perf', 'docs'], isDone: false },
    { seq: 9, agent: 'ui', text: '@e2e [done] Dashboard views updated.', time: '2026-12-06 10:13:15', mentions: ['e2e'], isDone: true },
    { seq: 10, agent: 'perf', text: '@coordinator [done] P99 latency reduced by 28%.', time: '2026-12-06 10:14:30', mentions: ['coordinator'], isDone: true },
    { seq: 11, agent: 'e2e', text: '@coordinator [done] All 64 E2E specs pass.', time: '2026-12-06 10:16:00', mentions: ['coordinator'], isDone: true },
    { seq: 12, agent: 'docs', text: '@coordinator [done] Migration guide published.', time: '2026-12-06 10:17:10', mentions: ['coordinator'], isDone: true },
  ],
}

export const MultiPhaseReplay: Story = {
  args: {
    sessionId: 'multi-phase-swarm',
    initialSnapshot: multiPhaseSnapshot,
  },
}
