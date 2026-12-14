import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Repository conventions enforced as tests instead of always-loaded agent instructions.
 * Each failure message states the rule and the fix.
 */

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))
// Generated trees are not source. Storybook's gitignored static bundle is one
// of them; its hashed `*.stories-*.js` files are not story source.
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-terminal',
  'build',
  'out',
  'coverage',
  '.git',
  '.expo',
  '.next',
  'storybook-static',
  'playwright-report',
  'test-results',
  '__snapshots__',
  'fixtures',
])
const SOURCE = /\.[cm]?[jt]sx?$/
const TEST_OR_STORY = /\.(test|spec|stories|test-fixtures|story-fixtures)\.[cm]?[jt]sx?$/

function walk(dir: string, ext: RegExp): string[] {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  return entries.flatMap((entry) => {
    if (SKIP_DIRS.has(entry.name)) return []
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return walk(full, ext)
    return ext.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : []
  })
}

/** Files under each root; a root that yields nothing fails so a moved directory cannot pass vacuously. */
function collect(roots: string[], { ext = SOURCE, production = true } = {}): string[] {
  return roots.flatMap((root) => {
    const files = walk(join(REPO, root), ext).filter((f) => !production || !TEST_OR_STORY.test(f))
    expect(files.length, `no files under ${root}; update the invariant's path`).toBeGreaterThan(0)
    return files
  })
}

function rel(path: string): string {
  return relative(REPO, path).split('\\').join('/')
}

/** Removes template literals so code samples rendered as text are not treated as code. */
function withoutTemplateLiterals(text: string): string {
  return text.replace(/`(?:\\[\s\S]|[^`\\])*`/g, '``')
}

const IMPORT_RE = /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|(?:import|require)\(\s*['"]([^'"]+)['"]\s*\)/g

function findImports(files: string[], predicate: (specifier: string, file: string) => boolean): string[] {
  const hits: string[] = []
  for (const file of files) {
    for (const match of withoutTemplateLiterals(readFileSync(file, 'utf8')).matchAll(IMPORT_RE)) {
      const spec = (match[1] ?? match[2])!
      if (predicate(spec, file)) hits.push(`${rel(file)}: ${spec}`)
    }
  }
  return hits
}

function filesMatching(files: string[], pattern: RegExp, prepare = (text: string) => text): string[] {
  return files.filter((file) => pattern.test(prepare(readFileSync(file, 'utf8')))).map(rel)
}

describe('repo invariants', () => {
  it('imports other workspaces through @superone/* exports', () => {
    const files = collect(['apps', 'packages']).filter((f) => f.includes('/src/'))
    const hits = findImports(files, (spec, file) => {
      if (!spec.startsWith('.')) return false
      const workspace = rel(file).split('/').slice(0, 2).join('/')
      return !`${rel(resolve(dirname(file), spec))}/`.startsWith(`${workspace}/`)
    })
    expect(hits, 'use the @superone/<package> export instead of a relative path into another workspace').toEqual([])
  })

  it('keeps the @/ alias inside the desktop renderer', () => {
    const files = collect(['packages', 'apps/desktop/src/main', 'apps/desktop/src/preload'])
    const hits = findImports(files, (spec) => spec.startsWith('@/'))
    expect(hits, '@/ resolves only in apps/desktop/src/renderer; use relative or @superone/* imports').toEqual([])
  })

  it('keeps electron out of the desktop renderer', () => {
    const files = collect(['apps/desktop/src/renderer/src'], { production: false })
    const hits = findImports(files, (spec) => spec === 'electron' || spec.startsWith('electron/'))
    expect(hits, 'Electron APIs stay in main/preload; reach them from the renderer through IPC').toEqual([])
  })

  it('keeps node-only @superone/shared modules out of mobile', () => {
    const hits = findImports(
      collect(['apps/mobile/src']),
      (spec) => spec === '@superone/shared/terminal-command-rules' || spec.startsWith('@superone/shared/testing'),
    )
    expect(hits, 'Metro cannot bundle node-only shared modules; use Metro-safe leaf modules or native ports').toEqual([])
  })

  it('renders video compositions deterministically', () => {
    const hits = filesMatching(
      collect(['apps/video/src', 'packages/video-compositions/src']),
      /\b(?:Math\.random|Date\.now|performance\.now)\s*\(|\bnew\s+Date\s*\(\s*\)/,
      withoutTemplateLiterals,
    )
    expect(hits, 'seed randomness from stable props or ids; do not read the clock in a composition').toEqual([])
  })

  it('never cites docs/proposals or docs/plans in source comments', () => {
    const commentRe = /\/\*[\s\S]*?\*\/|\/\/.*$/gm
    const hits = collect(['apps', 'packages', 'scripts'])
      .filter((file) => (readFileSync(file, 'utf8').match(commentRe) ?? []).some((c) => /docs\/(?:proposals|plans)\//.test(c)))
      .map(rel)
    expect(hits, 'plans and proposals are deleted when work lands; cite the long-term doc instead').toEqual([])
  })

  it('calls setRequestLocale in every localized web page', () => {
    const missing = collect(['apps/web/app/[locale]'], { ext: /^page\.tsx$/ })
      .filter((file) => !readFileSync(file, 'utf8').includes('setRequestLocale('))
      .map(rel)
    expect(missing, 'call setRequestLocale(locale) after awaiting params to keep the page static').toEqual([])
  })

  it('keeps the web brand hue off html, body, and documentElement', () => {
    const hits = filesMatching(
      collect(['apps/web/app', 'apps/web/components', 'apps/web/lib'], { production: false }),
      /document\.(?:documentElement|body)\b[^\n;]*hue|hue[^\n;]*document\.(?:documentElement|body)\b/i,
    )
    expect(hits, 'the hue applies only inside BrandedSurface; page chrome stays neutral').toEqual([])
  })

  it('spells macOS and SuperOne correctly in shared i18n', () => {
    const files = collect(['packages/shared/src/i18n'])
    const hits = filesMatching(files, /['"`][^'"`\n]*\b(?:MacOS|Superone)\b[^'"`\n]*['"`]/)
    expect(hits, 'write macOS and SuperOne').toEqual([])
  })
})
