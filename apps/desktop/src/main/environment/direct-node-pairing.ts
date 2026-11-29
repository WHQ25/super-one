/**
 * Pair this desktop with a node it can reach directly and mint pairing tokens
 * for: the local lab, and a bot's managed sandbox. Health check, then reuse
 * the pairing for that base URL or pair afresh with a one-time token.
 */

import type { EnvironmentHost } from './environment-host'

export interface NodeHealth {
  ok: boolean
  environmentId?: string
  nodePublicKeyFingerprint?: string
  error?: string
}

export async function probeNodeHealth(baseUrl: string, opts?: { timeoutMs?: number }): Promise<NodeHealth> {
  const url = `${baseUrl.replace(/\/$/, '')}/health`
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), opts?.timeoutMs ?? 2_000)
    const res = await fetch(url, { signal: ctrl.signal })
    clearTimeout(timer)
    if (!res.ok) return { ok: false, error: `health HTTP ${res.status}` }
    const body = (await res.json()) as { ok?: boolean; environmentId?: string; nodePublicKeyFingerprint?: string }
    if (!body.ok || !body.environmentId) return { ok: false, error: 'invalid health body' }
    return { ok: true, environmentId: body.environmentId, nodePublicKeyFingerprint: body.nodePublicKeyFingerprint }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/**
 * True when reconnect failed because the node rejected the stored refresh
 * credential (revoked session, reuse detection, expired/invalid token): forget
 * the pairing and pair again rather than keep a dead connection.
 */
export function isPairingRejectedError(err: unknown): boolean {
  const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code ?? '') : ''
  if (code === 'unauthorized' || code === 'revoked') return true
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return /client session revoked|refresh token reuse|invalid refresh token|refresh token expired|pairing token|unauthorized/i.test(msg)
}

export type DirectPairingHost = Pick<EnvironmentHost, 'connect' | 'forget' | 'pairRemote'> & {
  connections: Pick<EnvironmentHost['connections'], 'listKnown'>
}

export interface PairNodeResult {
  connectionId: string
  alreadyPaired: boolean
  persisted: boolean
  /** The pairing's label: the existing one when it was reused. */
  label: string
}

/** Reconnect the pairing for `baseUrl`, or pair with a token from `mintToken` when there is none or it was rejected. */
export async function pairNodeAt(host: DirectPairingHost, input: { baseUrl: string; label: string; mintToken: () => Promise<string> }): Promise<PairNodeResult> {
  const normalized = input.baseUrl.replace(/\/$/, '')
  const existing = host.connections.listKnown().find((known) => (known.baseUrl ?? '').replace(/\/$/, '') === normalized)
  if (existing) {
    try {
      await host.connect(existing.connectionId)
      return { connectionId: existing.connectionId, alreadyPaired: true, persisted: true, label: existing.label || input.label }
    } catch (err) {
      if (!isPairingRejectedError(err)) throw err
      host.forget(existing.connectionId)
    }
  }
  const pairingToken = await input.mintToken()
  const paired = await host.pairRemote({ baseUrl: input.baseUrl, pairingToken, label: input.label })
  return { connectionId: paired.connectionId, alreadyPaired: false, persisted: paired.persisted, label: input.label }
}
