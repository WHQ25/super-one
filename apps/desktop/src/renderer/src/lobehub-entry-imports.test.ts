/**
 * `@lobehub/icons`, `@lobehub/ui` and every brand's own index
 * (`@lobehub/icons/es/Claude`) import each other: one value import from any of
 * them loads about 3,400 modules. Vitest inlines these packages, so each test
 * file that reaches such an import transforms and evaluates all of them.
 *
 * Import a single mark instead: `@lobehub/icons/es/<Brand>/components/<Part>`.
 * `import type` is free. See docs/agent-reference/testing.md.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url))
const ROOTS = ['apps/desktop/src/renderer/src', 'packages/ui/src', 'packages/chat-view/src']

/** `ModelIcon` resolves a model id against every brand, so it needs the full set. */
const NEEDS_EVERY_BRAND = new Set([
  'apps/desktop/src/renderer/src/components/settings/providers/ModelGlyph.tsx',
  'apps/desktop/src/renderer/src/components/settings/providers/ModelMappingField.tsx',
])

const VALUE_IMPORT = /^import\s+(?!type\b)[^'"]*?from\s+['"](@lobehub\/(?:icons|ui)[^'"]*)['"]/gm
const SINGLE_MARK = /^@lobehub\/icons\/es\/[^/]+\/components\/[^/]+$/

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(entry.name) && !/\.(test|stories)\.tsx?$/.test(entry.name) ? [path] : []
  })
}

it('imports lobehub marks one at a time', () => {
  const offenders = ROOTS.flatMap((root) => sourceFiles(join(REPO, root))).flatMap((path) => {
    const file = relative(REPO, path)
    if (NEEDS_EVERY_BRAND.has(file)) return []
    return [...readFileSync(path, 'utf8').matchAll(VALUE_IMPORT)]
      .map((match) => match[1]!)
      .filter((specifier) => !SINGLE_MARK.test(specifier))
      .map((specifier) => `${file}: ${specifier}`)
  })
  expect(offenders).toEqual([])
})
