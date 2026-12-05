/**
 * Read-only access to any absolute file path on the serving host, for paths
 * outside the project and sync zone (temp files, worktrees). The names predate
 * that widening and stay for wire compatibility.
 */
export const TEMP_FILE_RPC_METHODS = {
  stat: 'fs.statTempFile',
  read: 'fs.readTempFile',
} as const

export interface TempFileStatResult {
  exists: boolean
  size: number
  mtimeMs: number
}

export interface TempFileReadRequest {
  path: string
  offset: number
  maxBytes: number
}

export interface TempFileReadResult {
  chunk: string
  total: number
  mtimeMs: number
  eof: boolean
}

/** Leaves room for base64 and the envelope within the RPC frame budget. */
export const TEMP_FILE_CHUNK_BYTES = 4 * 1024 * 1024
