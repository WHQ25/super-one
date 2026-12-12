/**
 * Serves remote tree rows to Chromium's `DownloadURL` drag-out, so a row
 * dropped on Finder or the desktop is fetched only once it lands. A file comes
 * through the preview cache; a directory streams as a zip.
 *
 * Loopback is reachable by every local process, so each URL carries a random
 * secret minted per app run.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream, ReadStream } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { ZipArchive } from 'archiver'
import log from '../logger'
import type { EnvironmentHost } from './environment-host'
import { openRemotePath } from './remote-file-tree'

let base: Promise<string> | null = null

/** `http://127.0.0.1:<port>/<secret>`; append `?key=<remote path key>`. */
export function remoteDragDownloadBase(host: () => EnvironmentHost): Promise<string> {
  base ??= start(host).catch((err) => {
    base = null
    throw err
  })
  return base
}

function start(host: () => EnvironmentHost): Promise<string> {
  const secret = randomBytes(32).toString('base64url')
  const expected = Buffer.from(`/${secret}`)
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const path = Buffer.from(url.pathname)
    const key = url.searchParams.get('key')
    if (req.method !== 'GET' || path.length !== expected.length || !timingSafeEqual(path, expected) || !key) {
      res.writeHead(404).end()
      return
    }
    void serve(host(), key, res).catch((err) => {
      log.warn('[remote-drag-download] failed:', (err as Error).message)
      if (res.headersSent) res.destroy()
      else res.writeHead(502).end()
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') return reject(new Error('no loopback port'))
      resolve(`http://127.0.0.1:${address.port}/${secret}`)
    })
  })
}

async function serve(host: EnvironmentHost, key: string, res: ServerResponse): Promise<void> {
  const entry = await openRemotePath(host, key)
  if (!entry.isDirectory) {
    await entry.walk({
      // pipeline rejects and closes the file when the client goes away mid-transfer.
      file: (_sub, localPath) => {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
        return pipeline(createReadStream(localPath), res)
      },
    })
    return
  }
  const zip = new ZipArchive({ zlib: { level: 6 } })
  res.writeHead(200, { 'Content-Type': 'application/zip' })
  zip.pipe(res)
  // An abandoned drop: stop zipping and fail the entry waiting on archiver.
  const gone = new Promise<never>((_resolve, reject) => {
    res.once('close', () => {
      if (res.writableFinished) return
      zip.abort()
      reject(new Error('client closed the download'))
    })
  })
  gone.catch(() => {})
  // Strictly one entry at a time, directories included, so each `entry` event
  // belongs to the append just made and the next file is fetched only after
  // this one is in the archive: a cache eviction cannot pull a copy mid-read.
  const add = (source: Buffer | ReadStream, name: string): Promise<void> => Promise.race([
    new Promise<void>((resolve, reject) => {
      zip.once('error', reject)
      zip.once('entry', () => {
        zip.off('error', reject)
        resolve()
      })
      zip.append(source, { name })
    }),
    gone,
  ]).catch((err: unknown) => {
    if (source instanceof ReadStream) source.destroy()
    throw err
  })
  await entry.walk({
    directory: (sub) => (sub ? add(Buffer.alloc(0), `${entry.name}/${sub}/`) : undefined),
    file: (sub, localPath) => add(createReadStream(localPath), `${entry.name}/${sub}`),
  })
  await Promise.race([zip.finalize(), gone])
}
