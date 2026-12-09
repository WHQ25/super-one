/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { ContentBlock } from '@superone/shared/agent-types'

const hoisted = vi.hoisted(() => ({
  sessionState: {
    subagentTokens: {} as Record<string, { input: number; output: number }>,
    subagentColors: {} as Record<string, number>,
    cwd: '/Users/me/proj',
    _providerSessionId: '019f-sess' as string | null,
    taskProgress: {} as Record<string, {
      description: string
      taskId?: string
      summary?: string
      totalTokens: number
      toolUses: number
      durationMs: number
      completed?: boolean
      status?: 'completed' | 'failed' | 'stopped'
      resultText?: string
      toolHistory: Array<{ toolName: string; description: string }>
      workflowAgents?: Array<{ agentId?: string; label: string; toolCount: number; tokens?: number; state?: string; phase?: string }>
      workflowPhases?: Array<{ title: string; state?: string }>
      currentPhase?: string
    }>,
  },
  storeState: {
    activeProject: '/Users/me/proj',
    projectSessions: {
      '/Users/me/proj': { homedir: '/Users/me' },
    },
  },
  navOpen: vi.fn(),
  readWorkflowScript: vi.fn(async (): Promise<string | null> => null),
}))

vi.mock('@/stores/chat', () => ({
  useActiveSession: (selector: (s: typeof hoisted.sessionState) => unknown) => selector(hoisted.sessionState),
  useChatStore: Object.assign((selector: (s: typeof hoisted.storeState) => unknown) => selector(hoisted.storeState), {
    setState: vi.fn(),
    getState: () => ({ assignSubagentColor: vi.fn() }),
  }),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback ?? _key }),
}))

vi.mock('./workflow-navigation-context', () => ({
  useWorkflowNavigation: () => ({ open: hoisted.navOpen, close: vi.fn() }),
}))

vi.mock('./use-workflow-agents', async (importOriginal) => {
  // Stable per dir, like the hook's state: a fresh array each render would re-run replay forever.
  const byDir = new Map<string, unknown[]>()
  const none: unknown[] = []
  return {
    ...await importOriginal<typeof import('./use-workflow-agents')>(),
    useWorkflowAgents: (transcriptDir: string | undefined) => {
      if (!transcriptDir) return none
      // Only Claude-style dirs ship agent-*.jsonl fixtures in these tests.
      // Grok resolved ~/.grok/.../workflows/<run> should fall back to liveAgents.
      if (transcriptDir.includes('/.grok/')) return none
      if (!byDir.has(transcriptDir)) {
        byDir.set(transcriptDir, [{
          agentId: 'claude-a1',
          jsonlPath: `${transcriptDir}/agent.jsonl`,
          label: 'ClaudeAgent',
          toolCount: 2,
          tokens: 100,
        }])
      }
      return byDir.get(transcriptDir)
    },
  }
})

vi.mock('./workflow-artifacts', () => ({
  useWorkflowSessionRef: () => null,
  listWorkflowAgents: async () => null,
  readWorkflowScript: hoisted.readWorkflowScript,
}))

vi.mock('./use-workflow-output', () => ({
  useWorkflowOutput: () => null,
}))

vi.mock('../subagent/StructuredOutputView', () => ({
  StructuredOutputView: ({ data }: { data: string }) => <div data-testid="result-text">{data}</div>,
}))

vi.mock('../chat-shared', () => ({
  formatTokens: (n: number) => String(n),
}))

import { WorkflowBlock } from './WorkflowBlock'

function workflowTool(input: Record<string, unknown> = {}): ContentBlock & { type: 'tool_use' } {
  return {
    type: 'tool_use',
    toolUseId: 'tc_wf',
    toolName: 'Workflow',
    input: JSON.stringify(input),
  } as ContentBlock & { type: 'tool_use' }
}

function grokResult(): ContentBlock {
  return {
    type: 'tool_result',
    toolUseId: 'tc_wf',
    summary: JSON.stringify({
      run_id: 'wf_live',
      task_id: 'wf_live',
      name: 'review-changes',
      message: 'Workflow review-changes started.',
    }),
  } as ContentBlock
}

function claudeResult(): ContentBlock {
  return {
    type: 'tool_result',
    toolUseId: 'tc_wf',
    summary: [
      'Workflow launched in background. Task ID: t1',
      'Transcript dir: /tmp/demo/subagents/workflows/wf_claude',
      'Script file: /tmp/script.js',
    ].join('\n'),
  } as ContentBlock
}

beforeEach(() => {
  hoisted.readWorkflowScript.mockReset().mockResolvedValue(null)
  hoisted.sessionState = {
    subagentTokens: {},
    subagentColors: {},
    cwd: '/Users/me/proj',
    _providerSessionId: '019f-sess',
    taskProgress: {},
  }
  hoisted.storeState = {
    activeProject: '/Users/me/proj',
    projectSessions: {
      '/Users/me/proj': { homedir: '/Users/me' },
    },
  }
  hoisted.navOpen.mockClear()
  delete (window as { app?: unknown }).app
})

describe('WorkflowBlock — Grok launch without transcript', () => {
  it('stays running when Grok JSON landed, parent still streaming, and no progress yet', () => {
    render(
      <WorkflowBlock
        toolBlock={workflowTool({ name: 'review-changes' })}
        resultBlock={grokResult()}
        isStreaming
        defaultExpanded
      />,
    )
    expect(screen.getByText('Running · Elapsed 0s')).toBeInTheDocument()
    expect(screen.queryByText('Workflow complete')).not.toBeInTheDocument()
  })

  it('fills live Grok phase names with details declared in the script', () => {
    const rhai = `let meta = #{
    name: "grok-build-parity",
    description: "Clone/update grok-build source",
    phases: [
        #{ title: "Source", detail: "ensure local grok-build checkout" },
        #{ title: "Catalog", detail: "enumerate Grok Build capabilities from source + docs" },
        #{ title: "Inventory", detail: "map SuperOne ACP/host coverage" },
        #{ title: "Gap", detail: "diff, prioritize, write design + PR plan" },
    ],
};`
    hoisted.sessionState.taskProgress = {
      tc_wf: {
        description: 'grok-build-parity: Clone/update grok-build source',
        taskId: 'wf_live',
        summary: 'phase: Catalog',
        totalTokens: 50,
        toolUses: 1,
        durationMs: 12000,
        completed: false,
        toolHistory: [],
        currentPhase: 'Catalog',
        workflowPhases: [
          { title: 'Source', state: 'done' },
          { title: 'Catalog', state: 'active' },
          { title: 'Inventory', state: 'pending' },
          { title: 'Gap', state: 'pending' },
        ],
      },
    }
    render(
      <WorkflowBlock
        toolBlock={workflowTool({ script: rhai })}
        resultBlock={grokResult()}
        isStreaming={false}
        defaultExpanded
      />,
    )
    expect(screen.getByText('ensure local grok-build checkout')).toBeInTheDocument()
    expect(screen.getByText('enumerate Grok Build capabilities from source + docs')).toBeInTheDocument()
    expect(screen.getByText('map SuperOne ACP/host coverage')).toBeInTheDocument()
    expect(screen.getByText('diff, prioritize, write design + PR plan')).toBeInTheDocument()
  })

  it('loads phase details from Grok script.rhai when the tool input is name-only', async () => {
    const rhai = `let meta = #{
    name: "grok-build-parity",
    description: "Clone/update grok-build source",
    phases: [
        #{ title: "Source", detail: "ensure local grok-build checkout" },
        #{ title: "Catalog", detail: "enumerate Grok Build capabilities" },
    ],
};`
    hoisted.readWorkflowScript.mockResolvedValue(rhai)
    hoisted.sessionState.taskProgress = {
      tc_wf: {
        description: 'grok-build-parity',
        taskId: 'wf_live',
        summary: 'phase: Catalog',
        totalTokens: 0,
        toolUses: 0,
        durationMs: 1000,
        completed: false,
        toolHistory: [],
        currentPhase: 'Catalog',
        workflowPhases: [
          { title: 'Source', state: 'done' },
          { title: 'Catalog', state: 'active' },
        ],
      },
    }
    render(
      <WorkflowBlock
        toolBlock={workflowTool({ name: 'grok-build-parity' })}
        resultBlock={grokResult()}
        isStreaming={false}
        defaultExpanded
      />,
    )
    expect(await screen.findByText('ensure local grok-build checkout')).toBeInTheDocument()
    expect(screen.getByText('enumerate Grok Build capabilities')).toBeInTheDocument()
  })

  it('shows live phases/agents while running after parent turn is idle', () => {
    hoisted.sessionState.taskProgress = {
      tc_wf: {
        description: 'review-changes: Review the PR',
        taskId: 'wf_live',
        summary: 'phase: Execute · Plan(done) → Execute(active)',
        totalTokens: 50,
        toolUses: 1,
        durationMs: 12000,
        completed: false,
        toolHistory: [],
        currentPhase: 'Execute',
        workflowPhases: [
          { title: 'Plan', state: 'done' },
          { title: 'Execute', state: 'active' },
        ],
        workflowAgents: [
          { agentId: 'a1', label: 'Explore', toolCount: 0, tokens: 50, state: 'running' },
        ],
      },
    }
    render(
      <WorkflowBlock
        toolBlock={workflowTool({ name: 'review-changes' })}
        resultBlock={grokResult()}
        isStreaming={false}
        defaultExpanded
      />,
    )
    expect(screen.getByText('Plan')).toBeInTheDocument()
    expect(screen.getByText('Execute')).toBeInTheDocument()
    const tile = screen.getByRole('button', { name: 'Explore' })
    expect(tile).toHaveAttribute('data-status', 'running')
    expect(tile).toHaveClass('animate-pulse')
    expect(screen.queryByText('running')).not.toBeInTheDocument()
    expect(screen.queryByText(/phase: Execute/)).not.toBeInTheDocument()
    expect(screen.getByText('Running · Elapsed 12s')).toBeInTheDocument()
    // Grok resolves ~/.grok/sessions/.../workflows/<run_id> → full view available
    expect(screen.getByTitle('Open full view')).toBeInTheDocument()
  })

  it('opens full view with resolved Grok workflow dir and script.rhai path', async () => {
    const { userEvent } = await import('@testing-library/user-event')
    const user = userEvent.setup()
    hoisted.sessionState.taskProgress = {
      tc_wf: {
        description: 'review-changes',
        taskId: 'wf_live',
        summary: 'running',
        totalTokens: 0,
        toolUses: 0,
        durationMs: 1000,
        completed: false,
        toolHistory: [],
        workflowAgents: [{ agentId: 'a1', label: 'Explore', toolCount: 0 }],
      },
    }
    render(
      <WorkflowBlock
        toolBlock={workflowTool({ name: 'review-changes' })}
        resultBlock={grokResult()}
        isStreaming={false}
        defaultExpanded
      />,
    )
    await user.click(screen.getByTitle('Open full view'))
    expect(hoisted.navOpen).toHaveBeenCalledWith(expect.objectContaining({
      toolUseId: 'tc_wf',
      transcriptDir: '/Users/me/.grok/sessions/%2FUsers%2Fme%2Fproj/019f-sess/workflows/wf_live',
      name: 'review-changes',
      scriptPath: '/Users/me/.grok/sessions/%2FUsers%2Fme%2Fproj/019f-sess/workflows/wf_live/script.rhai',
    }))
  })

  it('stays running (not complete) while streaming even when Grok dir is resolved', () => {
    render(
      <WorkflowBlock
        toolBlock={workflowTool({ name: 'review-changes' })}
        resultBlock={grokResult()}
        isStreaming
        defaultExpanded
      />,
    )
    expect(screen.getByText('Running · Elapsed 0s')).toBeInTheDocument()
    expect(screen.queryByText('Workflow complete')).not.toBeInTheDocument()
  })

  it('renders completed with resultText', async () => {
    const { userEvent } = await import('@testing-library/user-event')
    const user = userEvent.setup()
    hoisted.sessionState.taskProgress = {
      tc_wf: {
        description: 'review-changes',
        taskId: 'wf_live',
        summary: 'done',
        totalTokens: 10,
        toolUses: 1,
        durationMs: 5000,
        completed: true,
        status: 'completed',
        resultText: 'All good',
        toolHistory: [],
        currentPhase: 'Execute',
        workflowPhases: [{ title: 'Plan', state: 'done' }, { title: 'Execute', state: 'done' }],
      },
    }
    render(
      <WorkflowBlock
        toolBlock={workflowTool({ name: 'review-changes' })}
        resultBlock={grokResult()}
        isStreaming={false}
        defaultExpanded
      />,
    )
    expect(screen.getByText(/Workflow complete/)).toBeInTheDocument()
    // Persisted currentPhase must not look live after completion
    expect(screen.queryByText('Execute', { selector: '.text-primary' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Output/i }))
    expect(screen.getByTestId('result-text')).toHaveTextContent('All good')
  })

  it('renders failed and stopped distinctly without success-checking unfinished phases', () => {
    hoisted.sessionState.taskProgress = {
      tc_wf: {
        description: 'x',
        taskId: 'wf_live',
        summary: 'boom',
        totalTokens: 0,
        toolUses: 0,
        durationMs: 100,
        completed: true,
        status: 'failed',
        toolHistory: [],
        workflowPhases: [
          { title: 'Plan', state: 'done' },
          { title: 'Execute', state: 'active' },
          { title: 'Verify', state: 'pending' },
        ],
      },
    }
    const { container, rerender } = render(
      <WorkflowBlock
        toolBlock={workflowTool()}
        resultBlock={grokResult()}
        isStreaming={false}
        defaultExpanded
      />,
    )
    expect(screen.getByText(/Workflow failed/)).toBeInTheDocument()
    // Explicit done may keep a check; active/pending must not get success styling for failed run.
    const phaseRows = container.querySelectorAll('.space-y-0\\.5 > div')
    // Plan is done → may show check; Execute/Verify must not show a check on unfinished
    expect(screen.getByText('Execute').closest('div')?.querySelector('.lucide-check')).toBeNull()
    expect(screen.getByText('Verify').closest('div')?.querySelector('.lucide-check')).toBeNull()
    void phaseRows

    hoisted.sessionState.taskProgress = {
      tc_wf: {
        description: 'x',
        taskId: 'wf_live',
        totalTokens: 0,
        toolUses: 0,
        durationMs: 100,
        completed: true,
        status: 'stopped',
        toolHistory: [],
        workflowPhases: [
          { title: 'Plan', state: 'done' },
          { title: 'Execute', state: 'active' },
        ],
      },
    }
    rerender(
      <WorkflowBlock
        toolBlock={workflowTool()}
        resultBlock={grokResult()}
        isStreaming={false}
        defaultExpanded
      />,
    )
    expect(screen.getByText(/Workflow stopped/)).toBeInTheDocument()
    expect(screen.getByText('Execute').closest('div')?.querySelector('.lucide-check')).toBeNull()
  })
})

describe('WorkflowBlock — launch denied before a run exists', () => {
  const denied = {
    type: 'tool_result',
    toolUseId: 'tc_wf',
    isError: true,
    summary: 'Tool `workflow` was not executed: Auto mode blocked this action',
  } as ContentBlock

  it('shows a failed start instead of Starting workflow and Workflow complete', () => {
    render(
      <WorkflowBlock
        toolBlock={workflowTool({ source: { type: 'name', name: 'grok-build-parity' } })}
        resultBlock={denied}
        isStreaming={false}
        defaultExpanded
      />,
    )
    expect(screen.getByText('Workflow: grok-build-parity')).toBeInTheDocument()
    expect(screen.queryByText(/Starting workflow/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Workflow complete/)).not.toBeInTheDocument()
    expect(screen.getByText(/Workflow failed/)).toBeInTheDocument()
    expect(screen.getByText(/was not executed/)).toBeInTheDocument()
  })

  it('keeps the failure on the collapsed header', () => {
    render(
      <WorkflowBlock
        toolBlock={workflowTool({ source: { type: 'name', name: 'grok-build-parity' } })}
        resultBlock={denied}
        isStreaming={false}
      />,
    )
    expect(screen.getByText('Workflow failed')).toBeInTheDocument()
    expect(screen.queryByText(/Starting workflow/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Workflow complete/)).not.toBeInTheDocument()
  })
})

describe('WorkflowBlock — Claude transcript regression', () => {
  it('treats launched transcript without live progress as historical complete and keeps full-view nav', () => {
    render(
      <WorkflowBlock
        toolBlock={workflowTool({
          script: `export const meta = { name: 'ui-test', description: 'demo', phases: [{ title: 'Greet' }] }`,
        })}
        resultBlock={claudeResult()}
        isStreaming={false}
        defaultExpanded
      />,
    )
    expect(screen.getByText(/Workflow complete/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'ClaudeAgent' })).toHaveAttribute('data-status', 'done')
    expect(screen.getByTitle('Open full view')).toBeInTheDocument()
  })
})

describe('WorkflowBlock — Antigravity run_workflow', () => {
  const antigravityInput = {
    Description: 'Minimal run_workflow test with parallel flash_lite agents',
    Script: 'phase("Demo")\nlog("ok")',
  }
  const antigravityBgResult: ContentBlock = {
    type: 'tool_result',
    toolUseId: 'tc_wf',
    summary: [
      'Tool is running as a background task with task id: 0a6e0690-bf30-4dec-ae4c-4bd5e0dd780d/task-6',
      'Task logs are available at: file:///tmp/task-6.log',
    ].join('\n'),
  } as ContentBlock

  it('stays Running after parent turn ends on background launch ack until task completion arrives', () => {
    const { rerender } = render(
      <WorkflowBlock
        toolBlock={workflowTool(antigravityInput)}
        resultBlock={antigravityBgResult}
        isStreaming
        defaultExpanded
      />,
    )
    expect(screen.getByText('Minimal run_workflow test with parallel flash_lite agents')).toBeInTheDocument()
    expect(screen.queryByText(/Starting workflow/)).not.toBeInTheDocument()
    expect(screen.getByText('Running · Elapsed 0s')).toBeInTheDocument()

    rerender(
      <WorkflowBlock
        toolBlock={workflowTool(antigravityInput)}
        resultBlock={antigravityBgResult}
        isStreaming={false}
        defaultExpanded
      />,
    )
    expect(screen.queryByText(/Starting workflow/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Workflow complete/)).not.toBeInTheDocument()
    expect(screen.getByText('Running · Elapsed 0s')).toBeInTheDocument()

    hoisted.sessionState.taskProgress = {
      tc_wf: {
        description: 'Minimal run_workflow test with parallel flash_lite agents',
        taskId: '0a6e0690-bf30-4dec-ae4c-4bd5e0dd780d/task-6',
        summary: 'phase: Demo',
        currentPhase: 'Demo',
        totalTokens: 1200,
        toolUses: 3,
        durationMs: 4000,
        completed: false,
        toolHistory: [],
        workflowPhases: [{ title: 'Demo', state: 'active' }],
        workflowAgents: [
          { agentId: 'ag-apple', label: 'Fact: apple', toolCount: 3, tokens: 1200, state: 'running', phase: 'Demo' },
        ],
      },
    }
    rerender(
      <WorkflowBlock
        toolBlock={workflowTool(antigravityInput)}
        resultBlock={antigravityBgResult}
        isStreaming={false}
        defaultExpanded
      />,
    )
    expect(screen.getByText('Running · Elapsed 4s')).toBeInTheDocument()
    expect(screen.getByText('Demo')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Fact: apple' })).toHaveAttribute('data-status', 'running')

    hoisted.sessionState.taskProgress = {
      tc_wf: {
        ...hoisted.sessionState.taskProgress.tc_wf,
        completed: true,
        status: 'completed',
        resultText: 'All done',
        workflowPhases: [{ title: 'Demo', state: 'done' }],
        workflowAgents: [
          { agentId: 'ag-apple', label: 'Fact: apple', toolCount: 3, tokens: 1200, state: 'done', phase: 'Demo' },
        ],
      },
    }
    rerender(
      <WorkflowBlock
        toolBlock={workflowTool(antigravityInput)}
        resultBlock={antigravityBgResult}
        isStreaming={false}
        defaultExpanded
      />,
    )
    expect(screen.getByText(/Workflow complete/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Fact: apple' })).toHaveAttribute('data-status', 'done')
  })

  it('completes historical background launch ack when toolBlock carries taskStatus', () => {
    const completedTool: ContentBlock & { type: 'tool_use' } = {
      ...workflowTool(antigravityInput),
      taskStatus: 'completed',
      taskResultText: 'Persisted output',
    }
    render(
      <WorkflowBlock
        toolBlock={completedTool}
        resultBlock={antigravityBgResult}
        isStreaming={false}
        defaultExpanded
      />,
    )
    expect(screen.getByText(/Workflow complete/)).toBeInTheDocument()
  })

  it('completes synchronous run_workflow results without a task id once idle and parses inline logs', async () => {
    const { userEvent } = await import('@testing-library/user-event')
    const user = userEvent.setup()
    const syncResult: ContentBlock = {
      type: 'tool_result',
      toolUseId: 'tc_wf',
      summary: 'Logs:\n- [phase] Demo\n- apple: crisp\n- [agent:self] Fact: apple: done (ag-1): "Crisp fruit"\nOutput:\nok',
    } as ContentBlock
    render(
      <WorkflowBlock
        toolBlock={workflowTool(antigravityInput)}
        resultBlock={syncResult}
        isStreaming={false}
        defaultExpanded
      />,
    )
    expect(screen.queryByText(/Starting workflow/)).not.toBeInTheDocument()
    expect(screen.getByText(/Workflow complete/)).toBeInTheDocument()
    expect(screen.getByText('Demo')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Fact: apple' })).toHaveAttribute('data-status', 'done')
    await user.click(screen.getByRole('button', { name: /Log \/ Output/i }))
    expect(screen.getByTestId('result-text')).toHaveTextContent('ok')
  })

  it('reads task-*.log to populate phases, agents, logs, and opens full view with logPath', async () => {
    const { userEvent } = await import('@testing-library/user-event')
    const user = userEvent.setup()
    const logContent = [
      '- [phase] Demo',
      '- apple: red fruit',
      '- [agent:self] Fact: apple: done (ag-apple): "Apples are red."',
      '- [agent:self] Fact: banana: done (ag-banana): "Bananas are yellow."',
      'Output:',
      'Collected 2 facts',
    ].join('\n')
    const readBashOutputFile = vi.fn().mockResolvedValue(logContent)
    const resolveWorkflowAgentTranscripts = vi.fn().mockResolvedValue({
      'ag-apple': {
        agentId: 'ag-apple',
        jsonlPath: '/brain/ag-apple/.system_generated/logs/transcript.jsonl',
        prompt: 'Give a fact about apple',
        toolCount: 2,
        tokens: 32818,
        resultText: 'Apples are red.',
        transcriptAvailable: true,
      },
    })
    Object.assign(window, {
      app: { readBashOutputFile, resolveWorkflowAgentTranscripts },
    })

    render(
      <WorkflowBlock
        toolBlock={workflowTool(antigravityInput)}
        resultBlock={antigravityBgResult}
        isStreaming={false}
        defaultExpanded
      />,
    )

    expect(await screen.findByText('Demo')).toBeInTheDocument()
    expect(readBashOutputFile).toHaveBeenCalledWith('/tmp/task-6.log', 5000)
    expect(await screen.findByText('32818')).toBeInTheDocument()
    expect(resolveWorkflowAgentTranscripts).toHaveBeenCalledWith({
      agentIds: ['ag-apple', 'ag-banana'],
      logPath: '/tmp/task-6.log',
    })
    expect(screen.getByRole('button', { name: 'Fact: apple' })).toHaveAttribute('data-status', 'done')
    expect(screen.getByRole('button', { name: 'Fact: banana' })).toHaveAttribute('data-status', 'done')

    await user.click(screen.getByRole('button', { name: /Log \/ Output/i }))
    expect(screen.getByTestId('result-text')).toHaveTextContent('Collected 2 facts')
    await user.click(screen.getByRole('button', { name: 'Log' }))
    expect(screen.getByText('apple: red fruit')).toBeInTheDocument()

    await user.click(screen.getByTitle('Open full view'))
    expect(hoisted.navOpen).toHaveBeenCalledWith(expect.objectContaining({
      toolUseId: 'tc_wf',
      harness: 'antigravity',
      logPath: '/tmp/task-6.log',
      transcriptDir: undefined,
    }))
  })

  it('shows phases from Python script and enables full view even when tool_result summary is just done', () => {
    const doneResult: ContentBlock = {
      type: 'tool_result',
      toolUseId: 'tc_wf',
      summary: 'done',
    } as ContentBlock
    const echoInput = {
      Description: 'Minimal run_workflow example',
      Script: 'phase("Echo")\nresults = await parallel(["Hello", "World"], lambda word: agent(f"Upper {word}", role=f"Uppercase {word}", model="flash_lite"))',
      WaitMsBeforeAsync: 10000,
      variant: 'Workflow',
    }
    render(
      <WorkflowBlock
        toolBlock={workflowTool(echoInput)}
        resultBlock={doneResult}
        isStreaming={false}
        defaultExpanded
      />,
    )
    expect(screen.getByText('Echo')).toBeInTheDocument()
    expect(screen.getByTitle('Open full view')).toBeInTheDocument()
    expect(screen.getByText(/Workflow complete/)).toBeInTheDocument()
  })

  it('does not show ScriptPath filename in the Workflow badge', () => {
    render(
      <WorkflowBlock
        toolBlock={workflowTool({
          Description: 'UI test workflow',
          ScriptPath: '/tmp/ui_test_workflow.py',
        })}
        resultBlock={antigravityBgResult}
        isStreaming={false}
      />,
    )
    expect(screen.getByText('Workflow')).toBeInTheDocument()
    expect(screen.queryByText(/ui_test_workflow\.py/)).not.toBeInTheDocument()
    expect(screen.getByText('UI test workflow')).toBeInTheDocument()
  })
})
