import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readAntigravitySwarmBoard } from './antigravity-swarm-board'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('readAntigravitySwarmBoard', () => {
  it('returns null when no swarm directory exists', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarm-board-empty-'))
    tempDirs.push(root)
    expect(readAntigravitySwarmBoard('missing-session', [root])).toBeNull()
  })

  it('reads swarm.json, plan.json, members.json, board.jsonl, and active worker action', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarm-board-'))
    tempDirs.push(root)
    const sessionId = 'sess-1'
    const swarmDir = join(root, sessionId, '.system_generated', 'swarm')
    mkdirSync(swarmDir, { recursive: true })

    writeFileSync(
      join(swarmDir, 'swarm.json'),
      JSON.stringify({ version: 1, backend: 'local', swarm_id: sessionId, created_at: '2026-11-26T04:39:40Z' }),
    )
    writeFileSync(
      join(swarmDir, 'plan.json'),
      JSON.stringify({
        goal: { title: 'Minimum swarm demo', line: 'Extract and verify summary.' },
        tasks: { researcher: 'Summarize package.json', reviewer: 'Verify summary' },
        threads: [{ id: 't1', title: 'Summary', tasks: ['researcher', 'reviewer'] }],
      }),
    )
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        title: 'Minimum swarm demo',
        members: {
          coordinator: {
            conversation_id: sessionId,
            role: 'coordinator',
            phase: 'RUNNING',
            wake_mode: 'working',
            last_read_seq: 2,
            killed: false,
            model: 'gemini-4-hydrogen-medium',
          },
          researcher: {
            conversation_id: 'worker-1',
            role: 'worker',
            phase: 'RUNNING',
            wake_mode: 'mentions',
            wait_since: 2,
            last_read_seq: 2,
            killed: false,
            model: 'gemini-4-hydrogen-medium',
          },
          reviewer: {
            conversation_id: 'worker-2',
            role: 'worker',
            phase: 'RUNNING',
            wake_mode: 'working',
            killed: false,
            model: 'gemini-4-hydrogen-medium',
          },
        },
      }),
    )
    writeFileSync(
      join(swarmDir, 'board.jsonl'),
      [
        JSON.stringify({ seq: 1, agent: 'coordinator', text: '@researcher Summarize package.json', time: '2026-11-26 12:39:42', kind: 'brief' }),
        JSON.stringify({ seq: 2, agent: 'researcher', text: '@reviewer [done] Summary ready', time: '2026-11-26 12:39:52' }),
      ].join('\n'),
    )

    const workerLogDir = join(root, 'worker-2', '.system_generated', 'logs')
    mkdirSync(workerLogDir, { recursive: true })
    writeFileSync(
      join(workerLogDir, 'transcript.jsonl'),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        tool_calls: [{ name: 'read_file', args: { Path: '/tmp/package.json' } }],
      }),
    )

    const snapshot = readAntigravitySwarmBoard(sessionId, [root])
    expect(snapshot).not.toBeNull()
    expect(snapshot!.title).toBe('Minimum swarm demo')
    expect(snapshot!.isLive).toBe(true)
    expect(snapshot!.headSeq).toBe(2)
    expect(snapshot!.messages).toHaveLength(2)
    expect(snapshot!.messages[1]?.mentions).toEqual(['reviewer'])
    expect(snapshot!.messages[1]?.isDone).toBe(true)

    const researcher = snapshot!.members.find((m) => m.name === 'researcher')
    expect(researcher?.isWorking).toBe(false)
    expect(researcher?.lastPostSeq).toBe(2)
    expect(researcher?.taskDescription).toBe('Summarize package.json')

    const reviewer = snapshot!.members.find((m) => m.name === 'reviewer')
    expect(reviewer?.isWorking).toBe(true)
    expect(reviewer?.currentAction).toContain('Read')
  })

  it('reconstructs historical plan.json revisions from coordinator transcript', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarm-board-history-'))
    tempDirs.push(root)
    const sessionId = 'sess-history'
    const swarmDir = join(root, sessionId, '.system_generated', 'swarm')
    const logsDir = join(root, sessionId, '.system_generated', 'logs')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(logsDir, { recursive: true })

    const planPath = join(swarmDir, 'plan.json')
    const planPhase1 = {
      goal: { title: 'Multi-phase build' },
      tasks: { alpha: 'Explore repo', beta: 'Draft schema' },
      threads: [{ id: 't-phase1', title: 'Phase 1 Discovery', tasks: ['alpha', 'beta'] }],
    }
    const planPhase2 = {
      goal: { title: 'Multi-phase build' },
      tasks: { gamma: 'Implement API' },
      threads: [{ id: 't-phase2', title: 'Phase 2 Build', tasks: ['gamma'] }],
    }
    const planPhase3 = {
      goal: { title: 'Multi-phase build' },
      tasks: { gamma: 'Implement API', verifier: 'Run tests' },
      threads: [{ id: 't-phase3', title: 'Phase 3 Verify', tasks: ['verifier'] }],
    }

    writeFileSync(planPath, JSON.stringify(planPhase3))
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        title: 'Multi-phase build',
        members: {
          coordinator: { conversation_id: sessionId, role: 'coordinator', killed: false },
          alpha: { conversation_id: 'c-a', role: 'worker', killed: true },
          beta: { conversation_id: 'c-b', role: 'worker', killed: true },
          gamma: { conversation_id: 'c-g', role: 'worker', killed: false },
          verifier: { conversation_id: 'c-v', role: 'worker', killed: false },
        },
      }),
    )
    writeFileSync(
      join(logsDir, 'transcript_full.jsonl'),
      [
        JSON.stringify({
          step_index: 3,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-26T04:00:00Z',
          tool_calls: [
            {
              name: 'write_file',
              args: {
                Path: JSON.stringify(planPath),
                Content: JSON.stringify(JSON.stringify(planPhase1)),
              },
            },
          ],
        }),
        JSON.stringify({
          step_index: 8,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-26T04:05:00Z',
          tool_calls: [
            {
              name: 'write_file',
              args: {
                Path: JSON.stringify(planPath),
                Content: JSON.stringify(JSON.stringify(planPhase2)),
              },
            },
          ],
        }),
        JSON.stringify({
          step_index: 12,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-26T04:08:00Z',
          tool_calls: [
            {
              name: 'edit_file',
              args: {
                Path: JSON.stringify(planPath),
                Target: JSON.stringify('"Phase 2 Build"'),
                Replacement: JSON.stringify('"Phase 2 Build Updated"'),
              },
            },
          ],
        }),
      ].join('\n'),
    )

    const snapshot = readAntigravitySwarmBoard(sessionId, [root])
    expect(snapshot).not.toBeNull()
    expect(snapshot!.plan?.threads?.[0]?.id).toBe('t-phase3')
    expect(snapshot!.planHistory).toHaveLength(4)
    expect(snapshot!.planHistory?.[0]?.plan.threads?.[0]?.id).toBe('t-phase1')
    expect(snapshot!.planHistory?.[1]?.plan.threads?.[0]?.title).toBe('Phase 2 Build')
    expect(snapshot!.planHistory?.[2]?.plan.threads?.[0]?.title).toBe('Phase 2 Build Updated')
    expect(snapshot!.planHistory?.[3]?.plan.threads?.[0]?.id).toBe('t-phase3')
  })
})
