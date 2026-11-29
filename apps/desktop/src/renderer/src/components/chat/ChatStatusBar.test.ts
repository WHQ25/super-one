/** @vitest-environment jsdom */
import { describe, it, expect } from 'vitest'
import {
  collectBackgroundActivities,
  computeBackgroundActivitySignature,
  computeIsInWorktree,
} from './ChatStatusBar'
import type { ContentBlock } from '@superone/shared/agent-types'
import { projectWindowMessage } from '@superone/runtime/stream/delivery/window-projection'

function toolUse(id: string, toolName: string, input: Record<string, unknown>, status: 'streaming' | 'complete' = 'streaming'): ContentBlock & { type: 'tool_use' } {
  return { type: 'tool_use', toolName, toolUseId: id, input: JSON.stringify(input), status, parentToolUseId: null } as ContentBlock & { type: 'tool_use' }
}

function toolResult(id: string, opts: { outputPath?: string; summary?: string } = {}): ContentBlock & { type: 'tool_result' } {
  return { type: 'tool_result', toolUseId: id, summary: opts.summary ?? '', outputPath: opts.outputPath, parentToolUseId: null } as ContentBlock & { type: 'tool_result' }
}

function msg(...blocks: ContentBlock[]) {
  return { content: blocks }
}

describe('collectBackgroundActivities', () => {
  describe('workflow filtering', () => {
    it('shows running workflow tracked by taskProgress after launch result', () => {
      const messages = [msg(
        toolUse('wf1', 'Workflow', { name: 'review-changes' }, 'complete'),
        toolResult('wf1', { summary: JSON.stringify({ run_id: 'wf_live', name: 'review-changes' }) }),
      )]
      const progress = { wf1: { description: 'review-changes: do stuff', taskId: 'wf_live', completed: false } }
      const { workflowActivities } = collectBackgroundActivities(messages, progress, false)
      expect(workflowActivities).toHaveLength(1)
      expect(workflowActivities[0].title).toBe('review-changes')
    })

    it('hides completed workflow', () => {
      const messages = [msg(
        toolUse('wf1', 'Workflow', { name: 'review-changes' }, 'complete'),
        toolResult('wf1', { summary: JSON.stringify({ run_id: 'wf_live', name: 'review-changes' }) }),
      )]
      const progress = { wf1: { description: 'done', taskId: 'wf_live', completed: true } }
      const { workflowActivities } = collectBackgroundActivities(messages, progress, false)
      expect(workflowActivities).toHaveLength(0)
    })

    it('skips validate_only smoke-checks', () => {
      const messages = [msg(toolUse('wf1', 'Workflow', { name: 'x', validate_only: true }))]
      const { workflowActivities } = collectBackgroundActivities(messages, {}, true)
      expect(workflowActivities).toHaveLength(0)
    })
  })

  describe('bash filtering', () => {
    it('shows bash with run_in_background while streaming', () => {
      const messages = [msg(toolUse('t1', 'Bash', { command: 'sleep 10', run_in_background: true }))]
      const { bashActivities } = collectBackgroundActivities(messages, {})
      expect(bashActivities).toHaveLength(1)
      expect(bashActivities[0].title).toBe('sleep 10')
    })

    it('hides bash with run_in_background after tool completes', () => {
      const messages = [msg(
        toolUse('t1', 'Bash', { command: 'sleep 10', run_in_background: true }, 'complete'),
        toolResult('t1'),
      )]
      const { bashActivities } = collectBackgroundActivities(messages, {})
      expect(bashActivities).toHaveLength(0)
    })

    it('shows bash with run_in_background and taskProgress while not completed', () => {
      const messages = [msg(toolUse('t1', 'Bash', { command: 'sleep 10', run_in_background: true }))]
      const progress = { t1: { description: 'running', completed: false } }
      const { bashActivities } = collectBackgroundActivities(messages, progress)
      expect(bashActivities).toHaveLength(1)
    })

    it('shows bash with runInBackground flag set mid-run while taskProgress not completed', () => {
      const messages = [msg({ ...toolUse('t1', 'Bash', { command: 'sleep 10' }), runInBackground: true } as ContentBlock)]
      const progress = { t1: { description: 'running', completed: false } }
      const { bashActivities } = collectBackgroundActivities(messages, progress)
      expect(bashActivities).toHaveLength(1)
    })

    it('hides bash with run_in_background after task_notification completes', () => {
      const messages = [msg(toolUse('t1', 'Bash', { command: 'sleep 10', run_in_background: true }))]
      const progress = { t1: { description: 'done', completed: true } }
      const { bashActivities } = collectBackgroundActivities(messages, progress)
      expect(bashActivities).toHaveLength(0)
    })

    it('shows a Grok background bash from its output path while the task is running', () => {
      const messages = [msg(
        toolUse('t1', 'Bash', { command: 'sleep 1200 && gh workflow run build-mac.yml' }, 'complete'),
        toolResult('t1', {
          summary: 'Background task bash-1 started',
          outputPath: '/tmp/sessions/terminal/bash-1.log',
        }),
      )]
      const progress = { t1: { description: 'Retry macOS build', taskId: 'bash-1', completed: false } }
      const { bashActivities } = collectBackgroundActivities(messages, progress, false)
      expect(bashActivities).toHaveLength(1)
      expect(bashActivities[0].title).toBe('sleep 1200 && gh workflow run build-mac.yml')
    })

    it('shows bash from taskProgress outputFile while the task is running', () => {
      const messages = [msg(
        toolUse('t1', 'Bash', { command: 'bun install' }, 'complete'),
        toolResult('t1', { summary: 'started' }),
      )]
      const progress = { t1: { description: 'install', completed: false, outputFile: '/tmp/terminal/call-1.log' } }
      const { bashActivities } = collectBackgroundActivities(messages, progress, false)
      expect(bashActivities).toHaveLength(1)
      expect(bashActivities[0].title).toBe('bun install')
    })

    it('shows a remote bash moved to the background from its transcript window row', () => {
      const [row] = [projectWindowMessage({
        id: 'm', role: 'assistant', status: 'streaming', createdAt: '', providerId: 'claude',
        content: [
          { ...toolUse('t1', 'Bash', { command: 'sleep 900', timeout: 600000 }, 'complete'), runInBackground: true },
          toolResult('t1', { summary: 'Command was moved to the background', outputPath: '/tmp/t1.output' }),
        ],
      })]
      const progress = { t1: { description: 'running', completed: false } }
      const { bashActivities } = collectBackgroundActivities([row], progress, false)
      expect(bashActivities).toHaveLength(1)
      expect(bashActivities[0].title).toBe('sleep 900')
    })

    it('shows bash with outputPath while taskProgress not completed', () => {
      const messages = [msg(
        toolUse('t1', 'Bash', { command: 'sleep 10' }, 'complete'),
        toolResult('t1', { outputPath: '/tmp/output.output' }),
      )]
      const progress = { t1: { description: 'running', completed: false } }
      const { bashActivities } = collectBackgroundActivities(messages, progress)
      expect(bashActivities).toHaveLength(1)
    })

    it('hides bash with outputPath after task_notification completes', () => {
      const messages = [msg(
        toolUse('t1', 'Bash', { command: 'sleep 10' }, 'complete'),
        toolResult('t1', { outputPath: '/tmp/output.output' }),
      )]
      const progress = { t1: { description: 'done', completed: true } }
      const { bashActivities } = collectBackgroundActivities(messages, progress)
      expect(bashActivities).toHaveLength(0)
    })

    it('does not show foreground bash even with stale taskProgress', () => {
      const messages = [msg(
        toolUse('t1', 'Bash', { command: 'fastlane beta', timeout: 600000 }, 'complete'),
        toolResult('t1', { summary: 'Exit code 0' }),
      )]
      const progress = { t1: { description: 'fastlane beta', completed: false } }
      const { bashActivities } = collectBackgroundActivities(messages, progress)
      expect(bashActivities).toHaveLength(0)
    })

    it('does not show foreground bash without any background signals', () => {
      const messages = [msg(
        toolUse('t1', 'Bash', { command: 'ls -la' }, 'complete'),
        toolResult('t1', { summary: 'file1\nfile2' }),
      )]
      const { bashActivities } = collectBackgroundActivities(messages, {})
      expect(bashActivities).toHaveLength(0)
    })

    it('does not show streaming foreground bash', () => {
      const messages = [msg(toolUse('t1', 'Bash', { command: 'npm test' }))]
      const { bashActivities } = collectBackgroundActivities(messages, {})
      expect(bashActivities).toHaveLength(0)
    })
  })

  describe('monitor filtering', () => {
    it('shows a monitor while taskProgress is incomplete', () => {
      const messages = [msg(
        toolUse('mon', 'Monitor', { command: 'tail -f build.log', description: 'watch the build' }, 'complete'),
        toolResult('mon', { summary: 'started' }),
      )]
      const progress = { mon: { description: 'watch the build', taskId: 'task-mon', completed: false } }
      const { monitorActivities, bashActivities } = collectBackgroundActivities(messages, progress, false)
      expect(monitorActivities).toHaveLength(1)
      expect(monitorActivities[0]?.title).toBe('watch the build')
      expect(bashActivities).toHaveLength(0)
    })

    it('hides a monitor after taskProgress completes', () => {
      const messages = [msg(
        toolUse('mon', 'Monitor', { command: 'tail -f build.log', description: 'watch the build' }, 'complete'),
      )]
      const progress = { mon: { description: 'watch the build', taskId: 'task-mon', completed: true } }
      const { monitorActivities } = collectBackgroundActivities(messages, progress, false)
      expect(monitorActivities).toHaveLength(0)
    })

    it('hides a reloaded monitor that already has a result and no taskProgress', () => {
      const messages = [msg(
        toolUse('mon', 'Monitor', { command: 'tail -f build.log', description: 'watch the build' }, 'complete'),
        toolResult('mon', { summary: 'started' }),
      )]
      const { monitorActivities } = collectBackgroundActivities(messages, {}, false)
      expect(monitorActivities).toHaveLength(0)
    })

    it('shows a streaming monitor before task_started arrives', () => {
      const messages = [msg(toolUse('mon', 'Monitor', { command: 'tail -f build.log', description: 'watch the build' }))]
      const { monitorActivities } = collectBackgroundActivities(messages, {}, true)
      expect(monitorActivities).toHaveLength(1)
      expect(monitorActivities[0]?.title).toBe('watch the build')
    })
  })

  describe('worktree indicator gate', () => {
    const noWt = { pendingBaseBranch: null, activePath: null }

    it('returns true when app-store has an active worktree path, regardless of session state', () => {
      // Regression: WorkDirIndicator (which only looks at app-store) showed "Worktree web/ui-mock"
      // while ChatStatusBar's git branch indicator (feat/video-demos) was simultaneously visible
      // because isInWorktree mistakenly required session._gitBranch to also be set.
      // Single source of truth: app-store's worktree state.
      const wt = { pendingBaseBranch: null, activePath: '/repo/.worktrees/web-ui-mock' }
      expect(computeIsInWorktree(wt)).toBe(true)
    })

    it('returns true when pending base branch is set', () => {
      const wt = { pendingBaseBranch: 'main', activePath: null }
      expect(computeIsInWorktree(wt)).toBe(true)
    })

    it('returns true when both pending and active are set', () => {
      const wt = { pendingBaseBranch: 'main', activePath: '/repo/.worktrees/x' }
      expect(computeIsInWorktree(wt)).toBe(true)
    })

    it('returns false when neither pending nor active path is set', () => {
      expect(computeIsInWorktree(noWt)).toBe(false)
    })

    it('returns false when wtState is undefined (no project)', () => {
      expect(computeIsInWorktree(undefined)).toBe(false)
    })
  })

  describe('agent filtering', () => {
    const nested = (id: string, parent: string | null, input: Record<string, unknown>, status: 'streaming' | 'complete' = 'streaming'): ContentBlock =>
      ({ type: 'tool_use', toolName: 'Agent', toolUseId: id, input: JSON.stringify(input), status, parentToolUseId: parent } as ContentBlock)
    const childResult = (id: string, parent: string | null): ContentBlock =>
      ({ type: 'tool_result', toolUseId: id, summary: 'done', parentToolUseId: parent } as ContentBlock)

    it('shows background (async) agent regardless of streaming', () => {
      const messages = [msg(toolUse('t1', 'Agent', { run_in_background: true, description: 'Research task' }))]
      const { agentActivities } = collectBackgroundActivities(messages, {}, false)
      expect(agentActivities).toHaveLength(1)
      expect(agentActivities[0].title).toBe('Research task')
    })

    it('shows a foreground (sync) agent while the turn is streaming', () => {
      const messages = [msg(toolUse('t1', 'Agent', { description: 'Inline agent' }))]
      const { agentActivities } = collectBackgroundActivities(messages, {}, true)
      expect(agentActivities).toHaveLength(1)
      expect(agentActivities[0].title).toBe('Inline agent')
    })

    it('hides a foreground agent once the turn is no longer streaming', () => {
      const messages = [msg(toolUse('t1', 'Agent', { description: 'Inline agent' }))]
      const { agentActivities } = collectBackgroundActivities(messages, {}, false)
      expect(agentActivities).toHaveLength(0)
    })

    it('hides a foreground agent that already produced a result, even while streaming', () => {
      const messages = [msg(
        toolUse('t1', 'Agent', { description: 'Inline agent' }, 'complete'),
        toolResult('t1', { summary: 'done' }),
      )]
      const { agentActivities } = collectBackgroundActivities(messages, {}, true)
      expect(agentActivities).toHaveLength(0)
    })

    it('hides completed background agent', () => {
      const messages = [msg(toolUse('t1', 'Agent', { run_in_background: true }))]
      const progress = { t1: { description: 'done', completed: true } }
      const { agentActivities } = collectBackgroundActivities(messages, progress, true)
      expect(agentActivities).toHaveLength(0)
    })

    it('lists every running sub-agent (including nested) as its own flat row', () => {
      const messages = [msg(
        toolUse('A', 'Agent', { description: 'parent' }),
        nested('B', 'A', { description: 'child' }),
      )]
      const { agentActivities } = collectBackgroundActivities(messages, {}, true)
      expect(agentActivities.map((a) => a.id)).toEqual(['A', 'B'])
      // The parent row carries its full subtree so it reads as a self-contained view.
      expect(agentActivities[0].childBlocks).toContainEqual(nested('B', 'A', { description: 'child' }))
    })

    it('drops a nested sub-agent from the list once it finishes', () => {
      const messages = [msg(
        toolUse('A', 'Agent', { description: 'parent' }),
        nested('B', 'A', { description: 'child' }, 'complete'),
        childResult('B', 'A'),
      )]
      const { agentActivities } = collectBackgroundActivities(messages, {}, true)
      expect(agentActivities.map((a) => a.id)).toEqual(['A'])
    })

    it('shows a background agent tracked by taskProgress even after its tool_result arrives and the turn is idle', () => {
      // Regression: a run_in_background agent returns its "started" tool_result
      // immediately and the main turn goes idle; its input carries no
      // run_in_background flag, so the only running signal is taskProgress.
      const messages = [msg(
        toolUse('A', 'Agent', { description: 'Background research' }, 'complete'),
        toolResult('A', { summary: 'started' }),
      )]
      const progress = { A: { description: 'Background research', completed: false } }
      const { agentActivities } = collectBackgroundActivities(messages, progress, false)
      expect(agentActivities.map((a) => a.id)).toEqual(['A'])
    })

    it('shows Grok plain-text spawn ack as running until taskResultText arrives', () => {
      const messages = [msg(
        toolUse('A', 'Agent', { description: 'Review' }, 'complete'),
        toolResult('A', { summary: 'Subagent started in background.\nsubagent_id: sa-1' }),
      )]
      const { agentActivities: running } = collectBackgroundActivities(messages, {}, false)
      expect(running.map((a) => a.id)).toEqual(['A'])

      const doneBlock = {
        ...toolUse('A', 'Agent', { description: 'Review' }, 'complete'),
        taskResultText: 'review complete',
      } as ContentBlock
      const doneMessages = [msg(
        doneBlock,
        toolResult('A', { summary: 'Subagent started in background.\nsubagent_id: sa-1' }),
      )]
      const { agentActivities: done } = collectBackgroundActivities(doneMessages, {}, false)
      expect(done).toHaveLength(0)
    })

    it('changes the activity signature when taskResultText arrives without adding a block', () => {
      const running = [msg(toolUse('A', 'Agent', { description: 'Review' }, 'complete'))]
      const completed = [msg({
        ...toolUse('A', 'Agent', { description: 'Review' }, 'complete'),
        taskResultText: 'review complete',
      } as ContentBlock)]

      expect(completed[0]!.content).toHaveLength(running[0]!.content.length)
      expect(computeBackgroundActivitySignature(completed))
        .not.toBe(computeBackgroundActivitySignature(running))
    })

    it('shows nested sub-agents of a background agent while the main turn is idle', () => {
      // Regression: the nested children of a background agent are still running
      // (taskProgress not completed) even though sessionStatus !== 'streaming'.
      const messages = [msg(
        toolUse('A', 'Agent', { description: 'parent' }, 'complete'),
        toolResult('A', { summary: 'started' }),
        nested('B', 'A', { description: 'child 1' }),
        nested('C', 'A', { description: 'child 2' }),
      )]
      const progress = {
        A: { description: 'parent', completed: false },
        B: { description: 'child 1', completed: false },
        C: { description: 'child 2', completed: false },
      }
      const { agentActivities } = collectBackgroundActivities(messages, progress, false)
      expect(agentActivities.map((a) => a.id)).toEqual(['A', 'B', 'C'])
    })
  })
})
