import { createHash } from 'node:crypto'
import { cp, mkdir, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  MiniAppInstallMeta,
  MiniAppInstallResult,
  MiniAppIntegrity,
  MiniAppManifest,
  MiniAppPackResult,
  MiniAppPreviewResult,
} from '@superone/shared/miniapp-types'
import { parseManifest } from './schema'
import { assertValidAppId } from './service'
import type { MiniAppStateStore } from './state'
import { extractZip, writeZipFile, type ZipInputEntry } from './zip'

const INTEGRITY_FILE = 'integrity.json'
const INSTALL_META_FILE = 'install.json'
const PREAPPROVED_FILE = 'preapproved.json'
const S1APP_EXT = '.s1app'
const MAX_PACKAGE_BYTES = 128 * 1024 * 1024
const UPLOAD_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/

function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

async function collectFiles(dir: string, base?: string): Promise<string[]> {
  const root = base ?? dir
  const entries = await readdir(dir, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(full, root)))
    } else if (entry.isFile()) {
      files.push(relative(root, full).replace(/\\/g, '/'))
    }
  }
  return files
}

async function assertRuntimeFile(appDir: string, entry: string, label: string): Promise<void> {
  const root = resolve(appDir)
  const filePath = resolve(root, entry)
  const rel = relative(root, filePath)
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new Error(`${label} must stay inside the mini-app root: ${entry}`)
  }
  try {
    if (!(await stat(filePath)).isFile()) throw new Error('not a file')
  } catch {
    throw new Error(`${label} not found: ${entry}`)
  }
}

async function assertRuntimeEntries(appDir: string, manifest: MiniAppManifest): Promise<void> {
  await assertRuntimeFile(appDir, 'index.html', 'WebView entry')
  await assertRuntimeFile(appDir, manifest.main, 'MiniApp Host entry')
  for (const [name, entry] of Object.entries(manifest.templates ?? {})) {
    await assertRuntimeFile(appDir, entry, `Template "${name}"`)
  }
}

async function dirExists(dirPath: string): Promise<boolean> {
  try {
    return (await stat(dirPath)).isDirectory()
  } catch {
    return false
  }
}

async function clearTargetPreservingUserData(targetDir: string): Promise<void> {
  let entries: string[]
  try {
    entries = await readdir(targetDir)
  } catch {
    return
  }
  for (const name of entries) {
    if (name.startsWith('.s1-') || name === 'data') continue
    await rm(join(targetDir, name), { recursive: true, force: true })
  }
}

export async function generateIntegrity(appDir: string): Promise<MiniAppIntegrity> {
  const allFiles = await collectFiles(appDir)
  const files: Record<string, string> = {}
  for (const rel of allFiles) {
    if (rel === INTEGRITY_FILE || rel === INSTALL_META_FILE || rel === PREAPPROVED_FILE) continue
    const data = await readFile(join(appDir, rel))
    files[rel] = sha256Hex(data)
  }
  return { files }
}

export async function verifyIntegrity(appDir: string): Promise<{ ok: boolean; errors: string[] }> {
  let integrity: MiniAppIntegrity
  try {
    integrity = JSON.parse(await readFile(join(appDir, INTEGRITY_FILE), 'utf-8')) as MiniAppIntegrity
  } catch {
    return { ok: false, errors: ['integrity.json not found or invalid'] }
  }
  if (!integrity || typeof integrity !== 'object' || !integrity.files || typeof integrity.files !== 'object') {
    return { ok: false, errors: ['integrity.json missing files map'] }
  }
  const errors: string[] = []
  for (const [rel, expectedHash] of Object.entries(integrity.files)) {
    try {
      const data = await readFile(join(appDir, rel))
      if (sha256Hex(data) !== expectedHash) {
        errors.push(`hash mismatch: ${rel}`)
      }
    } catch {
      errors.push(`missing file: ${rel}`)
    }
  }
  const currentFiles = await collectFiles(appDir)
  for (const rel of currentFiles) {
    if (rel === INTEGRITY_FILE || rel === INSTALL_META_FILE || rel === PREAPPROVED_FILE) continue
    if (!(rel in integrity.files)) {
      errors.push(`unexpected file: ${rel}`)
    }
  }
  return { ok: errors.length === 0, errors }
}

interface UploadState {
  path: string
  bytesWritten: number
  total: number
  sha256?: string
}

export class MiniAppPackager {
  private readonly superoneHome: string
  private readonly stateStore: MiniAppStateStore
  private readonly uploads = new Map<string, UploadState>()
  private readonly stagingBaseDir: string

  constructor(opts: { superoneHome: string; stateStore: MiniAppStateStore; stagingBaseDir?: string }) {
    this.superoneHome = opts.superoneHome
    this.stateStore = opts.stateStore
    this.stagingBaseDir = opts.stagingBaseDir ?? join(tmpdir(), 'superone-miniapp-staging')
  }

  private userAppsDir(): string {
    return join(this.superoneHome, 'apps')
  }

  private resolveInstallRoot(projectDir: string | null): string {
    return projectDir ? join(projectDir, '.superone', 'apps') : this.userAppsDir()
  }

  async uploadPackageChunk(input: {
    uploadId: string
    offset: number
    total: number
    sha256?: string
    chunkBase64: string
    final: boolean
    fileName?: string
  }): Promise<{ ok: true; bytesWritten: number; stagedPath?: string }> {
    if (!UPLOAD_ID_RE.test(input.uploadId)) {
      throw new Error('Invalid uploadId')
    }
    if (!Number.isInteger(input.total) || input.total < 0 || input.total > MAX_PACKAGE_BYTES) {
      throw new Error('Invalid total package size')
    }
    if (!Number.isInteger(input.offset) || input.offset < 0) {
      throw new Error('Invalid chunk offset')
    }
    const chunk = Buffer.from(input.chunkBase64, 'base64')
    if (input.offset + chunk.length > MAX_PACKAGE_BYTES || input.offset + chunk.length > input.total) {
      throw new Error('Upload exceeds declared package size')
    }

    let state = this.uploads.get(input.uploadId)
    if (!state) {
      if (input.offset !== 0) {
        throw new Error('Upload must start at offset 0')
      }
      await mkdir(this.stagingBaseDir, { recursive: true })
      const safeName = basename(input.fileName ?? `${input.uploadId}${S1APP_EXT}`).replace(/[^a-zA-Z0-9._-]/g, '_')
      const stagedPath = join(this.stagingBaseDir, `${input.uploadId}-${safeName}`)
      state = { path: stagedPath, bytesWritten: 0, total: input.total, sha256: input.sha256 }
      this.uploads.set(input.uploadId, state)
      await writeFile(stagedPath, Buffer.alloc(0))
    }

    if (input.offset !== state.bytesWritten) {
      throw new Error(`Upload offset mismatch: expected ${state.bytesWritten}, got ${input.offset}`)
    }
    if (input.sha256 && !state.sha256) {
      state.sha256 = input.sha256
    }

    const handle = await open(state.path, 'r+')
    try {
      await handle.write(chunk, 0, chunk.length, input.offset)
    } finally {
      await handle.close()
    }
    state.bytesWritten += chunk.length

    if (input.final) {
      if (state.bytesWritten !== state.total) {
        await rm(state.path, { force: true })
        this.uploads.delete(input.uploadId)
        throw new Error(`Incomplete upload: expected ${state.total} bytes, got ${state.bytesWritten}`)
      }
      if (state.sha256) {
        const full = await readFile(state.path)
        const actual = sha256Hex(full)
        if (actual !== state.sha256.toLowerCase()) {
          await rm(state.path, { force: true })
          this.uploads.delete(input.uploadId)
          throw new Error(`Upload SHA-256 mismatch: expected ${state.sha256}, got ${actual}`)
        }
      }
      return { ok: true, bytesWritten: state.bytesWritten, stagedPath: state.path }
    }

    return { ok: true, bytesWritten: state.bytesWritten }
  }

  async packApp(appDir: string, outputDir: string): Promise<MiniAppPackResult> {
    const raw = await readFile(join(appDir, 'manifest.json'), 'utf-8')
    const parsed = parseManifest(JSON.parse(raw))
    if (!parsed.ok) {
      throw new Error(`Invalid manifest:\n${parsed.errors.join('\n')}`)
    }
    const manifest = parsed.manifest
    await assertRuntimeEntries(appDir, manifest)
    if (!manifest.version) {
      throw new Error('manifest.version is required for packaging')
    }
    const tmpDir = join(tmpdir(), `s1app-pack-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
    await cp(appDir, tmpDir, { recursive: true })
    try {
      const cleanManifest = JSON.parse(await readFile(join(tmpDir, 'manifest.json'), 'utf-8')) as Record<string, unknown>
      delete cleanManifest.isDev
      cleanManifest.apiVersion = 2
      await writeFile(join(tmpDir, 'manifest.json'), JSON.stringify(cleanManifest, null, 2))
      const integrity = await generateIntegrity(tmpDir)
      await writeFile(join(tmpDir, INTEGRITY_FILE), JSON.stringify(integrity, null, 2))
      const filePaths = await collectFiles(tmpDir)
      const entries: ZipInputEntry[] = []
      for (const rel of filePaths) {
        if (rel === PREAPPROVED_FILE || rel === INSTALL_META_FILE) continue
        entries.push({ path: rel, data: await readFile(join(tmpDir, rel)) })
      }
      const outputPath = join(outputDir, `${manifest.appId}-${manifest.version}${S1APP_EXT}`)
      await writeZipFile(outputPath, entries)
      return { outputPath, manifest, fileCount: entries.length }
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  }

  async previewApp(input: { packagePath?: string; uploadId?: string }): Promise<MiniAppPreviewResult> {
    const sourcePath = input.uploadId ? this.uploads.get(input.uploadId)?.path : input.packagePath
    if (!sourcePath) {
      throw new Error('Package path or completed uploadId is required')
    }
    const tmpDir = join(tmpdir(), `s1app-install-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
    try {
      await extractZip(sourcePath, tmpDir)
      const raw = await readFile(join(tmpDir, 'manifest.json'), 'utf-8')
      const parsed = parseManifest(JSON.parse(raw))
      if (!parsed.ok) {
        throw new Error(`Invalid manifest in package:\n${parsed.errors.join('\n')}`)
      }
      const manifest = parsed.manifest
      if (!manifest.version) {
        throw new Error('manifest.version is required for installation')
      }
      const integrityResult = await verifyIntegrity(tmpDir)
      if (!integrityResult.ok) {
        throw new Error(`Integrity check failed:\n${integrityResult.errors.join('\n')}`)
      }
      await assertRuntimeEntries(tmpDir, manifest)
      let existingVersion: string | undefined
      try {
        const meta = JSON.parse(
          await readFile(join(this.userAppsDir(), manifest.appId, INSTALL_META_FILE), 'utf-8'),
        ) as MiniAppInstallMeta
        existingVersion = meta.version
      } catch { /* no installed meta yet */ }
      if (input.uploadId) {
        await rm(sourcePath, { force: true })
        this.uploads.delete(input.uploadId)
      }
      return { manifest, tempDir: tmpDir, existingVersion }
    } catch (error) {
      await rm(tmpDir, { recursive: true, force: true })
      throw error
    }
  }

  async confirmInstall(
    tempDir: string,
    projectDir: string | null,
    preapprovedTools?: string[],
  ): Promise<MiniAppInstallResult> {
    try {
      const parsed = parseManifest(JSON.parse(await readFile(join(tempDir, 'manifest.json'), 'utf-8')))
      if (!parsed.ok) {
        throw new Error(`Invalid staged manifest:\n${parsed.errors.join('\n')}`)
      }
      const manifest = parsed.manifest
      const targetDir = join(this.resolveInstallRoot(projectDir), manifest.appId)
      let upgraded = false
      try {
        const existing = JSON.parse(await readFile(join(targetDir, INSTALL_META_FILE), 'utf-8')) as MiniAppInstallMeta
        upgraded = existing.version !== manifest.version
      } catch { /* no installed meta yet */ }
      if (upgraded) {
        await clearTargetPreservingUserData(targetDir)
      }
      await mkdir(targetDir, { recursive: true })
      await cp(tempDir, targetDir, { recursive: true })
      const meta: MiniAppInstallMeta = {
        appId: manifest.appId,
        version: manifest.version ?? '0.0.0',
        installedAt: new Date().toISOString(),
        source: 'local',
        integrityVerified: true,
      }
      await writeFile(join(targetDir, INSTALL_META_FILE), JSON.stringify(meta, null, 2))
      if (preapprovedTools?.length) {
        await writeFile(join(targetDir, PREAPPROVED_FILE), JSON.stringify({ tools: preapprovedTools }, null, 2))
      }
      return {
        entry: { id: manifest.appId, manifest, installDir: targetDir },
        meta,
        upgraded,
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  }

  async cancelInstall(tempDir: string): Promise<void> {
    await rm(tempDir, { recursive: true, force: true })
  }

  async uninstallApp(appId: string, projectDir: string | null, scope: 'user' | 'project'): Promise<void> {
    assertValidAppId(appId)
    const root = scope === 'project' ? this.resolveInstallRoot(projectDir) : this.userAppsDir()
    const targetDir = join(root, appId)
    if (!(await dirExists(targetDir))) {
      throw new Error(`App not installed: ${appId}`)
    }
    this.stateStore.closeApp(appId)
    await rm(targetDir, { recursive: true, force: true })
  }

  async getInstallMeta(appId: string, projectDir: string | null): Promise<MiniAppInstallMeta | null> {
    assertValidAppId(appId)
    const candidates = projectDir
      ? [join(this.resolveInstallRoot(projectDir), appId), join(this.userAppsDir(), appId)]
      : [join(this.userAppsDir(), appId)]
    for (const dir of candidates) {
      try {
        return JSON.parse(await readFile(join(dir, INSTALL_META_FILE), 'utf-8')) as MiniAppInstallMeta
      } catch { /* this install dir has no meta */ }
    }
    return null
  }

  private async resolvePublicDir(basePath: string): Promise<string | null> {
    if (basename(basePath) !== 'dist') return null
    const publicDir = join(dirname(basePath), 'public')
    return (await dirExists(publicDir)) ? publicDir : null
  }

  async getPreapproved(appId: string): Promise<string[]> {
    return this.getPreapprovedByPath(join(this.userAppsDir(), assertValidAppId(appId)))
  }

  async getPreapprovedByPath(basePath: string): Promise<string[]> {
    try {
      const data = JSON.parse(await readFile(join(basePath, PREAPPROVED_FILE), 'utf-8')) as { tools?: unknown }
      return Array.isArray(data.tools) ? data.tools.filter((t): t is string => typeof t === 'string') : []
    } catch {
      const publicDir = await this.resolvePublicDir(basePath)
      if (!publicDir) return []
      try {
        const data = JSON.parse(await readFile(join(publicDir, PREAPPROVED_FILE), 'utf-8')) as { tools?: unknown }
        return Array.isArray(data.tools) ? data.tools.filter((t): t is string => typeof t === 'string') : []
      } catch {
        return []
      }
    }
  }

  async setPreapproved(appId: string, tools: string[]): Promise<string[]> {
    const clean = [...new Set(tools.filter((t) => typeof t === 'string' && t.length > 0))]
    await this.setPreapprovedByPath(join(this.userAppsDir(), assertValidAppId(appId)), clean)
    return clean
  }

  async setPreapprovedByPath(basePath: string, tools: string[]): Promise<void> {
    await mkdir(basePath, { recursive: true })
    const json = JSON.stringify({ tools }, null, 2)
    if (tools.length === 0) {
      await rm(join(basePath, PREAPPROVED_FILE), { force: true })
    } else {
      await writeFile(join(basePath, PREAPPROVED_FILE), json)
    }
    const publicDir = await this.resolvePublicDir(basePath)
    if (publicDir) {
      if (tools.length === 0) {
        await rm(join(publicDir, PREAPPROVED_FILE), { force: true })
      } else {
        await writeFile(join(publicDir, PREAPPROVED_FILE), json)
      }
    }
  }
}
