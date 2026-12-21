import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { generateSuperoneDtsMock, resolveSharedDtsDirMock } = vi.hoisted(() => ({
  generateSuperoneDtsMock: vi.fn((_dir?: string) => 'declare const updated: true\n'),
  resolveSharedDtsDirMock: vi.fn((): string | undefined => '/bundled/miniapp-dts'),
}))

vi.mock('@superone/runtime/miniapp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@superone/runtime/miniapp')>()
  return {
    ...actual,
    generateSuperoneDts: generateSuperoneDtsMock,
  }
})

vi.mock('../node-host/desktop-miniapps', () => ({
  resolveDesktopMiniAppSharedDtsDir: resolveSharedDtsDirMock,
}))

vi.mock('../logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

import { executeBuiltInSuperoneTool } from './superone-mcp-builtins'

describe('miniapp_dev_update_types', () => {
  let appDir: string

  beforeEach(() => {
    appDir = mkdtempSync(join(tmpdir(), 'superone-update-types-'))
    generateSuperoneDtsMock.mockClear()
    resolveSharedDtsDirMock.mockClear()
  })

  afterEach(() => {
    rmSync(appDir, { recursive: true, force: true })
  })

  it('passes resolveDesktopMiniAppSharedDtsDir to generateSuperoneDts', async () => {
    const srcDir = join(appDir, 'src')
    mkdirSync(srcDir, { recursive: true })
    const dtsPath = join(srcDir, 'superone.d.ts')
    writeFileSync(dtsPath, 'old', 'utf-8')

    const result = await executeBuiltInSuperoneTool(
      'miniapp_dev_update_types',
      { appDir },
      {
        sessionId: 's1',
        sessionHost: null,
        notifyDevAppReady: vi.fn(),
        applyAppSettings: vi.fn(),
      },
    )

    expect(resolveSharedDtsDirMock).toHaveBeenCalledTimes(1)
    expect(generateSuperoneDtsMock).toHaveBeenCalledWith('/bundled/miniapp-dts')
    expect(readFileSync(dtsPath, 'utf-8')).toBe('declare const updated: true\n')
    expect(JSON.parse(result.content[0].text)).toEqual({ status: 'updated', path: dtsPath })
  })
})
