import type { MeshRouteHint } from '@superone/shared/mesh/roster'

export interface ForwardRouteChange {
  kind: 'route_change'
  cursor: number
}

export type CarriedFrame =
  | { ok: true; frame: Uint8Array }
  | { ok: false; reason: 'budget' | 'closed' }

export interface MeshForwarder {
  readonly holdsKeys: false
  readonly holdsLease: false
  readonly keys: null
  readonly cursor: number
  readonly bytesCarried: number
  readonly byteBudget: number
  readonly closed: boolean
  carry(from: 'consumer' | 'target', frame: Uint8Array): CarriedFrame
  decrypt(frame: Uint8Array): { ok: false; reason: 'forwarder holds no keys' }
  inject(frame: Uint8Array): { ok: false; reason: 'forwarder holds no lease' }
  close(): ForwardRouteChange
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0', '169.254.169.254'])

export function validateForwardTargetUrl(urlText: string, allowedRoutes?: readonly MeshRouteHint[]): boolean {
  let parsed: URL
  try {
    parsed = new URL(urlText)
  } catch {
    return false
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return false
  const host = parsed.hostname.toLowerCase()
  if (!host || LOOPBACK_HOSTS.has(host) || host.startsWith('127.')) {
    if (!allowedRoutes?.some((route) => route.url === urlText)) return false
  }
  if (allowedRoutes && !allowedRoutes.some((route) => route.url === urlText)) return false
  return true
}

export function createMeshForwarder(input: { byteBudget: number; cursor: number }): MeshForwarder {
  const budget = Number.isFinite(input.byteBudget) && input.byteBudget >= 0 ? input.byteBudget : 0
  const openedAt = input.cursor
  let bytesCarried = 0
  let closed = false
  const copy = (frame: Uint8Array) => new Uint8Array(frame)
  return {
    holdsKeys: false,
    holdsLease: false,
    keys: null,
    get cursor() {
      return openedAt
    },
    get bytesCarried() {
      return bytesCarried
    },
    byteBudget: budget,
    get closed() {
      return closed
    },
    carry(_from, frame) {
      if (closed) return { ok: false, reason: 'closed' }
      if (bytesCarried + frame.byteLength > budget) {
        closed = true
        return { ok: false, reason: 'budget' }
      }
      bytesCarried += frame.byteLength
      return { ok: true, frame: copy(frame) }
    },
    decrypt() {
      return { ok: false, reason: 'forwarder holds no keys' }
    },
    inject() {
      return { ok: false, reason: 'forwarder holds no lease' }
    },
    close() {
      closed = true
      return { kind: 'route_change', cursor: openedAt }
    },
  }
}

export function createForwardConsumer(cursor: number) {
  let position = cursor
  return {
    get cursor() {
      return position
    },
    onRouteChange(change: ForwardRouteChange) {
      position = change.cursor
    },
  }
}

export function admitForwardedUse(input: { consumerGrantOnTarget: boolean }): { ok: true } | { ok: false; reason: 'not_granted' } {
  return input.consumerGrantOnTarget ? { ok: true } : { ok: false, reason: 'not_granted' }
}
