import type { SessionRef } from './environment/refs'

export const LOCAL_SESSION_ENVIRONMENT = 'localhost'

/** Parsed without URL.hostname: opaque environment IDs retain their case. */
export function parseSessionLink(href: string): SessionRef | null {
  const match = /^session:\/\/([^/?#]+)\/([^/?#]+)$/i.exec(href)
  if (!match) return null
  try {
    const [environmentId, sessionId] = match.slice(1).map(decodeURIComponent)
    if (![environmentId, sessionId].every(validId)) return null
    return { environmentId, sessionId }
  } catch { return null }
}

function validId(value: string): boolean {
  // eslint-disable-next-line no-control-regex -- rejects control characters in ids
  return typeof value === 'string' && value !== '.' && value !== '..' && value.length > 0 && value.length <= 256 && !/[\s\x00-\x1f\x7f/:@?#\\%]/.test(value)
}

export function isSessionLink(href: string): boolean {
  return /^session:/i.test(href)
}

const encodeId = (id: string) => encodeURIComponent(id).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)

export function buildSessionLink(ref: SessionRef): string {
  if (![ref.environmentId, ref.sessionId].every(validId)) throw new Error('Invalid session reference')
  return `session://${encodeId(ref.environmentId)}/${encodeId(ref.sessionId)}`
}

/** A session on the same host as the message that names it; never throws, the chip validates on parse. */
export function localSessionLink(sessionId: string): string {
  return `session://${LOCAL_SESSION_ENVIRONMENT}/${encodeId(sessionId)}`
}

/** A session on `environmentId`, or on the message's own host when absent; never throws, like `localSessionLink`. */
export function sessionLinkOn(sessionId: string, environmentId?: string | null): string {
  return environmentId ? `session://${encodeId(environmentId)}/${encodeId(sessionId)}` : localSessionLink(sessionId)
}

export function resolveSessionLink(ref: SessionRef, sourceEnvironmentId?: string | null): SessionRef | null {
  if (ref.environmentId !== LOCAL_SESSION_ENVIRONMENT) return ref
  return sourceEnvironmentId && sourceEnvironmentId !== LOCAL_SESSION_ENVIRONMENT
    ? { ...ref, environmentId: sourceEnvironmentId } : null
}

export function sessionLinkMarkdown(label: string, ref: SessionRef): string {
  return `[${label.replace(/[\\[\]`*_<>]/g, '\\$&').replace(/\s*\n\s*/g, ' ')}](${buildSessionLink(ref)})`
}

export interface SessionLinkMetadata {
  ref: SessionRef
  harness: string
  acpAgentId: string | null
  environmentLabel?: string
}

export type SessionLinkMetadataResult =
  | { status: 'ok'; metadata: SessionLinkMetadata }
  | { status: 'unavailable'; ref: SessionRef }

export interface SessionLinkTarget {
  ref: SessionRef
  connectionId: string | null
  projectPath: string
  title: string
  harness: string
  acpAgentId: string | null
}
