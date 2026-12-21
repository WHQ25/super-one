#!/usr/bin/env node
/**
 * Build a publishable npm package for `@super-one/cli`.
 *
 * Monorepo workspace packages (`@superone/*`) are bundled into one ESM file so
 * the published package has no `workspace:*` dependencies. Native addons and
 * the Claude / Cursor Agent SDKs stay external and are installed by npm on the host.
 *
 * Output: apps/cli/dist/npm/  (ready for `npm publish`)
 *
 * Usage:
 *   bun run pack:npm
 *   bun run pack:npm -- --version 0.49.5-alpha.1
 *   bun run pack:npm -- --publish --tag alpha
 *   bun run pack:npm -- --dry-run   # npm pack only
 *   bun run pack:npm -- --variant dev --out dist/npm-dev --dry-run   # dev desktop deploys
 */

import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  chmodSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import {
  MIN_CLI_NODE_VERSION,
  cliNodeEngineRange,
  cliNodeEsbuildTarget,
} from '@superone/shared/environment'
import type { NodeChannel } from '@superone/shared/environment/client-view'
import { channelFromVersion } from '@superone/shared/update-channels'

const CLI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = resolve(CLI_ROOT, '../..')
const OUT_DIR = join(CLI_ROOT, 'dist', 'npm')

/** Public product name (design §15.1). Workspace stays `@superone/cli`. */
export const PUBLIC_CLI_PACKAGE = '@super-one/cli'
export const PUBLIC_CLI_BIN = 'superone'

/**
 * The published package installs the Agent SDKs from npm, so their versions must
 * be the ones the bundled harness packages were compiled against — read them
 * from those packages rather than pinning a second copy here.
 */
function workspaceDependencyVersion(pkgDir: string, dependency: string): string {
  const pkgPath = join(REPO_ROOT, 'packages', pkgDir, 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
    dependencies?: Record<string, string>
    peerDependencies?: Record<string, string>
  }
  const version = pkg.dependencies?.[dependency] ?? pkg.peerDependencies?.[dependency]
  if (!version || !/^\d/.test(version)) {
    throw new Error(`packages/${pkgDir}/package.json must pin ${dependency} to an exact version (got ${version ?? 'nothing'})`)
  }
  return version
}

const CLAUDE_SDK_VERSION = workspaceDependencyVersion('claude', '@anthropic-ai/claude-agent-sdk')
const CURSOR_SDK_VERSION = workspaceDependencyVersion('cursor', '@cursor/sdk')

const OPTIONAL_CLAUDE_PLATFORMS = [
  `@anthropic-ai/claude-agent-sdk-darwin-arm64`,
  `@anthropic-ai/claude-agent-sdk-darwin-x64`,
  `@anthropic-ai/claude-agent-sdk-linux-x64`,
  `@anthropic-ai/claude-agent-sdk-linux-arm64`,
  `@anthropic-ai/claude-agent-sdk-linux-x64-musl`,
  `@anthropic-ai/claude-agent-sdk-linux-arm64-musl`,
  `@anthropic-ai/claude-agent-sdk-win32-x64`,
  `@anthropic-ai/claude-agent-sdk-win32-arm64`,
] as const

const OPTIONAL_CURSOR_PLATFORMS = [
  `@cursor/sdk-darwin-arm64`,
  `@cursor/sdk-darwin-x64`,
  `@cursor/sdk-linux-arm64`,
  `@cursor/sdk-linux-x64`,
  `@cursor/sdk-win32-x64`,
] as const

function readRootVersion(): string {
  const raw = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
    version?: string
  }
  if (!raw.version?.trim()) throw new Error('root package.json missing version')
  return raw.version.trim()
}

function distTagForVersion(version: string): 'alpha' | 'beta' | 'latest' {
  if (/-alpha(\.|$)/i.test(version) || version.includes('-alpha')) return 'alpha'
  if (/-beta(\.|$)/i.test(version) || version.includes('-beta')) return 'beta'
  if (/-rc(\.|$)/i.test(version)) return 'latest' // treat rc as latest-track pin if ever used
  return 'latest'
}

function assertSafePublishVersion(version: string, tag: string): void {
  const isPre =
    /-(alpha|beta|rc)(\.|$)/i.test(version) ||
    version.includes('-alpha') ||
    version.includes('-beta')
  if (isPre && tag === 'latest') {
    throw new Error(
      `refusing to publish pre-release ${version} with dist-tag "latest" (design §15.4)`,
    )
  }
}

export function buildPublishPackageJson(version: string): Record<string, unknown> {
  const optionalDependencies: Record<string, string> = {}
  for (const name of OPTIONAL_CLAUDE_PLATFORMS) {
    optionalDependencies[name] = CLAUDE_SDK_VERSION
  }
  for (const name of OPTIONAL_CURSOR_PLATFORMS) {
    optionalDependencies[name] = CURSOR_SDK_VERSION
  }

  return {
    name: PUBLIC_CLI_PACKAGE,
    version,
    description: 'SuperOne headless node CLI — remote execution environment (RPC, workspaces, sessions).',
    type: 'module',
    license: 'BUSL-1.1',
    bin: {
      // npm cleans names that look like extensions; keep bare command name.
      [PUBLIC_CLI_BIN]: 'bin/superone.mjs',
    },
    files: ['bin', 'lib', 'README.md', 'MANIFEST.json'],
    engines: {
      node: cliNodeEngineRange(),
    },
    publishConfig: {
      access: 'public',
    },
    repository: {
      type: 'git',
      url: 'https://github.com/WHQ25/super-one.git',
      directory: 'apps/cli',
    },
    // Natives + Agent SDKs stay external so npm installs platform binaries.
    dependencies: {
      '@anthropic-ai/claude-agent-sdk': CLAUDE_SDK_VERSION,
      '@cursor/sdk': CURSOR_SDK_VERSION,
      'better-sqlite3': '^13.0.1',
      'node-pty': '^1.0.0',
      // Loaded with createRequire by the shared terminal screen, so esbuild does not bundle it.
      '@xterm/headless': '^6.0.0',
    },
    optionalDependencies,
  }
}

/** Published bin. Checks the full Node version before loading the bundled CLI. */
export function npmLauncherSource(): string {
  const [maj, min, pat] = MIN_CLI_NODE_VERSION.split('.').map((part) => Number(part))
  return `#!/usr/bin/env node
/**
 * ${PUBLIC_CLI_PACKAGE} bin — loads the bundled CLI.
 */
import { pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [major, minor, patch] = process.versions.node.split('.').map((part) => Number.parseInt(part, 10))
if (
  major < ${maj} ||
  (major === ${maj} && minor < ${min}) ||
  (major === ${maj} && minor === ${min} && patch < ${pat})
) {
  console.error('Node.js ${MIN_CLI_NODE_VERSION}+ required, found ' + process.version)
  process.exit(1)
}

const here = dirname(fileURLToPath(import.meta.url))
await import(pathToFileURL(join(here, '..', 'lib', 'cli.mjs')).href)
`
}

export interface PackNpmResult {
  outDir: string
  version: string
  packageName: string
  tarballPath?: string
}

export async function packNpm(options: {
  version?: string
  outDir?: string
  /**
   * Channel baked into the bundle; it picks the node's data root, port and
   * service name. Defaults to the version's prerelease tag. `dev` packages are
   * deployed by a dev desktop, marked private and never published.
   */
  variant?: NodeChannel
}): Promise<PackNpmResult> {
  const version = options.version?.trim() || readRootVersion()
  const variant = options.variant ?? channelFromVersion(version)
  const outDir = resolve(options.outDir || OUT_DIR)

  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(join(outDir, 'bin'), { recursive: true })
  mkdirSync(join(outDir, 'lib'), { recursive: true })

  const externalList = [
    'better-sqlite3',
    'node-pty',
    '@xterm/headless',
    '@anthropic-ai/claude-agent-sdk',
    ...OPTIONAL_CLAUDE_PLATFORMS,
    // Cursor SDK ships platform natives + prebundled chunks that esbuild cannot
    // rebundle (`.map` loaders, `bun:sqlite`, missing d.ts side files).
    '@cursor/sdk',
    ...OPTIONAL_CURSOR_PLATFORMS,
  ]

  await build({
    entryPoints: [join(CLI_ROOT, 'src/cli.ts')],
    outfile: join(outDir, 'lib/cli.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: cliNodeEsbuildTarget(),
    // Natives + Claude/Cursor Agent SDKs stay external (npm installs platform binaries).
    external: externalList,
    define: {
      __SUPERONE_CLI_VERSION__: JSON.stringify(version),
    },
    banner: {
      js: [
        `process.env.SUPERONE_VARIANT = ${JSON.stringify(variant)};`,
        // A dev version carries no prerelease tag; follow the dev desktop's alpha harness manifests.
        ...(variant === 'dev' ? ['process.env.SUPERONE_HARNESS_CHANNEL ??= "alpha";'] : []),
        "import { createRequire as __superoneCreateRequire } from 'node:module';",
        "import { fileURLToPath as __superoneFileURLToPath } from 'node:url';",
        "import { dirname as __superoneDirname } from 'node:path';",
        'const require = __superoneCreateRequire(import.meta.url);',
        'const __filename = __superoneFileURLToPath(import.meta.url);',
        'const __dirname = __superoneDirname(__filename);',
      ].join('\n'),
    },
    logLevel: 'warning',
  })

  await build({
    entryPoints: [join(CLI_ROOT, 'src/webhook-worker.ts')],
    outfile: join(outDir, 'lib/webhook-worker.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: cliNodeEsbuildTarget(),
    external: externalList,
    logLevel: 'warning',
  })

  await build({
    entryPoints: [join(REPO_ROOT, 'packages/runtime/src/miniapp/host-entry.ts')],
    outfile: join(outDir, 'lib/miniapp-host-entry.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: cliNodeEsbuildTarget(),
    external: externalList,
    logLevel: 'warning',
  })

  const dtsOutDir = join(outDir, 'lib/miniapp-dts')
  mkdirSync(dtsOutDir, { recursive: true })
  for (const fileName of [
    'miniapp-author-api.d.ts',
    'composer-api.d.ts',
    'miniapp-host-api.d.ts',
    'layout-session-api.d.ts',
  ]) {
    cpSync(join(REPO_ROOT, 'packages/shared/src', fileName), join(dtsOutDir, fileName))
  }

  const launcher = npmLauncherSource()
  const binPath = join(outDir, 'bin', 'superone.mjs')
  writeFileSync(binPath, launcher)
  chmodSync(binPath, 0o755)

  writeFileSync(
    join(outDir, 'package.json'),
    JSON.stringify({ ...buildPublishPackageJson(version), ...(variant === 'dev' ? { private: true } : {}) }, null, 2) + '\n',
  )

  writeFileSync(
    join(outDir, 'MANIFEST.json'),
    JSON.stringify(
      {
        name: PUBLIC_CLI_PACKAGE,
        version,
        kind: 'npm',
        variant,
        minNode: MIN_CLI_NODE_VERSION,
        minNodeMajor: Number(MIN_CLI_NODE_VERSION.split('.')[0]),
        builtAt: new Date().toISOString(),
      },
      null,
      2,
    ) + '\n',
  )

  const readmeSrc = join(CLI_ROOT, 'README.md')
  if (existsSync(readmeSrc)) {
    cpSync(readmeSrc, join(outDir, 'README.md'))
  } else {
    writeFileSync(
      join(outDir, 'README.md'),
      `# ${PUBLIC_CLI_PACKAGE}\n\nSuperOne headless node CLI.\n\n\`\`\`bash\nnpm install -g ${PUBLIC_CLI_PACKAGE}@${version}\nsuperone start\n\`\`\`\n`,
    )
  }

  return {
    outDir,
    version,
    packageName: PUBLIC_CLI_PACKAGE,
  }
}

function argValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined
}

function variantArg(value: string | undefined): NodeChannel | undefined {
  if (value === undefined) return undefined
  if (value !== 'stable' && value !== 'alpha' && value !== 'dev') {
    throw new Error(`unsupported variant ${value}; expected stable, alpha or dev`)
  }
  return value
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const version = argValue(args, '--version')
  const tagArg = argValue(args, '--tag')
  const doPublish = args.includes('--publish')
  const dryRun = args.includes('--dry-run')
  const variant = variantArg(argValue(args, '--variant'))
  // Published channels follow the version's dist-tag; an override could ship the wrong channel.
  if (variant && doPublish) throw new Error('--variant is for local packages and cannot be combined with --publish')
  const out = argValue(args, '--out')

  const result = await packNpm({ version, variant, outDir: out && resolve(CLI_ROOT, out) })
  const tag = tagArg || distTagForVersion(result.version)
  assertSafePublishVersion(result.version, tag)

  // Smoke: package is loadable enough that package.json parses.
  const pkg = JSON.parse(readFileSync(join(result.outDir, 'package.json'), 'utf8')) as {
    name: string
    version: string
  }
  if (pkg.name !== PUBLIC_CLI_PACKAGE) {
    throw new Error(`pack wrote wrong package name: ${pkg.name}`)
  }

  console.log(
    JSON.stringify(
      {
        outDir: result.outDir,
        name: result.packageName,
        version: result.version,
        distTag: tag,
        cliBytes: readFileSync(join(result.outDir, 'lib', 'cli.mjs')).length,
        sha256: createHash('sha256')
          .update(readFileSync(join(result.outDir, 'lib', 'cli.mjs')))
          .digest('hex'),
      },
      null,
      2,
    ),
  )

  if (dryRun) {
    const tgz = execFileSync('npm', ['pack', '--json'], {
      cwd: result.outDir,
      encoding: 'utf8',
    })
    console.log(tgz)
    return
  }

  if (doPublish) {
    execFileSync(
      'npm',
      ['publish', '--access', 'public', '--tag', tag],
      { cwd: result.outDir, stdio: 'inherit', env: process.env },
    )
    console.log(`published ${PUBLIC_CLI_PACKAGE}@${result.version} (tag ${tag})`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
