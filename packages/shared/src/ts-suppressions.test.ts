/**
 * `@ts-ignore` stays silent after the error is gone, so a later type
 * mismatch on the same line is invisible. The preload bridge had eight of
 * them on `window.* =` assignments that the Window augmentation already
 * describes. Declare the type. `@ts-expect-error` is the escape hatch, and
 * it needs a reason because it fails the build once the error disappears.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const REPO = fileURLToPath(new URL('../../..', import.meta.url))
const THIS_FILE = 'packages/shared/src/ts-suppressions.test.ts'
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

const IGNORE = /@ts-ignore\b|@ts-nocheck\b/
const BARE_EXPECT_ERROR = /@ts-expect-error\s*(?:\*\/)?\s*$/

/**
 * Suppression comments that hide a type error instead of naming it.
 * The message says to declare the type, or to use `@ts-expect-error` with a reason.
 */
export function tsSuppressionViolations(source: string, file: string): string[] {
  const hits: string[] = []
  const lines = source.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (IGNORE.test(line) || BARE_EXPECT_ERROR.test(line)) {
      hits.push(
        `${file}:${i + 1}: declare the type. @ts-ignore stays silent after the error is fixed; @ts-expect-error needs a reason and fails when the error goes away.`,
      )
    }
  }
  return hits
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : sourceFiles(path)
    return /\.(?:[cm]?[jt]sx?)$/.test(entry.name) ? [path] : []
  })
}

it('rejects the preload window assignments that hid behind @ts-ignore', () => {
  const historical = '  // @ts-ignore\n  window.electron = electronAPI'
  expect(tsSuppressionViolations(historical, 'preload/index.ts')[0]).toContain('declare the type')
  expect(tsSuppressionViolations('// @ts-expect-error simulate Hermes', 'ok.ts')).toEqual([])
  expect(tsSuppressionViolations('// @ts-expect-error', 'bare.ts')).toHaveLength(1)
})

it('does not hide type errors with @ts-ignore', () => {
  const offenders = sourceFiles(REPO).flatMap((path) => {
    const file = relative(REPO, path)
    if (file === THIS_FILE) return []
    return tsSuppressionViolations(readFileSync(path, 'utf8'), file)
  })
  expect(offenders).toEqual([])
})
