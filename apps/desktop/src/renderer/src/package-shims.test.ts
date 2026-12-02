/**
 * Desktop code imports workspace packages by their `@superone/<package>` specifier.
 * A desktop file whose only content is a re-export of a package module hides where
 * the code lives, and tests that mock it stop covering the package's other importers.
 * Import the package module at the use site instead.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url))
const ROOT = 'apps/desktop/src'

const ALLOWED = new Map([
  // Moves with `@superone/shared/attachment-*` to `@superone/runtime` in its own change.
  ['apps/desktop/src/main/agent/attachment-store.ts', 'attachment modules are moving packages'],
  // Renames the Claude MCP config API to the desktop names; about twenty tests mock it.
  ['apps/desktop/src/main/mcp-config-service.ts', 'renaming facade and test seam'],
])

const COMMENTS = /\/\*[\s\S]*?\*\/|\/\/.*$/gm
const RE_EXPORT = /export\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]\s*;?/g

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.[cm]?[jt]sx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : []
  })
}

function isPackageShim(path: string): boolean {
  const code = readFileSync(path, 'utf8').replace(COMMENTS, '')
  const specifiers = [...code.matchAll(RE_EXPORT)].map((match) => match[1]!)
  return (
    specifiers.length > 0 &&
    code.replace(RE_EXPORT, '').trim() === '' &&
    specifiers.every((specifier) => specifier.startsWith('@superone/'))
  )
}

it('has no desktop files that only re-export a workspace package', () => {
  const shims = sourceFiles(join(REPO, ROOT))
    .filter(isPackageShim)
    .map((path) => relative(REPO, path))
  expect(shims.filter((file) => !ALLOWED.has(file))).toEqual([])
  expect([...ALLOWED.keys()].filter((file) => !shims.includes(file))).toEqual([])
})
