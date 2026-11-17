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
