/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { prepareRemoteDragOut, remoteDownloadUrl, resetRemoteDragOut } from './remote-drag-out'

const root = 'remote:c1:/work/app'

describe('remoteDownloadUrl', () => {
  beforeEach(() => {
    resetRemoteDragOut()
    ;(window as unknown as { app: unknown }).app = { remoteDragDownloadBase: vi.fn(async () => 'http://127.0.0.1:9/s3cret') }
  })

  it('is null until the prefix has arrived', () => {
    expect(remoteDownloadUrl({ folder: root, path: 'a.ts', isDirectory: false })).toBeNull()
  })

  it('names a file as itself and a folder as a zip', async () => {
    prepareRemoteDragOut()
    await vi.waitFor(() => expect(remoteDownloadUrl({ folder: root, path: 'a.ts', isDirectory: false })).not.toBeNull())
    expect(remoteDownloadUrl({ folder: root, path: 'src/a b.ts', isDirectory: false }))
      .toBe(`application/octet-stream:a b.ts:http://127.0.0.1:9/s3cret?key=${encodeURIComponent(`${root}/src/a b.ts`)}`)
    expect(remoteDownloadUrl({ folder: root, path: 'docs', isDirectory: true }))
      .toBe(`application/zip:docs.zip:http://127.0.0.1:9/s3cret?key=${encodeURIComponent(`${root}/docs`)}`)
  })

  it('leaves out a name holding the field separator', async () => {
    prepareRemoteDragOut()
    await vi.waitFor(() => expect(remoteDownloadUrl({ folder: root, path: 'a.ts', isDirectory: false })).not.toBeNull())
    expect(remoteDownloadUrl({ folder: root, path: 'a:b.ts', isDirectory: false })).toBeNull()
  })
})
