/**
 * Inbound key check shared by the node proxy (`server.ts`) and the desktop
 * proxy child (`apps/desktop/src/main/providers/llm-proxy-entry.ts`).
 * Depends only on `node:crypto` so the desktop child can bundle it alone.
 */

import { timingSafeEqual } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'

function firstHeader(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
}

/** Keys a harness may present: `Authorization: Bearer`, `x-api-key`, or `api-key`. */
export function inboundApiKeys(headers: IncomingHttpHeaders): string[] {
  const keys: string[] = []
  const auth = firstHeader(headers.authorization)
  const bearer = auth ? /^Bearer\s+(\S+)/i.exec(auth)?.[1] : undefined
  if (bearer) keys.push(bearer)
  for (const name of ['x-api-key', 'api-key']) {
    const key = firstHeader(headers[name])
    if (key) keys.push(key)
  }
  return keys
}

/** Timing-safe compare; keys of a different length are rejected without throwing. */
export function inboundKeyMatches(presented: string | null | undefined, expected: string): boolean {
  if (!presented || !expected) return false
  const a = Buffer.from(presented)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** True when any presented key matches. Claude may send both a Bearer token and `x-api-key`. */
export function isAuthorizedInboundRequest(headers: IncomingHttpHeaders, expected: string): boolean {
  return inboundApiKeys(headers).some((key) => inboundKeyMatches(key, expected))
}
