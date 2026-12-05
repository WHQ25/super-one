import { closeSync, constants, existsSync, fstatSync, openSync, readSync, statSync, type Stats } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { TEMP_FILE_CHUNK_BYTES, TEMP_FILE_RPC_METHODS, OPERATION_SCOPES, type TempFileStatResult, type TempFileReadResult } from '@superone/shared/environment'
import { resolveRealPath } from '../fs/path-security'
import { asRecord, mapThrown, requireScopes, type RpcHandlerTable } from './rpc-helpers'
import type { RpcContext } from './rpc-context'

/**
 * Any absolute path on the node, resolved through symlinks. A client with
 * `workspace:read` is the node owner's paired device or mesh member, which can
 * already run commands there; a project-root fence only hid worktrees and other
 * files the agent links from the chat.
 */
function absolutePath(value: unknown): string {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0')) {
    throw Object.assign(new Error('absolute path required'), { code: 'invalid_argument' })
  }
  const candidate = resolve(value)
  return existsSync(candidate) ? resolveRealPath(candidate) : candidate
}

function fileStat(st: Stats): TempFileStatResult {
  if (!st.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'invalid_argument' })
  return { exists: true, size: Number(st.size), mtimeMs: Number(st.mtimeMs) }
}

export const TEMP_FILE_HANDLERS: RpcHandlerTable<RpcContext> = {
  [TEMP_FILE_RPC_METHODS.stat]: (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
    if (denied) return denied
    try {
      return { result: fileStat(statSync(absolutePath(asRecord(payload).path))) }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return { result: { exists: false, size: 0, mtimeMs: 0 } satisfies TempFileStatResult }
      }
      return mapThrown(err)
    }
  },
  [TEMP_FILE_RPC_METHODS.read]: (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    if (!Number.isSafeInteger(p.offset) || (p.offset as number) < 0 ||
        !Number.isSafeInteger(p.maxBytes) || (p.maxBytes as number) <= 0) {
      return { error: { code: 'invalid_argument', message: 'offset and maxBytes must be non-negative and positive integers respectively' } }
    }
    try {
      const path = absolutePath(p.path)
      // Nonblocking avoids hanging main on a named pipe.
      const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
      try {
        const st = fileStat(fstatSync(fd))
        const offset = p.offset as number
        const bytes = Buffer.alloc(Math.min(p.maxBytes as number, TEMP_FILE_CHUNK_BYTES, Math.max(0, st.size - offset)))
        const count = bytes.length ? readSync(fd, bytes, 0, bytes.length, offset) : 0
        return { result: { chunk: bytes.subarray(0, count).toString('base64'), total: st.size, mtimeMs: st.mtimeMs, eof: offset + count >= st.size } satisfies TempFileReadResult }
      } finally {
        closeSync(fd)
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { error: { code: 'not_found', message: 'file not found' } }
      return mapThrown(err)
    }
  },
}
