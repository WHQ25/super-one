/**
 * Packaged Electron main does not get `NODE_ENV` replaced, so it is
 * undefined. `!== 'production'` is then true and dev-only work runs in the
 * installed app. `60a4dff32` crashed sessions that way: raw session logging
 * wrote into an unwritable cwd. Compare with `=== 'development'` so an unset
 * value stays off.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const REPO = fileURLToPath(new URL('../../..', import.meta.url))
const THIS_FILE = 'packages/shared/src/node-env-check.test.ts'
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'out',
  'coverage',
  '.git',
  '.next',
  'storybook-static',
  'android',
  'ios',
  '.expo',
  'build',
  '.turbo',
])

const UNSET_IS_DEV = /NODE_ENV\s*!==?\s*['"]production['"]/

/**
 * `NODE_ENV !== 'production'` treats an unset value as development.
 * The message names the comparison to use instead.
 */
export function nodeEnvViolations(source: string, file: string): string[] {
  if (!UNSET_IS_DEV.test(source)) return []
  return [
    `${file}: NODE_ENV is undefined in packaged Electron main. Use === 'development' so an unset value stays off (60a4dff32).`,
  ]
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : sourceFiles(path)
    return /\.(?:[cm]?[jt]sx?)$/.test(entry.name) ? [path] : []
  })
}

it('rejects the raw-log check that ran in packaged Electron', () => {
  const historical = "const RAW_LOG = process.env.NODE_ENV !== 'production' ? join(process.cwd(), 'raw-session.log') : null"
  expect(nodeEnvViolations(historical, 'claude-query.ts')[0]).toContain("=== 'development'")
  expect(nodeEnvViolations("if (process.env.NODE_ENV === 'development') {}", 'ok.ts')).toEqual([])
})

it('does not treat an unset NODE_ENV as development', () => {
  const offenders = sourceFiles(REPO).flatMap((path) => {
    const file = relative(REPO, path)
    if (file === THIS_FILE) return []
    return nodeEnvViolations(readFileSync(path, 'utf8'), file)
  })
  expect(offenders).toEqual([])
})
