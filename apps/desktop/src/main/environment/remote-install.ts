import { channelFromVersion } from '@superone/shared/update-channels'
import { remoteSuperoneHome, remoteCliName, remoteDataChannel } from './remote-data-path'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import {
  MIN_CLI_NODE_VERSION,
  PUBLIC_CLI_BIN,
  PUBLIC_CLI_PACKAGE,
  nodeVersionSatisfies,
  parseNodeVersion,
  posixNodeMeetsMinimumFunction,
  type RemoteInstallSource,
} from '@superone/shared/environment'
import { shellQuote } from './ssh-bootstrap'
import { sshCapture, sshUpload } from './ssh-forward'

/**
 * Discovering and installing a node on a remote host over SSH.
 *
 * SSH is only a bootstrap channel (design §15): the host's npm installs
 * `@super-one/cli`, from the registry or (dev desktops) from an uploaded
 * package of this checkout. Once the node is running, product traffic uses
 * the authenticated RPC protocol instead.
 */

/** Registry install command. `--engine-strict` refuses a host below dependency engines. */
export function registryNpmInstallInvocation(prefix: string, spec: string): string {
  return `npm install -g --engine-strict --prefix ${shellQuote(prefix)} ${shellQuote(spec)}`
}

/**
 * Node script that deletes packages whose `libc` field excludes the host libc.
 * npm only honors `libc` from npm-install-checks 6.2 (npm ~9.9/10); older
 * distro npm installs both Claude Agent SDK Linux binaries (~350 MB each).
 * Mirrors `resolve-sdk-binary.ts` detection and does nothing when unsure.
 */
const PRUNE_FOREIGN_LIBC_SCRIPT = `
const fs = require('fs'), path = require('path');
try {
  const header = process.platform === 'linux' ? process.report?.getReport()?.header : undefined;
  if (header) {
    const libc = header.glibcVersionRuntime ? 'glibc' : 'musl';
    const root = process.argv[1];
    const dirs = fs.readdirSync(root).flatMap((name) => name.startsWith('@')
      ? fs.readdirSync(path.join(root, name)).map((sub) => path.join(root, name, sub))
      : [path.join(root, name)]);
    for (const dir of dirs) {
      try {
        const allowed = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).libc;
        if (!Array.isArray(allowed) || allowed.length === 0 || allowed.includes(libc)) continue;
        if (allowed.some((entry) => typeof entry !== 'string' || entry.startsWith('!'))) continue;
        fs.rmSync(dir, { recursive: true, force: true });
        console.error('pruned ' + dir);
      } catch {}
    }
  }
} catch {}
`.trim()

/** Remove wrong-libc packages from an installed tree; never fails the install chain. */
export function pruneForeignLibcPackagesInvocation(nodeModulesDir: string): string {
  return `(node -e ${shellQuote(PRUNE_FOREIGN_LIBC_SCRIPT)} ${shellQuote(nodeModulesDir)} || true)`
}

/**
 * Node script that deletes npm's retired copies (`.<name>-<hash>`) of a package dir.
 * npm moves the installed package there before replacing it and deletes the copy
 * only when the install finishes. The hash derives from the path, so a copy left
 * by an interrupted install makes every later install fail with ENOTEMPTY.
 */
const REMOVE_NPM_RETIRED_SCRIPT = `
const fs = require('fs'), path = require('path');
try {
  const dir = path.dirname(process.argv[1]), prefix = '.' + path.basename(process.argv[1]) + '-';
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.startsWith(prefix) || !/^[A-Za-z0-9]{1,8}$/.test(entry.slice(prefix.length))) continue;
    fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
    console.error('removed ' + path.join(dir, entry));
  }
} catch {}
`.trim()

/** Remove retired copies of an installed package; never fails the install chain. */
export function removeNpmRetiredPackageInvocation(packageDir: string): string {
  return `(node -e ${shellQuote(REMOVE_NPM_RETIRED_SCRIPT)} ${shellQuote(packageDir)} || true)`
}

export { PUBLIC_CLI_BIN, PUBLIC_CLI_PACKAGE }
export type { RemoteInstallSource }

export interface RemoteHostProbe {
  os: 'linux' | 'darwin' | 'unknown'
  arch: 'x64' | 'arm64' | 'unknown'
  home: string
  /** Absolute path of an existing superone, if one is already installed. */
  superonePath: string | null
  superoneVersion: string | null
  /** Node major found on PATH, or null when Node is absent. */
  nodeMajor: number | null
  /** Full Node version, such as 22.13.0. Null when Node is absent. */
  nodeVersion?: string | null
  /** Absolute Node executable selected from PATH, a login shell, or a version manager. */
  nodePath?: string | null
  /** Directory containing the selected Node/npm executables. */
  nodeBinDir?: string | null
  /** Absolute npm executable selected alongside Node. */
  npmPath?: string | null
  /** Effective PATH used by the non-interactive probe. */
  shellPath?: string | null
  /** `npm` on PATH — required to install the node. */
  hasNpm: boolean
  hasSystemd: boolean
}

export function remoteProbeScript(): string {
  const root = remoteSuperoneHome('$HOME')
  const bin = remoteCliName()
  return [
    'echo "SUPERONE_PROBE_BEGIN"',
    'echo "os=$(uname -s)"',
    'echo "arch=$(uname -m)"',
    'echo "home=$HOME"',
    // Non-interactive SSH shells skip nvm/fnm/asdf/mise initialization. A login
    // or PATH Node older than the CLI floor must not hide a compatible install.
    ...posixNodeMeetsMinimumFunction().split('\n'),
    'NODE_BIN=""',
    'FALLBACK_NODE=""',
    'consider_node() {',
    '  c="$1"',
    '  if [ -n "$NODE_BIN" ]; then return 0; fi',
    '  if [ ! -x "$c" ]; then return 0; fi',
    `  ver="$("$c" -p 'process.versions.node' 2>/dev/null || echo 0.0.0)"`,
    '  if node_meets_minimum "$ver"; then NODE_BIN="$c"; return 0; fi',
    '  if [ -z "$FALLBACK_NODE" ]; then FALLBACK_NODE="$c"; fi',
    '  return 0',
    '}',
    `LOGIN_NODE="$(bash -lc 'command -v node' 2>/dev/null | tail -1)"`,
    'consider_node "$LOGIN_NODE"',
    `PATH_NODE="$(command -v node 2>/dev/null || true)"`,
    'consider_node "$PATH_NODE"',
    'for c in "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.fnm/node-versions/*/installation/bin/node "$HOME"/.volta/bin/node "$HOME"/.asdf/shims/node "$HOME"/.local/share/mise/installs/node/*/bin/node; do',
    '  consider_node "$c"',
    'done',
    'if [ ! -x "$NODE_BIN" ]; then NODE_BIN="$FALLBACK_NODE"; fi',
    `NPM_BIN="$(bash -lc 'command -v npm' 2>/dev/null | tail -1)"`,
    `if [ ! -x "$NPM_BIN" ]; then NPM_BIN="$(command -v npm 2>/dev/null || true)"; fi`,
    `if [ -x "$NODE_BIN" ]; then NODE_NPM="$(dirname "$NODE_BIN")/npm"; if [ -x "$NODE_NPM" ]; then NPM_BIN="$NODE_NPM"; fi; fi`,
    `NODE_BIN_DIR=""; if [ -x "$NODE_BIN" ]; then NODE_BIN_DIR="$(dirname "$NODE_BIN")"; export PATH="$NODE_BIN_DIR:$PATH"; fi`,
    `echo "node_path=$NODE_BIN"`,
    `echo "node_bin_dir=$NODE_BIN_DIR"`,
    `echo "npm_path=$NPM_BIN"`,
    `echo "shell_path=$PATH"`,
    // Only discover installations owned by this release channel. `current` is
    // a tarball install from older desktops; it is still found so it is reused or upgraded.
    `SUPERONE_BIN=""`,
    `for c in "${root}/npm/bin/superone" "${root}/current/bin/superone" "$HOME/.local/bin/${bin}"; do`,
    `  [ -n "$SUPERONE_BIN" ] && break`,
    `  [ -x "$c" ] && SUPERONE_BIN="$c"`,
    'done',
    'echo "superone=$SUPERONE_BIN"',
    // Prefer `superone version` (product CLI release). Fallbacks: upload MANIFEST,
    // then npm package.json for registry installs under ~/.superone/npm.
    `SUPERONE_VER=""`,
    `if [ -n "$SUPERONE_BIN" ]; then`,
    `  SUPERONE_VER="$("$SUPERONE_BIN" version 2>/dev/null | head -1 | tr -d '\\r' | tr -d '[:space:]')"`,
    `  if [ -z "$SUPERONE_VER" ] && [ -f "${root}/current/MANIFEST.json" ]; then`,
    `    SUPERONE_VER="$(sed -n 's/.*"version"[^"]*"\\([^"]*\\)".*/\\1/p' "${root}/current/MANIFEST.json" | head -1)"`,
    '  fi',
    `  if [ -z "$SUPERONE_VER" ] && [ -f "${root}/npm/lib/node_modules/@super-one/cli/package.json" ]; then`,
    `    SUPERONE_VER="$(sed -n 's/.*"version"[^"]*"\\([^"]*\\)".*/\\1/p' "${root}/npm/lib/node_modules/@super-one/cli/package.json" | head -1)"`,
    '  fi',
    `  echo "superone_version=$SUPERONE_VER"`,
    'fi',
    `if [ -x "$NODE_BIN" ]; then NODE_VER="$("$NODE_BIN" -p 'process.versions.node' 2>/dev/null || echo)"; echo "node_version=$NODE_VER"; echo "node_major=\${NODE_VER%%.*}"; else echo "node_version="; echo "node_major="; fi`,
    `if [ -x "$NPM_BIN" ]; then echo "npm=1"; else echo "npm=0"; fi`,
    `if command -v systemctl >/dev/null 2>&1; then echo "systemd=1"; else echo "systemd=0"; fi`,
    'echo "SUPERONE_PROBE_END"',
  ].join('\n')
}

/** Parse `key=value` lines from the probe script into a typed result. */
export function parseProbeOutput(stdout: string): RemoteHostProbe {
  const values = new Map<string, string>()
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    values.set(trimmed.slice(0, eq), trimmed.slice(eq + 1))
  }

  const rawOs = (values.get('os') || '').toLowerCase()
  const os = rawOs.includes('linux') ? 'linux' : rawOs.includes('darwin') ? 'darwin' : 'unknown'

  const rawArch = values.get('arch') || ''
  const arch =
    rawArch === 'x86_64' || rawArch === 'amd64'
      ? 'x64'
      : rawArch === 'aarch64' || rawArch === 'arm64'
        ? 'arm64'
        : 'unknown'

  const nodeVersionRaw = (values.get('node_version') || '').trim().replace(/^v/, '')
  const nodeVersion = nodeVersionRaw || null
  const nodeMajorRaw = Number.parseInt(values.get('node_major') || '', 10)
  const nodeMajor =
    Number.isFinite(nodeMajorRaw) && nodeMajorRaw > 0
      ? nodeMajorRaw
      : (nodeVersion ? parseNodeVersion(nodeVersion)?.[0] ?? null : null)

  return {
    os,
    arch,
    home: values.get('home') || '',
    superonePath: values.get('superone') || null,
    superoneVersion: values.get('superone_version') || null,
    nodeMajor,
    nodeVersion,
    nodePath: values.get('node_path') || null,
    nodeBinDir: values.get('node_bin_dir') || null,
    npmPath: values.get('npm_path') || null,
    shellPath: values.get('shell_path') || null,
    hasNpm: values.get('npm') === '1',
    hasSystemd: values.get('systemd') === '1',
  }
}

export interface SshTarget {
  destination: string
  extraSshArgs?: string[]
  sshPath?: string
  /** Remote bin directory containing a version-manager Node/npm installation. */
  nodeBinDir?: string | null
}

/** Prefix a remote command with the Node directory discovered during probing. */
export function withRemoteNodePath(
  command: string,
  nodeBinDir?: string | null,
): string {
  const dir = nodeBinDir?.trim()
  return dir ? `export PATH=${shellQuote(dir)}:$PATH && ${command}` : command
}

export async function probeRemoteHost(target: SshTarget): Promise<RemoteHostProbe> {
  const result = await sshCapture({
    destination: target.destination,
    extraArgs: target.extraSshArgs,
    sshPath: target.sshPath,
    command: remoteProbeScript(),
    timeoutMs: 30_000,
  })
  if (!result.stdout.includes('SUPERONE_PROBE_BEGIN')) {
    throw new Error(
      `ssh probe failed: ${result.stderr.trim() || result.stdout.trim() || `code ${result.code}`}`,
    )
  }
  return parseProbeOutput(result.stdout)
}

export interface InstallResult {
  /** Absolute remote path to the installed launcher. */
  remoteExec: string
  version: string
  /** `registry`, or `npm-pack` for an uploaded package. */
  target: string
  /** Content hash of an uploaded package; empty for registry. */
  sha256: string
  source: RemoteInstallSource
  /** Set when an older version was replaced. */
  previousVersion?: string
}

export type InstallProgressStep = 'build' | 'npm' | 'upload'

export interface RegistryInstallOptions extends SshTarget {
  /** npm package version (no leading `v`); must be pinned, never bare `latest`. */
  version: string
  packageName?: string
  remoteHome: string
  previousVersion?: string
  onProgress?: (phase: InstallProgressStep, detail?: string) => void
}

/**
 * Install `@super-one/cli` on the remote host via npm (user-local prefix).
 * Avoids sudo; places a stable symlink at `~/.local/bin/superone`.
 */
export async function installNodeFromRegistry(
  options: RegistryInstallOptions,
): Promise<InstallResult> {
  const packageName = options.packageName ?? PUBLIC_CLI_PACKAGE
  const version = options.version.trim()
  if (!version || version === 'latest') {
    throw new Error('registry install requires a pinned package version (not latest)')
  }

  // The package bakes its channel from the version; installing it under another
  // channel's root would point the node at that channel's data.
  const channel = remoteDataChannel()
  if (channelFromVersion(version) !== channel) {
    throw new Error(`registry version ${version} does not belong to the ${channel} node channel`)
  }

  const spec = `${packageName}@${version}`
  options.onProgress?.('npm', spec)
  const remoteExec = await npmInstallOnRemote(options, spec, {
    failureHint: 'The package may not be published yet, or the host cannot reach the npm registry.',
  })
  return {
    remoteExec,
    version,
    target: 'registry',
    sha256: '',
    source: 'registry',
    previousVersion: options.previousVersion,
  }
}

export interface PackageInstallOptions extends SshTarget {
  /** Local `npm pack` tarball of `@super-one/cli`. */
  tarballPath: string
  version: string
  remoteHome: string
  previousVersion?: string
  onProgress?: (phase: InstallProgressStep, detail?: string) => void
}

/**
 * Upload a locally packed `@super-one/cli` and install it with the host's npm,
 * the same way as a registry release: npm fetches the native and Agent SDK
 * dependencies for the host platform.
 */
export async function installNodeFromPackage(options: PackageInstallOptions): Promise<InstallResult> {
  const bytes = await readFile(options.tarballPath)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const downloads = `${remoteSuperoneHome(options.remoteHome)}/downloads`
  const uploadPath = `${downloads}/${basename(options.tarballPath)}`

  options.onProgress?.('upload')
  await sshUpload({
    destination: options.destination,
    extraArgs: options.extraSshArgs,
    sshPath: options.sshPath,
    localPath: options.tarballPath,
    remotePath: uploadPath,
    remoteCommand: `mkdir -p ${shellQuote(downloads)} && cat > ${shellQuote(uploadPath)}`,
    onProgress: (sent, total) =>
      options.onProgress?.('upload', `${Math.round((sent / total) * 100)}%`),
  })

  options.onProgress?.('npm', basename(options.tarballPath))
  const remoteExec = await npmInstallOnRemote(options, uploadPath, {
    // A truncated upload must never be installed.
    before: [
      `remote_sha="$( (sha256sum ${shellQuote(uploadPath)} 2>/dev/null || shasum -a 256 ${shellQuote(uploadPath)}) | awk '{print $1}' )"`,
      `if [ "$remote_sha" != ${shellQuote(sha256)} ]; then echo "checksum mismatch after upload: expected ${sha256}, got $remote_sha" >&2; exit 41; fi`,
    ],
    // npm copies a tarball's contents into the prefix; drop it whether or not the install succeeded.
    cleanup: `rm -f ${shellQuote(uploadPath)}`,
  })
  return {
    remoteExec,
    version: options.version,
    target: 'npm-pack',
    sha256,
    source: 'upload',
    previousVersion: options.previousVersion,
  }
}

/** Install an npm spec into this channel's prefix and link its command; the launcher path. */
async function npmInstallOnRemote(
  options: SshTarget & { remoteHome: string },
  spec: string,
  steps: { before?: string[]; cleanup?: string; failureHint?: string },
): Promise<string> {
  const root = remoteSuperoneHome(options.remoteHome)
  const prefix = `${root}/npm`
  const localBin = `${options.remoteHome}/.local/bin`
  const remoteExec = `${prefix}/bin/${PUBLIC_CLI_BIN}`
  const commandLink = `${localBin}/${remoteCliName()}`
  const packageDir = `${prefix}/lib/node_modules/${PUBLIC_CLI_PACKAGE}`

  const chain = [
    ...(steps.before ?? []),
    `mkdir -p ${shellQuote(prefix)} ${shellQuote(localBin)}`,
    removeNpmRetiredPackageInvocation(packageDir),
    registryNpmInstallInvocation(prefix, spec),
    pruneForeignLibcPackagesInvocation(`${packageDir}/node_modules`),
    `ln -sfn ${shellQuote(remoteExec)} ${shellQuote(commandLink)}`,
    // Prove the launcher is executable; identity is cheap and fails closed.
    `${shellQuote(remoteExec)} identity --home ${shellQuote(`${root}/node`)} >/dev/null`,
    `echo "SUPERONE_REGISTRY_OK=${remoteExec}"`,
  ].join(' && ')
  const installCmd = withRemoteNodePath(
    steps.cleanup ? `(${chain}); rc=$?; ${steps.cleanup}; exit $rc` : chain,
    options.nodeBinDir,
  )

  const result = await sshCapture({
    destination: options.destination,
    extraArgs: options.extraSshArgs,
    sshPath: options.sshPath,
    command: installCmd,
    timeoutMs: 10 * 60_000,
  })

  if (result.code !== 0 || !result.stdout.includes('SUPERONE_REGISTRY_OK=')) {
    const detail = (result.stderr.trim() || result.stdout.trim() || `code ${result.code}`).slice(0, 800)
    throw new Error(`npm install of ${spec} failed on remote host: ${detail}.${steps.failureHint ? ` ${steps.failureHint}` : ''}`)
  }
  return remoteExec
}

/** Version string preflight compares. Major-only input is major.0.0, so Node 22 is not 22.13. */
function reportedNodeVersion(probe: RemoteHostProbe): string | null {
  const version = probe.nodeVersion?.trim().replace(/^v/, '')
  if (version) return version
  if (probe.nodeMajor == null) return null
  return String(probe.nodeMajor)
}

/**
 * Explain why a probed host cannot run the node, or null when it can.
 * Returned strings are user-facing and actionable.
 */
export function preflightBlocker(probe: RemoteHostProbe): string | null {
  if (probe.os === 'unknown') return 'unsupported remote operating system'
  if (probe.arch === 'unknown') return 'unsupported remote CPU architecture'
  if (!probe.home) return 'could not resolve remote $HOME'
  const foundNode = reportedNodeVersion(probe)
  if (!foundNode) {
    const pathDetail = probe.shellPath ? ` (probe PATH: ${probe.shellPath})` : ''
    return `Node.js ${MIN_CLI_NODE_VERSION}+ is required on the remote host but was not found on PATH${pathDetail}`
  }
  if (!nodeVersionSatisfies(foundNode)) {
    return `Node.js ${MIN_CLI_NODE_VERSION}+ is required on the remote host, found ${foundNode}`
  }
  if (!probe.hasNpm) {
    const pathDetail = probe.shellPath ? ` (probe PATH: ${probe.shellPath})` : ''
    return `npm is required on the remote host to install the node but was not found on PATH${pathDetail}`
  }
  return null
}
