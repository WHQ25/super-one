/**
 * Authenticated RPC command envelopes and receipts.
 * Mutating operations carry a client-generated idempotency key.
 */

export interface RpcCommandEnvelope<T = unknown> {
  protocolVersion: number
  requestId: string
  /** Required for mutating operations; omitted for pure reads. */
  idempotencyKey?: string
  environmentId: string
  method: string
  payload: T
  /**
   * Members the sender says this call came through before it, the first
   * caller first. The sender is authenticated; this list is its word only.
   * A host logs it and never authorizes by it.
   */
  reported?: string[]
  /**
   * The mesh this call is made in. A paired connection serves every mesh both
   * ends are in, so the sender names one; the host refuses a mesh this
   * connection is not bound in. Without it the call is in the mesh bound last.
   */
  meshId?: string
}

const REPORTED_CHAIN_LIMIT = 16

/** A reported chain as far as it can be logged: member keys, a bounded list. Anything else reads as none. */
export function readReportedChain(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > REPORTED_CHAIN_LIMIT) return []
  return value.every((item) => typeof item === 'string' && /^[0-9a-f]{8,128}$/i.test(item)) ? value.map((item: string) => item.toLowerCase()) : []
}

/** The chain a member reports when it sends a caller's call on: what the caller reported, then the caller. */
export function extendReportedChain(reported: readonly string[] | undefined, caller: string): string[] {
  return [...reported ?? [], caller.toLowerCase()].slice(-REPORTED_CHAIN_LIMIT)
}

/**
 * The member a reported chain says the call started at: its first entry.
 * Null for no chain, and for one at its length limit, where earlier callers
 * may have been cut off.
 */
export function reportedOrigin(reported: readonly string[] | undefined): string | null {
  if (!reported || reported.length === 0 || reported.length >= REPORTED_CHAIN_LIMIT) return null
  return reported[0]!
}

export interface RpcCommandReceipt<T = unknown> {
  requestId: string
  /** Echo of the idempotency key when present. */
  idempotencyKey?: string
  environmentId: string
  /** Wall-clock ms when the node committed the result. */
  committedAt: number
  /** Highest event sequence allocated by this command (decimal string), if any. */
  maxSequence?: string
  result: T
}

export type RpcErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'idempotency_conflict'
  | 'invalid_argument'
  | 'failed_precondition'
  | 'unavailable'
  | 'internal'
  | 'protocol_incompatible'
  | 'environment_mismatch'
  | 'lease_required'
  | 'lease_stale'
  | 'cursor_too_old'
  | 'identity_conflict'
  /** artifact.put: another transfer is already writing this path. */
  | 'busy'

export interface RpcError {
  code: RpcErrorCode
  message: string
  /** Machine-readable details; never secrets or file contents. */
  details?: Record<string, unknown>
}

export interface RpcErrorResponse {
  requestId: string
  error: RpcError
}

/** Idempotency receipt key: (clientIdentity, operation, idempotencyKey). */
export interface IdempotencyReceiptKey {
  clientIdentity: string
  operation: string
  idempotencyKey: string
}

export interface IdempotencyReceiptRecord {
  key: IdempotencyReceiptKey
  /** Canonical hash of the request payload; same key + different hash → conflict. */
  requestPayloadHash: string
  receipt: RpcCommandReceipt
  createdAt: number
}

export function isRpcErrorResponse(value: unknown): value is RpcErrorResponse {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  if (typeof v.requestId !== 'string') return false
  if (!v.error || typeof v.error !== 'object') return false
  const err = v.error as Record<string, unknown>
  return typeof err.code === 'string' && typeof err.message === 'string'
}
