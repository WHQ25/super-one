import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SESSION_CALL_READS } from '@superone/shared/environment/session-requests'
import { openNodeDatabase, type NodeDatabase } from '../db'
import { EventLog } from '../session/event-log'
import { sessionReadModel } from '../session/read-model'
import { SessionRuntime, type TurnRunner } from '../session/session-runtime'
import { createSqliteSessionStore } from '../session/sqlite-session-store'
import { dispatchRpc } from './rpc-dispatch'
import type { RpcContext } from './rpc-context'

const runtimes: SessionRuntime[] = []
const databases: NodeDatabase[] = []
const dirs: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
  for (const db of databases.splice(0)) if (db.open) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture(scopes: string[] = ['session:read']) {
  const home = mkdtempSync(join(tmpdir(), 'wf-rpc-home-'))
  const project = mkdtempSync(join(tmpdir(), 'wf-rpc-project-'))
  dirs.push(home, project)
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)

  const sessionDir = join(home, '.claude', 'projects', '-p', 'provider-session')
  const transcriptDir = join(sessionDir, 'subagents', 'workflows', 'wf_1')
  const scriptPath = join(sessionDir, 'workflows', 'scripts', 'demo-wf_1.js')
  mkdirSync(transcriptDir, { recursive: true })
  mkdirSync(join(sessionDir, 'workflows', 'scripts'), { recursive: true })
  writeFileSync(join(transcriptDir, 'agent-a1.jsonl'), `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Read the dock code' } })}\n`)
  writeFileSync(join(transcriptDir, 'journal.jsonl'), `${JSON.stringify({ type: 'started', agentId: 'a1', label: 'read:dock', phase: 'Read' })}\n`)
  writeFileSync(scriptPath, 'export const meta = { name: "demo" }\n')
  mkdirSync(join(project, '.claude', 'workflows'), { recursive: true })
  writeFileSync(join(project, '.claude', 'workflows', 'saved.js'), 'export const meta = { name: "saved" }\n')
  writeFileSync(join(project, 'secret.js'), 'module.exports = "secret"\n')

  const db = openNodeDatabase(':memory:')
  databases.push(db)
  const runner = vi.fn<TurnRunner>(async () => ({ finalText: '', skipAssistantTranscript: true }))
  const leases = { assertValid: vi.fn() }
  const events = new EventLog(db, 'env')
  const runtime = new SessionRuntime(createSqliteSessionStore(db), events, leases, 'env', runner, {
    readModel: sessionReadModel(db, events), runtimeReaperIntervalMs: 0,
  })
  runtimes.push(runtime)
  const { sessionId } = runtime.create({ projectId: 'p', harnessId: 'claude', cwd: project })
  const idempotency: RpcContext['idempotency'] = { payloadHash: () => 'h', runExclusive: (_c, _m, _k, _h, execute) => execute() }
  const ctx = {
    sessions: runtime, projects: { get: () => ({ projectId: 'p', path: project }) }, leases,
    identity: { environmentId: 'env' },
    client: { clientSessionId: 'desktop', scopes },
    idempotencyKey: 'request',
    idempotency,
  } as unknown as RpcContext
  const rpc = (method: string, input: Record<string, unknown>) => dispatchRpc(method, { sessionId, ...input }, ctx)
  return { runtime, runner, leases, rpc, sessionId, home, project, transcriptDir, scriptPath }
}

describe('session workflow artifact reads', () => {
  it('lists a run\'s agents from the host disk with read scope and no lease', async () => {
    const f = fixture()
    expect(f.runtime.servedOperations.has('session.workflowAgents')).toBe(true)
    // The desktop's environment call sends a read without taking the session lease.
    expect(SESSION_CALL_READS.has('session.workflowAgents') && SESSION_CALL_READS.has('session.workflowScript')).toBe(true)
    const answer = await f.rpc('session.workflowAgents', { transcriptDir: f.transcriptDir })
    expect(answer).toEqual({ result: [expect.objectContaining({
      agentId: 'a1', label: 'read:dock', phase: 'Read', state: 'running',
      jsonlPath: join(f.transcriptDir, 'agent-a1.jsonl'), prompt: 'Read the dock code',
    })] })
    expect(f.leases.assertValid).not.toHaveBeenCalled()
    expect(f.runner).not.toHaveBeenCalled()
  })

  it('leaves the prompt and result out of a finished agent the caller already holds', async () => {
    const f = fixture()
    writeFileSync(join(f.transcriptDir, 'journal.jsonl'), [
      { type: 'started', agentId: 'a1', label: 'read:dock', phase: 'Read' },
      { type: 'result', agentId: 'a1', result: 'a long report' },
    ].map((line) => JSON.stringify(line)).join('\n'))
    const full = await f.rpc('session.workflowAgents', { transcriptDir: f.transcriptDir }) as { result: Array<Record<string, unknown>> }
    expect(full.result[0]).toMatchObject({ state: 'completed', result: 'a long report', prompt: 'Read the dock code' })
    const again = await f.rpc('session.workflowAgents', { transcriptDir: f.transcriptDir, have: ['a1'] }) as { result: Array<Record<string, unknown>> }
    expect(again.result).toEqual([{
      agentId: 'a1', jsonlPath: join(f.transcriptDir, 'agent-a1.jsonl'), label: 'read:dock', phase: 'Read',
      state: 'completed', toolCount: 0, bodyOmitted: true,
    }])
  })

  it('sends a running agent whole even when the caller names it', async () => {
    const f = fixture()
    const answer = await f.rpc('session.workflowAgents', { transcriptDir: f.transcriptDir, have: ['a1'] }) as { result: Array<Record<string, unknown>> }
    expect(answer.result[0]).toMatchObject({ state: 'running', prompt: 'Read the dock code' })
    expect(answer.result[0]).not.toHaveProperty('bodyOmitted')
  })

  it('still answers after the session is closed', async () => {
    const f = fixture()
    await f.runtime.close(f.sessionId)
    const answer = await f.rpc('session.workflowAgents', { transcriptDir: f.transcriptDir }) as { result: unknown[] }
    expect(answer.result).toHaveLength(1)
  })

  it('refuses a transcript directory outside the agent transcript roots', async () => {
    const f = fixture()
    const outside = join(f.project, 'wf')
    mkdirSync(outside)
    writeFileSync(join(outside, 'agent-x.jsonl'), '{}\n')
    expect(await f.rpc('session.workflowAgents', { transcriptDir: outside })).toEqual({ result: [] })
  })

  it('reads a script from the session transcript or a workflows directory only', async () => {
    const f = fixture()
    expect(await f.rpc('session.workflowScript', { path: f.scriptPath }))
      .toEqual({ result: 'export const meta = { name: "demo" }\n' })
    expect(await f.rpc('session.workflowScript', { path: join(f.project, '.claude', 'workflows', 'saved.js') }))
      .toEqual({ result: 'export const meta = { name: "saved" }\n' })
    expect(await f.rpc('session.workflowScript', { path: join(f.project, 'secret.js') })).toEqual({ result: null })
    expect(await f.rpc('session.workflowScript', { path: join(f.project, '.claude', 'workflows', '..', '..', 'secret.js') }))
      .toEqual({ result: null })
  })

  it('needs the session read scope', async () => {
    const f = fixture(['workspace:read'])
    const answer = await f.rpc('session.workflowAgents', { transcriptDir: f.transcriptDir }) as { error?: { code: string } }
    expect(answer.error?.code).toBe('forbidden')
  })
})
