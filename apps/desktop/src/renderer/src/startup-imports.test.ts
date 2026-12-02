/**
 * A single static import chain from `main.tsx` puts a library in the renderer
 * entry chunk and defeats every lazy boundary elsewhere. This walks the static
 * value imports from `main.tsx` through the renderer and workspace packages
 * (`import type` and `import()` are free) and fails if the graph reaches a
 * library that must load at its use site. See docs/agent-reference/performance.md.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const RENDERER = dirname(fileURLToPath(import.meta.url))
const REPO = fileURLToPath(new URL('../../../../../', import.meta.url))
const ENTRY = join(RENDERER, 'main.tsx')

/** Package prefixes kept out of the startup graph. */
const LAZY_ONLY = ['@xterm/']

/** Static `import … from`, side-effect `import '…'` and `export … from`; `type`-only forms are skipped below. */
const STATIC_IMPORT = /^[ \t]*(?:import|export)\s+(?:(type)\s+)?(?:([^'"`;]*?)\s+from\s+)?['"]([^'"]+)['"]/gm
const SOURCE_EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js']

type ExportTarget = string | { import?: ExportTarget; browser?: ExportTarget; default?: ExportTarget } | null

const workspacePackages = new Map(
  readdirSync(join(REPO, 'packages')).flatMap((dir) => {
    const manifest = join(REPO, 'packages', dir, 'package.json')
    if (!existsSync(manifest)) return []
    const { name, exports } = JSON.parse(readFileSync(manifest, 'utf8')) as { name: string; exports?: Record<string, ExportTarget> }
    return [[name, { root: join(REPO, 'packages', dir), exports: exports ?? {} }] as const]
  }),
)

function pickTarget(target: ExportTarget | undefined): string | undefined {
  if (target == null || typeof target === 'string') return target ?? undefined
  return pickTarget(target.browser ?? target.import ?? target.default)
}

function resolveWorkspace(specifier: string): string | undefined {
  const name = specifier.split('/').slice(0, 2).join('/')
  const pkg = workspacePackages.get(name)
  if (!pkg) return undefined
  const subpath = `.${specifier.slice(name.length)}`
  for (const [key, target] of Object.entries(pkg.exports)) {
    const star = key.indexOf('*')
    const path = pickTarget(target)
    if (!path) continue
    if (star < 0 && key === subpath) return join(pkg.root, path)
    if (star >= 0 && subpath.startsWith(key.slice(0, star)) && subpath.endsWith(key.slice(star + 1))) {
      return join(pkg.root, path.replace('*', subpath.slice(star, subpath.length - (key.length - star - 1))))
    }
  }
  return undefined
}

function resolveFile(base: string): string | undefined {
  for (const extension of SOURCE_EXTENSIONS) {
    const candidate = base + extension
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return undefined
}

/** The source file a specifier names, or undefined for a third-party package. */
function resolve(specifier: string, importer: string): string | undefined {
  if (specifier.startsWith('.')) return resolveFile(join(dirname(importer), specifier))
  if (specifier.startsWith('@/')) return resolveFile(join(RENDERER, specifier.slice(2)))
  const workspaceFile = resolveWorkspace(specifier)
  return workspaceFile && resolveFile(workspaceFile)
}

function staticValueImports(path: string): string[] {
  return [...readFileSync(path, 'utf8').matchAll(STATIC_IMPORT)]
    .filter(([, typeKeyword, clause]) => !typeKeyword && !(clause && /^\{(?:\s*type\s+[^,}]+,?)+\s*\}$/.test(clause.trim())))
    .map(([, , , specifier]) => specifier!)
}

/** Every third-party specifier reachable from `entry`, mapped to one importer chain that reaches it. */
function startupPackages(entry: string): Map<string, string[]> {
  const chains = new Map<string, string[]>([[entry, [entry]]])
  const packages = new Map<string, string[]>()
  const queue = [entry]
  for (let path = queue.shift(); path; path = queue.shift()) {
    const chain = chains.get(path)!
    for (const specifier of staticValueImports(path)) {
      const file = /\.[cm]?[jt]sx?$/.test(path) ? resolve(specifier, path) : undefined
      if (file && /\.[cm]?[jt]sx?$/.test(file) && !file.endsWith('.d.ts')) {
        if (!chains.has(file)) {
          chains.set(file, [...chain, file])
          queue.push(file)
        }
      } else if (!file && !specifier.startsWith('.') && !packages.has(specifier)) {
        packages.set(specifier, chain)
      }
    }
  }
  return packages
}

it('keeps lazy-only libraries out of the renderer startup graph', () => {
  const packages = startupPackages(ENTRY)
  expect(packages.has('react'), 'the walk should reach the app').toBe(true)
  const offenders = new Set(
    [...packages]
      .filter(([specifier]) => LAZY_ONLY.some((prefix) => specifier.startsWith(prefix)))
      .map(([, chain]) => chain.map((file) => relative(REPO, file)).join(' -> ')),
  )
  expect([...offenders], 'Load these libraries behind React.lazy or import() at their use site.').toEqual([])
})
