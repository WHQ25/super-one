import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMesh, createPersonalMesh, readPersonalMeshSettings, ROSTER_KEY_FILE_WARNING } from '@superone/runtime/mesh'
import { runMeshCommand } from './mesh-command'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

async function run(args: string[]): Promise<Record<string, unknown>> {
  const lines: string[] = []
  const spy = vi.spyOn(console, 'log').mockImplementation((line?: unknown) => { lines.push(String(line)) })
  try {
    await runMeshCommand(args)
  } finally {
    spy.mockRestore()
  }
  return JSON.parse(lines[0] ?? '{}') as Record<string, unknown>
}

describe('superone mesh join', () => {
  it('asks for the pairing room and the six-digit code', async () => {
    const home = mkdtempSync(join(tmpdir(), 'superone-mesh-join-'))
    dirs.push(home)
    const lines: string[] = []
    const spy = vi.spyOn(console, 'log').mockImplementation((line?: unknown) => { lines.push(String(line)) })
    await runMeshCommand(['join', '--home', home])
    spy.mockRestore()
    const printed = JSON.parse(lines[0] ?? '{}') as { message?: string; warning?: string; inMesh?: boolean }
    expect(printed.inMesh).toBe(false)
    expect(printed.message).toMatch(/pairing room/)
    expect(printed.message).toMatch(/six-digit/)
    expect(printed.message).not.toMatch(/Until a roster document is offered/)
    expect(printed.warning).toBe(ROSTER_KEY_FILE_WARNING)
  })
})

describe('superone mesh profiles', () => {
  it('lists the left mesh as a profile and switches back to it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'superone-mesh-profiles-'))
    dirs.push(home)
    const created = createMesh(home, { name: 'lab' })
    const left = await run(['leave', '--home', home])
    expect(left).toMatchObject({ inMesh: false, profiles: [{ meshId: created.meshId }] })
    expect(await run(['profiles', '--home', home])).toMatchObject({ profiles: [{ meshId: created.meshId, ownerName: 'lab' }] })
    expect(await run(['switch', '--home', home, '--mesh-id', String(created.meshId)])).toMatchObject({ inMesh: true, meshId: created.meshId })
    expect(await run(['forget', '--home', home])).toMatchObject({ ok: false, message: 'forget needs --mesh-id' })
    process.exitCode = 0
  })
})

describe('superone mesh with personal meshes', () => {
  it('creates none, lists every mesh, and sets the worker role and presence of one by id', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-mesh-personal-'))
    dirs.push(dir)
    expect(await run(['create', '--home', dir])).toMatchObject({ ok: false, message: expect.stringContaining('SuperOne app') })
    process.exitCode = 0
    const { home, status } = createPersonalMesh(dir, { meshName: 'Home' })
    const meshId = status.meshId!
    expect(await run(['status', '--home', dir])).toMatchObject({ inMesh: false, meshes: [{ meshId, type: 'personal', name: 'Home', left: false }] })
    expect(await run(['worker', 'off', '--home', dir, '--mesh-id', meshId])).toEqual({ meshId, worker: false })
    expect(readPersonalMeshSettings(home)).toMatchObject({ worker: false, left: false })
    expect(await run(['leave', '--home', dir, '--mesh-id', meshId])).toMatchObject({ meshes: [{ meshId, left: true }] })
    expect(await run(['switch', '--home', dir, '--mesh-id', meshId])).toMatchObject({ meshes: [{ meshId, left: false }] })
    expect(await run(['limits', '--home', dir, '--mesh-id', meshId, '--disable', 'browser'])).toMatchObject({ disabledCapabilities: ['browser'] })
    expect(await run(['limits', '--home', dir])).toMatchObject({ disabledCapabilities: [] })
    expect(await run(['forget', '--home', dir, '--mesh-id', meshId])).toEqual({ meshes: [] })
  })

  it('never takes an unknown id for the managed mesh', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-mesh-unknown-'))
    dirs.push(dir)
    const { meshId } = createMesh(dir, { name: 'lab' })
    const unknown = 'ab'.repeat(32)
    for (const args of [['leave'], ['status'], ['worker', 'on'], ['limits', '--disable', 'agent']]) {
      expect(await run([...args, '--home', dir, '--mesh-id', unknown])).toMatchObject({ ok: false, message: '--mesh-id names no mesh of this machine' })
    }
    expect(await run(['leave', '--home', dir, '--mesh-id'])).toMatchObject({ ok: false })
    process.exitCode = 0
    expect(await run(['status', '--home', dir, '--mesh-id', meshId!])).toMatchObject({ inMesh: true, meshId })
  })
})

describe('superone mesh limits', () => {
  it('switches capabilities off and blocks one member locally', async () => {
    const home = mkdtempSync(join(tmpdir(), 'superone-mesh-limits-'))
    dirs.push(home)
    const key = 'ab'.repeat(32)
    const lines: string[] = []
    const spy = vi.spyOn(console, 'log').mockImplementation((line?: unknown) => { lines.push(String(line)) })
    await runMeshCommand(['limits', '--home', home, '--disable', 'computer,bogus', '--member', key, '--block', 'access'])
    spy.mockRestore()
    expect(JSON.parse(lines[0] ?? '{}')).toEqual({ disabledCapabilities: ['computer'], memberBlocks: { [key]: ['access'] } })
  })
})
