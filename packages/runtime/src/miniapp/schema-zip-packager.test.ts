import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseDevLink, parseDevRegistryFile, parseManifest } from './schema'
import { createZipBuffer, extractZip, isUnsafeZipEntryPath, readZipBuffer, writeZipFile } from './zip'
import { MiniAppPackager, verifyIntegrity } from './packager'
import { MiniAppStateStore } from './state'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('miniapp schema validators', () => {
  it('accepts valid v2 manifest and defaults apiVersion to 2', () => {
    const result = parseManifest({
      appId: 'demo_app-1',
      name: 'Demo App',
      main: 'dist/node.js',
      version: '1.0.0',
      templates: { preview: 'preview.html' },
      tools: [{
        name: 'run_check',
        description: 'Run check',
        inputSchema: { type: 'object', properties: { target: { type: 'string' } } },
        standalone: true,
        renderer: { result: { template: 'preview' } },
      }],
      permissions: { network: [{ domain: 'example.com', reason: 'fetch data' }] },
      toolSlug: 'legacy-ignored',
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.manifest.apiVersion).toBe(2)
      expect(result.manifest.tools?.[0]?.renderer?.result?.autoExpand).toBe(false)
    }
  })

  it('rejects apiVersion 1 and removed v1 manifest keys', () => {
    const v1 = parseManifest({ appId: 'old', name: 'Old', main: 'node.js', apiVersion: 1 })
    expect(v1.ok).toBe(false)
    if (!v1.ok) {
      expect(v1.errors.some((err) => err.includes('Mini-App API v1 is no longer supported'))).toBe(true)
    }

    const legacy = parseManifest({ appId: 'old', name: 'Old', main: 'node.js', webview: {} })
    expect(legacy.ok).toBe(false)
    if (!legacy.ok) {
      expect(legacy.errors.some((err) => err.includes('removed in Mini-App API v2'))).toBe(true)
    }
  })

  it('validates dev-link and dev-registry files', () => {
    expect(parseDevLink({})).toEqual({ ok: true, devLink: { enabled: true } })
    expect(parseDevLink({ enabled: false })).toEqual({ ok: true, devLink: { enabled: false } })
    expect(parseDevLink({ extra: true }).ok).toBe(false)
    expect(parseDevRegistryFile({ version: 1, apps: [] })).toEqual({ ok: true, file: { version: 1, apps: [] } })
    expect(parseDevRegistryFile({ version: 2, apps: [] }).ok).toBe(false)
  })
})

describe('pure-Node zip helper', () => {
  it('roundtrips stored and deflated entries with UTF-8 paths', () => {
    const zip = createZipBuffer([
      { path: 'small.txt', data: Buffer.from('hi') },
      { path: 'dir/笔记.txt', data: Buffer.from('hello '.repeat(200)) },
    ])
    const entries = readZipBuffer(zip)
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({ path: 'small.txt', isDirectory: false })
    expect(entries[0]!.data.toString('utf-8')).toBe('hi')
    expect(entries[1]).toMatchObject({ path: 'dir/笔记.txt', isDirectory: false })
    expect(entries[1]!.data.toString('utf-8')).toBe('hello '.repeat(200))
  })

  it('rejects zip-slip paths on extraction', async () => {
    const dir = await makeTempDir('s1-zip-')
    expect(isUnsafeZipEntryPath('../escape.txt', dir)).toBe(true)
    expect(isUnsafeZipEntryPath('/etc/passwd', dir)).toBe(true)
    expect(isUnsafeZipEntryPath('C:\\Windows\\system32', dir)).toBe(true)
    expect(isUnsafeZipEntryPath('safe/file.txt', dir)).toBe(false)

    const badZip = createZipBuffer([{ path: 'good.txt', data: Buffer.from('ok') }])
    const badPath = join(dir, 'bad.zip')
    await writeZipFile(badPath, [{ path: 'safe/ok.txt', data: Buffer.from('ok') }])
    const dest = join(dir, 'out')
    await extractZip(badPath, dest)
    expect(await readFile(join(dest, 'safe/ok.txt'), 'utf-8')).toBe('ok')
    expect(badZip.length).toBeGreaterThan(0)

    const patched = Buffer.from(badZip)
    const nameOffset = patched.indexOf(Buffer.from('good.txt'))
    expect(nameOffset).toBeGreaterThan(0)
    patched.write('../p.txt', nameOffset, 'utf-8')
    const cdOffset = patched.lastIndexOf(Buffer.from('good.txt'))
    patched.write('../p.txt', cdOffset, 'utf-8')
    const slipZip = join(dir, 'slip.zip')
    await writeFile(slipZip, patched)
    await expect(extractZip(slipZip, join(dir, 'slip-out'))).rejects.toThrow(/Unsafe zip entry path/)
  })
})

describe('MiniAppPackager', () => {
  it('packs, uploads in chunks with SHA-256 verification, previews, installs, upgrades, and uninstalls', async () => {
    const root = await makeTempDir('s1-pack-')
    const home = join(root, 'home')
    const src = join(root, 'src')
    const out = join(root, 'out')
    await mkdir(src, { recursive: true })
    await writeFile(join(src, 'manifest.json'), JSON.stringify({
      appId: 'pkg-demo',
      name: 'Pkg Demo',
      main: 'node.js',
      version: '1.0.0',
      isDev: true,
    }))
    await writeFile(join(src, 'index.html'), '<h1>v1</h1>')
    await writeFile(join(src, 'node.js'), 'export function activate() {}')

    const stateStore = new MiniAppStateStore(home)
    const packager = new MiniAppPackager({ superoneHome: home, stateStore, stagingBaseDir: join(root, 'staging') })
    const packed = await packager.packApp(src, out)
    expect(packed.fileCount).toBe(4)

    const pkgBytes = await readFile(packed.outputPath)
    const sha256 = createHash('sha256').update(pkgBytes).digest('hex')
    const mid = Math.floor(pkgBytes.length / 2)

    await expect(packager.uploadPackageChunk({
      uploadId: 'bad-sha',
      offset: 0,
      total: pkgBytes.length,
      sha256: '0'.repeat(64),
      chunkBase64: pkgBytes.toString('base64'),
      final: true,
    })).rejects.toThrow(/SHA-256 mismatch/)

    await expect(packager.uploadPackageChunk({
      uploadId: 'bad-off',
      offset: 10,
      total: pkgBytes.length,
      chunkBase64: pkgBytes.subarray(10).toString('base64'),
      final: true,
    })).rejects.toThrow(/offset 0/)

    const c1 = await packager.uploadPackageChunk({
      uploadId: 'up-1',
      offset: 0,
      total: pkgBytes.length,
      sha256,
      chunkBase64: pkgBytes.subarray(0, mid).toString('base64'),
      final: false,
      fileName: 'pkg-demo.s1app',
    })
    expect(c1.bytesWritten).toBe(mid)

    const c2 = await packager.uploadPackageChunk({
      uploadId: 'up-1',
      offset: mid,
      total: pkgBytes.length,
      chunkBase64: pkgBytes.subarray(mid).toString('base64'),
      final: true,
    })
    expect(c2.stagedPath).toBeTruthy()

    const preview = await packager.previewApp({ uploadId: 'up-1' })
    expect(preview.manifest.appId).toBe('pkg-demo')
    expect(preview.manifest.isDev).toBeUndefined()
    expect(await verifyIntegrity(preview.tempDir)).toEqual({ ok: true, errors: [] })

    const installed = await packager.confirmInstall(preview.tempDir, null, ['tool_a'])
    expect(installed.upgraded).toBe(false)
    expect(await packager.getPreapproved('pkg-demo')).toEqual(['tool_a'])
    expect((await packager.getInstallMeta('pkg-demo', null))?.version).toBe('1.0.0')

    await mkdir(join(installed.entry.installDir, 'data'), { recursive: true })
    await writeFile(join(installed.entry.installDir, 'data', 'keep.txt'), 'persisted')

    await writeFile(join(src, 'manifest.json'), JSON.stringify({
      appId: 'pkg-demo',
      name: 'Pkg Demo',
      main: 'node.js',
      version: '2.0.0',
    }))
    await writeFile(join(src, 'index.html'), '<h1>v2</h1>')
    const packedV2 = await packager.packApp(src, out)
    const previewV2 = await packager.previewApp({ packagePath: packedV2.outputPath })
    expect(previewV2.existingVersion).toBe('1.0.0')
    const upgraded = await packager.confirmInstall(previewV2.tempDir, null)
    expect(upgraded.upgraded).toBe(true)
    expect(await readFile(join(upgraded.entry.installDir, 'data', 'keep.txt'), 'utf-8')).toBe('persisted')
    expect(await readFile(join(upgraded.entry.installDir, 'index.html'), 'utf-8')).toBe('<h1>v2</h1>')

    await packager.setPreapproved('pkg-demo', ['tool_b', 'tool_b'])
    expect(await packager.getPreapproved('pkg-demo')).toEqual(['tool_b'])

    await packager.uninstallApp('pkg-demo', null, 'user')
    await expect(packager.uninstallApp('pkg-demo', null, 'user')).rejects.toThrow(/not installed/)
  })
})
