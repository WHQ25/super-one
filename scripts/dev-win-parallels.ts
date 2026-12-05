import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'

interface PrlListItem {
  uuid: string
  status: string
  name: string
}

interface PrlSharedFolderEntry {
  enabled?: boolean
  path?: string
}

interface PrlVmInfo {
  Name?: string
  OS?: string
  State?: string
  'Host Shared Folders'?: Record<string, boolean | PrlSharedFolderEntry>
  'Host defined sharing'?: string
}

const ROOT_DIR = resolve(import.meta.dir, '..')
const REPO_NAME = basename(ROOT_DIR).replace(/[^a-zA-Z0-9._-]/g, '_') || 'super-one'
const WIN_DEST = (process.env.WIN_DEST || `C:\\dev\\${REPO_NAME}`).replace(/\\+$/, '')

function winDirname(winPath: string): string {
  const idx = winPath.lastIndexOf('\\')
  return idx > 0 ? winPath.slice(0, idx) : 'C:\\dev'
}

function winBasename(winPath: string): string {
  const idx = winPath.lastIndexOf('\\')
  return idx >= 0 ? winPath.slice(idx + 1) : winPath
}

const WIN_DEST_PARENT = winDirname(WIN_DEST)
const WIN_DEST_SLUG = winBasename(WIN_DEST).replace(/[^a-zA-Z0-9._-]/g, '_') || 'super-one'
const LOCK_STAMP = `${WIN_DEST_PARENT}\\.${WIN_DEST_SLUG}.lock.hash`
const LAUNCHER_PS1 = `${WIN_DEST_PARENT}\\.${WIN_DEST_SLUG}.launch.ps1`

const IGNORED_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'out',
  'dist',
  'dist-terminal',
  '.turbo',
  '.next',
  '.expo',
  '.cache',
  '.dev-data',
  '.build',
  '.device-models',
  '.superone',
  'coverage',
  'storybook-static',
  'playwright-report',
  'test-results',
  'debug-data',
  '.artifacts',
  '.report',
  'Pods',
  '.gradle',
])

const IGNORED_PATH_PREFIXES = [
  'apps/mobile/ios',
  'apps/mobile/android',
  'apps/desktop/native',
]

const IGNORED_FILE_SUFFIXES = ['.sock', '.log', '.db-shm', '.db-wal', '.DS_Store', '.tsbuildinfo']

const WATCH_ROOTS = [
  'apps/desktop/src',
  'apps/desktop/scripts',
  'apps/desktop/resources',
  'apps/desktop/electron.vite.config.ts',
  'apps/desktop/package.json',
  'packages',
  'bun.lock',
]

function encodePs(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

function psQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

function runSync(cmd: string[], capture = false): { code: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(cmd, {
    stdout: capture ? 'pipe' : 'inherit',
    stderr: capture ? 'pipe' : 'inherit',
  })
  return {
    code: proc.exitCode ?? 1,
    stdout: capture && proc.stdout ? Buffer.from(proc.stdout).toString('utf8') : '',
    stderr: capture && proc.stderr ? Buffer.from(proc.stderr).toString('utf8') : '',
  }
}

function requirePrlctl(): void {
  const res = runSync(['which', 'prlctl'], true)
  if (res.code !== 0) {
    console.error('prlctl not found. Install Parallels Desktop Command Line Tools.')
    process.exit(1)
  }
}

function getVmInfo(vmRef: string): PrlVmInfo | null {
  const res = runSync(['prlctl', 'list', '-i', vmRef, '-j'], true)
  if (res.code !== 0) return null
  try {
    const parsed = JSON.parse(res.stdout) as PrlVmInfo[]
    return parsed[0] ?? null
  } catch {
    return null
  }
}

function resolveWindowsVm(): { name: string; info: PrlVmInfo } {
  if (process.env.WIN_VM) {
    const info = getVmInfo(process.env.WIN_VM)
    if (!info) {
      console.error(`Parallels VM '${process.env.WIN_VM}' not found. Run \`prlctl list -a\` to inspect available VMs.`)
      process.exit(1)
    }
    return { name: info.Name || process.env.WIN_VM, info }
  }

  const listRes = runSync(['prlctl', 'list', '-a', '-j'], true)
  if (listRes.code !== 0) {
    console.error('Failed to list Parallels VMs.')
    process.exit(1)
  }
  let vms: PrlListItem[] = []
  try {
    vms = JSON.parse(listRes.stdout) as PrlListItem[]
  } catch {
    console.error('Failed to parse Parallels VM list.')
    process.exit(1)
  }

  const winVms: Array<{ item: PrlListItem; info: PrlVmInfo }> = []
  for (const item of vms) {
    const info = getVmInfo(item.uuid)
    if (info?.OS?.toLowerCase().startsWith('win')) {
      winVms.push({ item, info })
    }
  }
  if (winVms.length === 0) {
    console.error('No Windows Parallels VM found. Set WIN_VM explicitly to target a VM.')
    process.exit(1)
  }
  const chosen = winVms.find((entry) => entry.item.status === 'running') ?? winVms[0]
  return { name: chosen.item.name, info: chosen.info }
}

function expandTilde(input: string): string {
  if (input === '~') return homedir()
  if (input.startsWith('~/')) return join(homedir(), input.slice(2))
  return input
}

function resolveCandidateWinSources(info: PrlVmInfo): string[] {
  if (process.env.WIN_SRC) return [process.env.WIN_SRC.replace(/\\+$/, '')]

  const mappings: Array<{ hostDir: string; uncRoot: string }> = []
  const sharedFolders = info['Host Shared Folders']
  if (sharedFolders && sharedFolders.enabled !== false) {
    for (const [key, entry] of Object.entries(sharedFolders)) {
      if (key === 'enabled' || typeof entry !== 'object' || !entry) continue
      if (entry.enabled === false || !entry.path) continue
      mappings.push({
        hostDir: resolve(expandTilde(entry.path)),
        uncRoot: `\\\\Mac\\${key}`,
      })
    }
  }

  const hostSharing = (info['Host defined sharing'] || '').toLowerCase()
  if (hostSharing !== 'none') {
    mappings.push({ hostDir: resolve(homedir()), uncRoot: '\\\\Mac\\Home' })
  }
  if (hostSharing === 'all-disks') {
    mappings.push({ hostDir: '/', uncRoot: '\\\\Mac\\AllFiles' })
  }

  const matched = mappings
    .map((m) => ({ ...m, rel: relative(m.hostDir, ROOT_DIR) }))
    .filter((m) => m.rel === '' || (!m.rel.startsWith('..') && !m.rel.startsWith('/')))
    .sort((a, b) => b.hostDir.length - a.hostDir.length)

  return matched.map((m) => (m.rel ? `${m.uncRoot}\\${m.rel.replaceAll('/', '\\')}` : m.uncRoot))
}

function createWinClient(vmName: string) {
  const exec = (args: string[], capture = false) =>
    runSync(['prlctl', 'exec', vmName, '--current-user', ...args], capture)
  const ps = (script: string, capture = false) =>
    exec(['powershell', '-NoProfile', '-EncodedCommand', encodePs(script)], capture)
  return { exec, ps }
}

function ensureVmRunning(vmName: string): void {
  const status = runSync(['prlctl', 'status', vmName], true)
  if (!status.stdout.includes('running')) {
    console.log(`Starting Parallels VM '${vmName}'...`)
    const started = runSync(['prlctl', 'start', vmName])
    if (started.code !== 0) process.exit(started.code)
  }
}

function pickReachableWinSrc(vmName: string, info: PrlVmInfo, ps: ReturnType<typeof createWinClient>['ps']): string {
  const candidates = resolveCandidateWinSources(info)
  for (const candidate of candidates) {
    const check = ps(`if (Test-Path -LiteralPath ${psQuote(`${candidate}\\package.json`)}) { Write-Output 'OK' }`, true)
    if (check.code === 0 && check.stdout.trim() === 'OK') {
      return candidate
    }
  }
  console.error(`Could not access '${ROOT_DIR}' from Parallels VM '${vmName}'.`)
  console.error(`Share this folder in Parallels or run:`)
  console.error(`  prlctl set "${vmName}" --shf-host-add ${REPO_NAME} --path "${ROOT_DIR}"`)
  console.error(`Or pass WIN_SRC explicitly (e.g. WIN_SRC='\\\\Mac\\Home\\...' bun run dev:win:parallel).`)
  process.exit(1)
}

function fullSync(exec: ReturnType<typeof createWinClient>['exec'], winSrc: string): void {
  console.log(`Syncing ${winSrc} -> ${WIN_DEST} ...`)
  const res = exec([
    'robocopy',
    winSrc,
    WIN_DEST,
    '/MIR',
    '/XJ',
    '/R:1',
    '/W:1',
    '/MT:8',
    '/XD',
    ...IGNORED_SEGMENTS,
    `${winSrc}\\apps\\mobile\\ios`,
    `${winSrc}\\apps\\mobile\\android`,
    `${winSrc}\\apps\\desktop\\native`,
    '/XF',
    '*.sock',
    '*.log',
    '*.db-shm',
    '*.db-wal',
    '.DS_Store',
    '/NFL',
    '/NDL',
    '/NJH',
    '/NJS',
    '/NP',
  ])
  if (res.code >= 8) {
    console.error(`robocopy failed with exit code ${res.code}`)
    process.exit(res.code)
  }
  console.log(`Initial sync complete (robocopy exit ${res.code}).`)
}

function localLockHash(): string {
  return createHash('sha256').update(readFileSync(join(ROOT_DIR, 'bun.lock'))).digest('hex')
}

function needsInstall(ps: ReturnType<typeof createWinClient>['ps']): boolean {
  const expected = localLockHash()
  const res = ps(
    `if (-not (Test-Path -LiteralPath ${psQuote(`${WIN_DEST}\\node_modules`)})) { Write-Output 'MISSING'; exit 0 }
if (Test-Path -LiteralPath ${psQuote(LOCK_STAMP)}) { Get-Content -LiteralPath ${psQuote(LOCK_STAMP)} -Raw }`,
    true,
  )
  return res.stdout.trim() !== expected
}

function launchVisibleWindow(
  ps: ReturnType<typeof createWinClient>['ps'],
  runInstall: boolean,
  runDev: boolean,
  devtools: boolean,
): void {
  const hash = localLockHash()
  const extra = devtools ? ' --devtools' : ''
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    `$Host.UI.RawUI.WindowTitle = ${psQuote(`SuperOne Windows Dev (${WIN_DEST_SLUG})`)}`,
    "$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')",
  ]
  if (runInstall) {
    lines.push(
      `Set-Location ${psQuote(WIN_DEST)}`,
      "Write-Host '==> bun install' -ForegroundColor Cyan",
      'bun install',
      "if ($LASTEXITCODE -ne 0) { Write-Host 'bun install failed' -ForegroundColor Red; exit $LASTEXITCODE }",
      `Set-Content -LiteralPath ${psQuote(LOCK_STAMP)} -Value ${psQuote(hash)} -NoNewline`,
    )
  }
  if (runDev) {
    lines.push(
      `Set-Location ${psQuote(`${WIN_DEST}\\apps\\desktop`)}`,
      `Write-Host ${psQuote(`==> bun scripts/dev.ts${extra}`)} -ForegroundColor Cyan`,
      `bun scripts/dev.ts${extra}`,
    )
  }
  const launcherB64 = Buffer.from(`${lines.join('\r\n')}\r\n`, 'utf8').toString('base64')
  const bootstrap = [
    `if (-not (Test-Path -LiteralPath ${psQuote(WIN_DEST_PARENT)})) { New-Item -ItemType Directory -Force -Path ${psQuote(WIN_DEST_PARENT)} | Out-Null }`,
    `$bytes = [Convert]::FromBase64String(${psQuote(launcherB64)})`,
    `[IO.File]::WriteAllBytes(${psQuote(LAUNCHER_PS1)}, $bytes)`,
    `Start-Process powershell -ArgumentList '-NoExit','-ExecutionPolicy','Bypass','-File',${psQuote(LAUNCHER_PS1)}`,
  ].join('; ')
  const res = ps(bootstrap)
  if (res.code !== 0) process.exit(res.code)
}

function isIgnoredRel(relPosix: string): boolean {
  if (!relPosix || relPosix.startsWith('..')) return true
  const parts = relPosix.split('/')
  if (parts.some((p) => IGNORED_SEGMENTS.has(p))) return true
  if (IGNORED_PATH_PREFIXES.some((prefix) => relPosix === prefix || relPosix.startsWith(`${prefix}/`))) return true
  const base = parts[parts.length - 1] || ''
  if (base.endsWith('~') || base.startsWith('.#')) return true
  return IGNORED_FILE_SUFFIXES.some((suffix) => base.endsWith(suffix))
}

function toWinPath(root: string, relPosix: string): string {
  return `${root}\\${relPosix.replaceAll('/', '\\')}`
}

async function syncChangedPaths(vmName: string, winSrc: string, relPaths: string[]): Promise<void> {
  const commands: string[] = []
  const synced: string[] = []
  for (const relPosix of relPaths) {
    if (isIgnoredRel(relPosix)) continue
    const abs = join(ROOT_DIR, relPosix)
    const srcWin = toWinPath(winSrc, relPosix)
    const dstWin = toWinPath(WIN_DEST, relPosix)
    if (existsSync(abs)) {
      let isDir = false
      try {
        isDir = statSync(abs).isDirectory()
      } catch {
        continue
      }
      if (isDir) {
        commands.push(`New-Item -ItemType Directory -Force -Path ${psQuote(dstWin)} | Out-Null`)
      } else {
        const parentWin = toWinPath(WIN_DEST, dirname(relPosix))
        commands.push(
          `if (-not (Test-Path -LiteralPath ${psQuote(parentWin)})) { New-Item -ItemType Directory -Force -Path ${psQuote(parentWin)} | Out-Null }`,
          `Copy-Item -LiteralPath ${psQuote(srcWin)} -Destination ${psQuote(dstWin)} -Force`,
          `(Get-Item -LiteralPath ${psQuote(dstWin)}).LastWriteTime = Get-Date`,
        )
      }
      synced.push(relPosix)
    } else {
      commands.push(`if (Test-Path -LiteralPath ${psQuote(dstWin)}) { Remove-Item -LiteralPath ${psQuote(dstWin)} -Recurse -Force }`)
      synced.push(`-${relPosix}`)
    }
  }
  if (commands.length === 0) return

  const start = performance.now()
  const proc = Bun.spawn(
    ['prlctl', 'exec', vmName, '--current-user', 'powershell', '-NoProfile', '-EncodedCommand', encodePs(commands.join('\n'))],
    { stdout: 'pipe', stderr: 'pipe' },
  )
  const code = await proc.exited
  const elapsed = Math.round(performance.now() - start)
  if (code !== 0) {
    const err = await new Response(proc.stderr).text()
    console.error(`[win-sync] failed (${code}): ${err.trim()}`)
    return
  }
  const preview = synced.length <= 3 ? synced.join(', ') : `${synced.slice(0, 2).join(', ')} +${synced.length - 2} more`
  console.log(`[win-sync] ${preview} (${elapsed}ms)`)
}

function startWatchLoop(vmName: string, winSrc: string): void {
  const pending = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let flushing = false
  let rerun = false

  const flush = async (): Promise<void> => {
    if (flushing) {
      rerun = true
      return
    }
    if (pending.size === 0) return
    flushing = true
    const batch = Array.from(pending)
    pending.clear()
    try {
      await syncChangedPaths(vmName, winSrc, batch)
    } finally {
      flushing = false
      if (rerun || pending.size > 0) {
        rerun = false
        void flush()
      }
    }
  }

  const enqueue = (relPosix: string): void => {
    if (relPosix === 'bun.lock') {
      console.log('[win-sync] bun.lock changed — rerun `bun run dev:win:parallel -- --install` to update Windows dependencies.')
      return
    }
    if (isIgnoredRel(relPosix)) return
    pending.add(relPosix)
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void flush()
    }, 120)
  }

  const watchers: FSWatcher[] = []
  for (const target of WATCH_ROOTS) {
    const abs = join(ROOT_DIR, target)
    if (!existsSync(abs)) continue
    const isDir = statSync(abs).isDirectory()
    const watcher = watch(abs, { recursive: isDir }, (_eventType, filename) => {
      if (!filename) {
        if (!isDir) enqueue(target)
        return
      }
      const name = String(filename).replaceAll('\\', '/')
      const relPosix = isDir ? `${target}/${name}` : target
      enqueue(relPosix)
    })
    watchers.push(watcher)
  }

  console.log(`Watching for changes -> ${vmName} (${WIN_DEST}). Press Ctrl+C to stop.`)
  const stop = (): void => {
    for (const w of watchers) w.close()
    if (timer) clearTimeout(timer)
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}

const args = new Set(process.argv.slice(2))
const forceInstall = args.has('--install')
const syncOnly = args.has('--sync-only')
const devtools = args.has('--devtools')

requirePrlctl()
const { name: vmName, info: vmInfo } = resolveWindowsVm()
ensureVmRunning(vmName)
const win = createWinClient(vmName)
const winSrc = pickReachableWinSrc(vmName, vmInfo, win.ps)
fullSync(win.exec, winSrc)

if (syncOnly) {
  process.exit(0)
}

const shouldInstall = forceInstall || needsInstall(win.ps)
console.log(`Opening visible PowerShell window in '${vmName}'...`)
launchVisibleWindow(win.ps, shouldInstall, true, devtools)
startWatchLoop(vmName, winSrc)
