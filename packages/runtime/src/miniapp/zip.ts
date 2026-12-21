import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'

const LFH_SIG = 0x04034b50
const CDH_SIG = 0x02014b50
const EOCD_SIG = 0x06054b50
const UTF8_FLAG = 0x0800
const METHOD_STORE = 0
const METHOD_DEFLATE = 8
const MAX_EOCD_SEARCH = 65535 + 22

const CRC_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
  let c = i
  for (let j = 0; j < 8; j++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  }
  CRC_TABLE[i] = c >>> 0
}

export function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export function isUnsafeZipEntryPath(entryPath: string, destDir: string): boolean {
  if (!entryPath || entryPath.includes('\0') || entryPath.startsWith('/') || entryPath.startsWith('\\')) {
    return true
  }
  if (/^[a-zA-Z]:/.test(entryPath)) return true
  const root = resolve(destDir)
  const target = resolve(join(root, entryPath))
  const rel = relative(root, target)
  return rel === '' || isAbsolute(rel) || rel.split(/[\\/]/).includes('..')
}

export interface ZipInputEntry {
  path: string
  data: Buffer
}

export function createZipBuffer(entries: readonly ZipInputEntry[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const normalizedPath = entry.path.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!normalizedPath || normalizedPath.split('/').includes('..') || normalizedPath.includes('\0')) {
      throw new Error(`Unsafe zip entry path: ${entry.path}`)
    }
    const nameBuf = Buffer.from(normalizedPath, 'utf-8')
    const raw = entry.data
    const crc = crc32(raw)
    const deflated = deflateRawSync(raw, { level: 9 })
    const useDeflate = deflated.length < raw.length
    const method = useDeflate ? METHOD_DEFLATE : METHOD_STORE
    const payload = useDeflate ? deflated : raw

    const lfh = Buffer.alloc(30)
    lfh.writeUInt32LE(LFH_SIG, 0)
    lfh.writeUInt16LE(20, 4)
    lfh.writeUInt16LE(UTF8_FLAG, 6)
    lfh.writeUInt16LE(method, 8)
    lfh.writeUInt16LE(0, 10)
    lfh.writeUInt16LE(0, 12)
    lfh.writeUInt32LE(crc, 14)
    lfh.writeUInt32LE(payload.length, 18)
    lfh.writeUInt32LE(raw.length, 22)
    lfh.writeUInt16LE(nameBuf.length, 26)
    lfh.writeUInt16LE(0, 28)

    localParts.push(lfh, nameBuf, payload)

    const cdh = Buffer.alloc(46)
    cdh.writeUInt32LE(CDH_SIG, 0)
    cdh.writeUInt16LE(20, 4)
    cdh.writeUInt16LE(20, 6)
    cdh.writeUInt16LE(UTF8_FLAG, 8)
    cdh.writeUInt16LE(method, 10)
    cdh.writeUInt16LE(0, 12)
    cdh.writeUInt16LE(0, 14)
    cdh.writeUInt32LE(crc, 16)
    cdh.writeUInt32LE(payload.length, 20)
    cdh.writeUInt32LE(raw.length, 24)
    cdh.writeUInt16LE(nameBuf.length, 28)
    cdh.writeUInt16LE(0, 30)
    cdh.writeUInt16LE(0, 32)
    cdh.writeUInt16LE(0, 34)
    cdh.writeUInt16LE(0, 36)
    cdh.writeUInt32LE(0, 38)
    cdh.writeUInt32LE(offset, 42)

    centralParts.push(cdh, nameBuf)
    offset += lfh.length + nameBuf.length + payload.length
  }

  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(EOCD_SIG, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralBuf, eocd])
}

export async function writeZipFile(outputPath: string, entries: readonly ZipInputEntry[]): Promise<void> {
  await mkdir(dirname(outputPath), { recursive: true })
  await writeFile(outputPath, createZipBuffer(entries))
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - MAX_EOCD_SEARCH)
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      const commentLen = buf.readUInt16LE(i + 20)
      if (i + 22 + commentLen === buf.length) return i
    }
  }
  return -1
}

export function readZipBuffer(buf: Buffer): Array<{ path: string; data: Buffer; isDirectory: boolean }> {
  const eocdOffset = findEocdOffset(buf)
  if (eocdOffset < 0) {
    throw new Error('Invalid zip archive: end-of-central-directory record not found')
  }
  const entryCount = buf.readUInt16LE(eocdOffset + 10)
  const cdSize = buf.readUInt32LE(eocdOffset + 12)
  const cdOffset = buf.readUInt32LE(eocdOffset + 16)
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('Invalid zip archive: central directory out of bounds')
  }

  const results: Array<{ path: string; data: Buffer; isDirectory: boolean }> = []
  let pos = cdOffset
  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== CDH_SIG) {
      throw new Error('Invalid zip archive: malformed central directory entry')
    }
    const method = buf.readUInt16LE(pos + 10)
    const expectedCrc = buf.readUInt32LE(pos + 16)
    const compressedSize = buf.readUInt32LE(pos + 20)
    const uncompressedSize = buf.readUInt32LE(pos + 24)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const localOffset = buf.readUInt32LE(pos + 42)
    const nameStart = pos + 46
    const nameEnd = nameStart + nameLen
    if (nameEnd + extraLen + commentLen > buf.length) {
      throw new Error('Invalid zip archive: central directory entry truncated')
    }
    const name = buf.subarray(nameStart, nameEnd).toString('utf-8')
    pos = nameEnd + extraLen + commentLen

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LFH_SIG) {
      throw new Error(`Invalid zip archive: malformed local header for ${name}`)
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26)
    const localExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > buf.length) {
      throw new Error(`Invalid zip archive: entry data truncated for ${name}`)
    }

    const isDirectory = name.endsWith('/')
    if (isDirectory) {
      results.push({ path: name, data: Buffer.alloc(0), isDirectory: true })
      continue
    }
    const compressed = buf.subarray(dataStart, dataEnd)
    let data: Buffer
    if (method === METHOD_STORE) {
      data = Buffer.from(compressed)
    } else if (method === METHOD_DEFLATE) {
      data = inflateRawSync(compressed)
    } else {
      throw new Error(`Unsupported zip compression method ${method} for ${name}`)
    }
    if (data.length !== uncompressedSize) {
      throw new Error(`Zip entry size mismatch for ${name}`)
    }
    if (crc32(data) !== expectedCrc) {
      throw new Error(`Zip entry CRC mismatch for ${name}`)
    }
    results.push({ path: name, data, isDirectory: false })
  }
  return results
}

export async function extractZip(zipPath: string, destDir: string): Promise<void> {
  const buf = await readFile(zipPath)
  const entries = readZipBuffer(buf)
  const root = resolve(destDir)
  for (const entry of entries) {
    if (isUnsafeZipEntryPath(entry.path, root)) {
      throw new Error(`Unsafe zip entry path: ${entry.path}`)
    }
  }
  await mkdir(root, { recursive: true })
  for (const entry of entries) {
    const target = resolve(join(root, entry.path))
    if (entry.isDirectory) {
      await mkdir(target, { recursive: true })
    } else {
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, entry.data)
    }
  }
}
