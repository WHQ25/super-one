import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const dirs = vi.hoisted(() => {
  const root = `${process.env.TMPDIR || '/tmp'}/miniapp-expose-${process.pid}`
  return {
    root,
    project: `${root}/project`,
    userApp: `${root}/apps/demo`,
    outside: `${root}/secrets`,
  }
})

const { rememberMiniAppBasePath } = await import('./desktop-miniapp-runtime')
const { isPathExposableByApp } = await import('./miniapp-path-exposure')

beforeAll(() => {
  for (const dir of [dirs.project, dirs.userApp, dirs.outside]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(dirs.project, 'report.csv'), 'a,b')
  writeFileSync(join(dirs.userApp, 'bundle.js'), '//')
  writeFileSync(join(dirs.outside, 'id_rsa'), 'KEY')
  rememberMiniAppBasePath('demo', dirs.userApp)
})

describe('paths a mini-app WebView may hand to the OS', () => {
  it('allows a file inside the open project', () => {
    expect(isPathExposableByApp(dirs.project, 'demo', join(dirs.project, 'report.csv'))).toBe(true)
  })

  it('allows a file inside the app directory', () => {
    expect(isPathExposableByApp(dirs.project, 'demo', join(dirs.userApp, 'bundle.js'))).toBe(true)
  })

  it('rejects a file outside both', () => {
    expect(isPathExposableByApp(dirs.project, 'demo', join(dirs.outside, 'id_rsa'))).toBe(false)
  })

  it('rejects an escape through ..', () => {
    expect(isPathExposableByApp(dirs.project, 'demo', join(dirs.project, '..', 'secrets', 'id_rsa'))).toBe(false)
  })

  it('rejects relative and non-string paths', () => {
    expect(isPathExposableByApp(dirs.project, 'demo', 'report.csv')).toBe(false)
    expect(isPathExposableByApp(dirs.project, 'demo', 123 as unknown as string)).toBe(false)
  })

  it('still scopes to the app when no project is open', () => {
    expect(isPathExposableByApp('', 'demo', join(dirs.userApp, 'bundle.js'))).toBe(true)
    expect(isPathExposableByApp('', 'demo', join(dirs.project, 'report.csv'))).toBe(false)
  })
})
