import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ROSTER_KEY_FILE_WARNING } from '@superone/runtime/mesh'
import { runMeshCommand } from './mesh-command'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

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

  it('lists the left mesh as a profile and switches back to it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'superone-mesh-profiles-'))
    dirs.push(home)
    const created = await run(['create', '--home', home, '--name', 'lab'])
    const left = await run(['leave', '--home', home])
    expect(left).toMatchObject({ inMesh: false, profiles: [{ meshId: created.meshId }] })
    expect(await run(['profiles', '--home', home])).toMatchObject({ profiles: [{ meshId: created.meshId, ownerName: 'lab' }] })
    expect(await run(['switch', '--home', home, '--mesh-id', String(created.meshId)])).toMatchObject({ inMesh: true, meshId: created.meshId })
    expect(await run(['forget', '--home', home])).toMatchObject({ ok: false, message: 'forget needs --mesh-id' })
    process.exitCode = 0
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
