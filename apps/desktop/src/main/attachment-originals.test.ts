import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentIpcChannels } from '@superone/shared/agent-types'

const f = vi.hoisted(() => ({ root: '', session: vi.fn(), wake: vi.fn(), zone: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => f.root }, ipcMain: { handle: vi.fn() } }))
vi.mock('./db/database', async () => (await import('../test/fixtures/delivery-db')).deliveryDatabase())
vi.mock('./environment/environment-host', () => ({ getEnvironmentHost: () => ({ getSession: f.session, getSyncZone: f.zone, artifactTransfers: { wake: f.wake } }) }))
import { advanceDelivery, claimDelivery, findDeliveryByPath } from './db/db-session-deliveries'
import { attachmentOriginalStatus, mirrorWindowMessageAttachments, nodeAttachmentOriginal, stageAttachmentOriginal, stageRemoteFile } from './attachment-originals'
import { mintHolder } from './environment/delivery-holders'
import { resetDeliveryDatabase } from '../test/fixtures/delivery-db'

const previousAttachmentsDir = process.env.SUPERONE_ATTACHMENTS_DIR
const bytes = new Uint8Array(Buffer.from('full-size image'))
const zone = { syncRoot: '/node/sync', os: 'linux' as const }

beforeEach(() => {
  vi.clearAllMocks(); resetDeliveryDatabase()
  f.root = mkdtempSync(join(tmpdir(), 'attachment-originals-'))
  process.env.SUPERONE_ATTACHMENTS_DIR = join(f.root, 'attachments')
  f.session.mockResolvedValue({ projectId: 'project' })
  f.zone.mockReturnValue(zone)
})
afterEach(() => {
  if (previousAttachmentsDir === undefined) delete process.env.SUPERONE_ATTACHMENTS_DIR
  else process.env.SUPERONE_ATTACHMENTS_DIR = previousAttachmentsDir
  rmSync(f.root, { recursive: true, force: true })
})

it('keeps a local original where it is, or beside the turn attachments when pasted', async () => {
  const source = join(f.root, 'photo.png')
  writeFileSync(source, bytes)
  const request = { projectPath: '/repo', sessionId: 'local', name: 'photo.png', mimeType: 'image/png' }
  expect(await stageAttachmentOriginal({ ...request, sourcePath: source })).toEqual({ path: source })
  const pasted = await stageAttachmentOriginal({ ...request, bytes })
  expect(pasted.path.startsWith(join(f.root, 'attachments'))).toBe(true)
  expect(attachmentOriginalStatus(pasted.path)).toEqual({ state: 'ready' })
  rmSync(source)
  expect(attachmentOriginalStatus(source)).toEqual({ state: 'failed', retryable: false })
})

it('stages a remote original as a silent delivery and maps it to the node once it lands', async () => {
  const { path, nodePath } = await stageAttachmentOriginal({ projectPath: 'remote:node:/repo', sessionId: 'remote-session', name: 'photo.png', mimeType: 'image/png', bytes })
  expect(path).toContain(join('sync', 'remote-session', 'attachment'))
  expect(nodePath).toBe(`/node/sync/remote-session/attachment/${basename(path)}`)
  expect(readFileSync(path)).toEqual(Buffer.from(bytes))
  const row = findDeliveryByPath('remote-session', path)!
  expect(row).toMatchObject({ origin: 'attachment', phase: 'sealed', connectionId: 'node' })
  expect(f.wake).toHaveBeenCalledWith('node')
  expect(attachmentOriginalStatus(path)).toEqual({ state: 'uploading', progress: 0 })
  expect(() => nodeAttachmentOriginal('remote-session', path, zone)).toThrow('still uploading')

  const claimed = claimDelivery(row.deliveryId, { holder: null, epoch: row.epoch }, mintHolder())
  if (!claimed.ok) throw new Error('claim failed')
  let handle = claimed.handle
  for (const [from, to] of [['sealed', 'uploading'], ['uploading', 'committing'], ['committing', 'uploaded']] as const) {
    const step = advanceDelivery(handle, { from, to })
    if (!step.ok) throw new Error(`advance ${from} failed`)
    handle = step.handle
  }
  expect(attachmentOriginalStatus(path)).toEqual({ state: 'ready' })
  expect(nodeAttachmentOriginal('remote-session', path, zone)).toMatch(/^\/node\/sync\/remote-session\/attachment\/.+-photo\.png$/)
  expect(() => nodeAttachmentOriginal('other-session', path, zone)).toThrow('another session')
})

it('treats a remote zone file with no delivery as one that will never reach the node', async () => {
  const { path } = await stageAttachmentOriginal({ projectPath: 'remote:node:/repo', sessionId: 'remote-session', name: 'photo.png', mimeType: 'image/png', bytes })
  const stray = join(path, '..', 'stray.png')
  writeFileSync(stray, bytes)
  expect(attachmentOriginalStatus(stray)).toEqual({ state: 'failed', retryable: false })
  expect(() => nodeAttachmentOriginal('remote-session', stray, zone)).toThrow('still uploading')
})

it('maps a window attachment onto the local zone file and drops a path this desktop cannot read', async () => {
  const { path } = await stageAttachmentOriginal({ projectPath: 'remote:node:/repo', sessionId: 'remote-session', name: 'photo.png', mimeType: 'image/png', bytes })
  const nodePath = `/node/sync/remote-session/attachment/${basename(path)}`
  const message = {
    id: 'u', role: 'user' as const, status: 'complete' as const, createdAt: '', providerId: 'claude',
    content: [{ type: 'image' as const, name: 'photo.png', id: 'a' }],
    attachments: [{ id: 'a', name: 'photo.png', mimeType: 'image/png', base64: '', preview: true as const, originalPath: nodePath }],
  }
  const mirrored = mirrorWindowMessageAttachments(message, zone, 'remote-session')
  expect(mirrored.attachments?.[0].originalPath).toBe(path)
  expect(mirrorWindowMessageAttachments(mirrored, zone, 'remote-session').attachments?.[0].originalPath).toBe(path)

  const missing = mirrorWindowMessageAttachments({
    ...message,
    attachments: [{ ...message.attachments[0], originalPath: '/node/sync/remote-session/attachment/missing.png' }],
  }, zone, 'remote-session')
  expect(missing.attachments?.[0].originalPath).toBeUndefined()

  const foreign = mirrorWindowMessageAttachments({
    ...message,
    attachments: [{ ...message.attachments[0], originalPath: '/etc/passwd' }],
  }, null, 'remote-session')
  expect(foreign.attachments?.[0].originalPath).toBeUndefined()
  const plain = { ...message, attachments: [{ id: 'a', name: 'photo.png', mimeType: 'image/png', base64: '' }] }
  expect(mirrorWindowMessageAttachments(plain, zone, 'remote-session')).toBe(plain)
})

it('refuses to stage into a remote session the node does not have', async () => {
  f.session.mockResolvedValue(null)
  await expect(stageAttachmentOriginal({ projectPath: 'remote:node:/repo', sessionId: 'draft', name: 'photo.png', mimeType: 'image/png', bytes }))
    .rejects.toThrow('does not exist')
  expect(existsSync(join(f.root, 'sync', 'draft', 'attachment'))).toBe(false)
})

it('stages any file for a remote session under its own name and returns the node path', async () => {
  const source = join(f.root, '季度 报告:v2.xlsx')
  writeFileSync(source, 'spreadsheet')
  const staged = await stageRemoteFile({ projectPath: 'remote:node:/repo', sessionId: 'remote-session', sourcePath: source })
  expect(basename(staged.path)).toBe('季度_报告_v2.xlsx')
  expect(readFileSync(staged.path, 'utf8')).toBe('spreadsheet')
  const tag = basename(join(staged.path, '..'))
  expect(staged.nodePath).toBe(`/node/sync/remote-session/attachment/${tag}/季度_报告_v2.xlsx`)
  expect(findDeliveryByPath('remote-session', staged.path)).toMatchObject({ origin: 'attachment', phase: 'sealed', connectionId: 'node' })
  expect(f.wake).toHaveBeenCalledWith('node')
  expect(attachmentOriginalStatus(staged.path)).toEqual({ state: 'uploading', progress: 0 })
  // Sealed and released, so the transfer worker can take it.
  const row = findDeliveryByPath('remote-session', staged.path)!
  expect(claimDelivery(row.deliveryId, { holder: null, epoch: row.epoch }, mintHolder()).ok).toBe(true)
  // A second drop of the same file is a new upload, not a clash.
  const again = await stageRemoteFile({ projectPath: 'remote:node:/repo', sessionId: 'remote-session', sourcePath: source })
  expect(again.path).not.toBe(staged.path)
})

it('keeps the extension of a long file name', async () => {
  const source = join(f.root, `${'a'.repeat(200)}.tar.gz`)
  writeFileSync(source, 'x')
  const staged = await stageRemoteFile({ projectPath: 'remote:node:/repo', sessionId: 'remote-session', sourcePath: source })
  expect(basename(staged.path)).toHaveLength(120)
  expect(basename(staged.path).endsWith('a.gz')).toBe(true)
})

it('refuses a folder, a local session, and a node without a sync zone', async () => {
  const source = join(f.root, 'notes.txt')
  writeFileSync(source, 'notes')
  const request = { projectPath: 'remote:node:/repo', sessionId: 'remote-session', sourcePath: source }
  await expect(stageRemoteFile({ ...request, sourcePath: f.root })).rejects.toThrow('Only files')
  await expect(stageRemoteFile({ ...request, projectPath: '/repo' })).rejects.toThrow('remote session')
  await expect(stageRemoteFile({ ...request, sourcePath: 'notes.txt' })).rejects.toThrow('Invalid file')
  f.zone.mockReturnValue(null)
  await expect(stageRemoteFile(request)).rejects.toThrow('cannot receive files')
  expect(existsSync(join(f.root, 'sync', 'remote-session', 'attachment'))).toBe(false)
})

it('registers its channels', async () => {
  const { ipcMain } = await import('electron')
  const { registerAttachmentOriginalsIpc } = await import('./attachment-originals')
  registerAttachmentOriginalsIpc()
  expect(vi.mocked(ipcMain.handle).mock.calls.map(([channel]) => channel)).toEqual([
    AgentIpcChannels.STAGE_ATTACHMENT_ORIGINAL, AgentIpcChannels.ATTACHMENT_ORIGINAL_STATUS,
    AgentIpcChannels.STAGE_REMOTE_FILE, AgentIpcChannels.RETRY_ATTACHMENT_ORIGINAL,
  ])
})
