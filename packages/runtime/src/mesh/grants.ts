import { CAPABILITY_IDS } from '@superone/shared/environment'
import { scopeEnforceable, scopeNarrows } from '@superone/shared/environment/capability-scope'
import { openNodeDatabase } from '../db/database'
import { resolveMeshDbPath } from './db-path'
import type { MeshDelegation } from '@superone/shared/mesh/roster'
import { notifyAllMeshStepsRevoked, notifyMeshGrantsRevoked, notifyMeshOffersChanged, notifyMeshStepsRevoked } from './grant-watch'

const KNOWN_CAPABILITIES = new Set<string>(['*', ...CAPABILITY_IDS])

export interface StoredGrant {
  memberFingerprint?: string
  originMember?: string
  capability: string
  scope?: Record<string, unknown> | null
  writtenBy?: string
  /** The step this device signed for the receiver when the grant was written. */
  delegation?: MeshDelegation
}

export interface StoredCapabilityActivity {
  id: number
  at: number
  capability: string
  directCaller: string
  /** Members the call came through before the direct caller, as that caller reports them, first caller first. */
  reported: string[]
  /**
   * The members between this host and the direct caller, in the order the
   * capability was passed on, when the caller was served on a signed chain
   * this host checked. Empty when it was served on its own grant.
   */
  verified: string[]
  originMember: string
  outcome: string
}

function readScope(value: string | null): Record<string, unknown> | null {
  if (!value) return null
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

interface GrantRow {
  member_fingerprint: string
  origin_member: string
  capability_id: string
  scope_json: string | null
  written_by: string
  delegation_json: string | null
}

function readDelegation(value: string | null): { delegation?: MeshDelegation } {
  if (!value) return {}
  try {
    const parsed = JSON.parse(value) as MeshDelegation | null
    return parsed && typeof parsed === 'object' && parsed.typ === 'delegation' ? { delegation: parsed } : {}
  } catch {
    return {}
  }
}

function readGrantRows(nodeHome: string, where = '', params: readonly string[] = []): GrantRow[] {
  try {
    const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
    try {
      return db.prepare(
        `SELECT member_fingerprint, origin_member, capability_id, scope_json, written_by, delegation_json
         FROM capability_grants ${where}
         ORDER BY member_fingerprint, origin_member, capability_id`,
      ).all(...params) as GrantRow[]
    } finally {
      db.close()
    }
  } catch {
    return []
  }
}

/** This device's own capabilities granted to the member: no origin, or the member itself as origin. */
const OWN = `WHERE member_fingerprint = ? AND (origin_member = '' OR origin_member = ?)`
/** Capabilities this device holds from another member and passes on to the member. */
const PASSED_ON = `WHERE member_fingerprint = ? AND origin_member <> '' AND origin_member <> ?`

/**
 * Stored grants. With a member, what this device grants it of its own
 * capabilities; steps it passes on from another member are
 * `listPassedOnGrants`. Without one, every row.
 */
export function listCapabilityGrants(nodeHome: string, fingerprint?: string): StoredGrant[] {
  if (fingerprint) {
    return readGrantRows(nodeHome, OWN, [fingerprint, fingerprint]).map((row) => ({
      capability: row.capability_id,
      scope: readScope(row.scope_json),
      ...(row.origin_member ? { originMember: row.origin_member } : {}),
      ...readDelegation(row.delegation_json),
    }))
  }
  return readGrantRows(nodeHome).map((row) => ({
    memberFingerprint: row.member_fingerprint,
    ...(row.origin_member ? { originMember: row.origin_member } : {}),
    capability: row.capability_id,
    scope: readScope(row.scope_json),
    writtenBy: row.written_by,
    ...readDelegation(row.delegation_json),
  }))
}

/** Steps this device passes on to the member, each with the member it holds the capability from. */
export function listPassedOnGrants(nodeHome: string, fingerprint: string): Array<StoredGrant & { originMember: string }> {
  return readGrantRows(nodeHome, PASSED_ON, [fingerprint, fingerprint]).map((row) => ({
    originMember: row.origin_member,
    capability: row.capability_id,
    scope: readScope(row.scope_json),
    ...readDelegation(row.delegation_json),
  }))
}

/** The rows one `replaceCapabilityGrants` call replaces: the member's own grants, or its steps from one origin. */
function listGrantsOfOrigin(nodeHome: string, fingerprint: string, originMember: string): StoredGrant[] {
  if (originMember === '') return listCapabilityGrants(nodeHome, fingerprint)
  return listPassedOnGrants(nodeHome, fingerprint).filter((grant) => grant.originMember === originMember)
}

export function replaceCapabilityGrants(
  nodeHome: string,
  input: unknown,
  writerFingerprint?: string,
  /** Signs the step each stored grant gives its receiver; without it the rows carry none. */
  sign?: (step: { to: string; capability: string; scope: Record<string, unknown> | null }) => MeshDelegation | null,
): { ok: boolean; reason?: string } {
  const body = input as { memberFingerprint?: unknown; originMember?: unknown; grants?: unknown }
  if (!body || typeof body.memberFingerprint !== 'string' || !body.memberFingerprint || !Array.isArray(body.grants)) {
    return { ok: false, reason: 'invalid_argument' }
  }
  const memberKey = body.memberFingerprint
  const originMember = typeof body.originMember === 'string' ? body.originMember : ''
  // A member is not passed its own capability.
  if (originMember !== '' && originMember.toLowerCase() === memberKey.toLowerCase()) return { ok: false, reason: 'invalid_argument' }
  const writtenBy = writerFingerprint || 'admin'
  for (const grant of body.grants) {
    if (!grant || typeof grant !== 'object') return { ok: false, reason: 'invalid_argument' }
    const capability = (grant as { capability?: unknown }).capability
    if (typeof capability !== 'string' || !KNOWN_CAPABILITIES.has(capability)) {
      return { ok: false, reason: 'invalid_argument' }
    }
    const scope = (grant as { scope?: unknown }).scope
    if (scope != null && (typeof scope !== 'object' || Array.isArray(scope) || !scopeEnforceable(capability, scope as Record<string, unknown>))) {
      return { ok: false, reason: 'invalid_argument' }
    }
  }
  const before = listGrantsOfOrigin(nodeHome, memberKey, originMember)
  const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
  const insert = db.prepare(
    `INSERT INTO capability_grants (member_fingerprint, origin_member, capability_id, scope_json, written_by, delegation_json)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
  db.exec('BEGIN')
  try {
    if (originMember === '') {
      db.prepare(`DELETE FROM capability_grants WHERE member_fingerprint = ? AND (origin_member = '' OR origin_member = ?)`).run(memberKey, memberKey)
    } else {
      db.prepare(`DELETE FROM capability_grants WHERE member_fingerprint = ? AND origin_member = ?`).run(memberKey, originMember)
    }
    for (const grant of body.grants) {
      const capability = (grant as { capability: string }).capability
      const scope = ((grant as { scope?: unknown }).scope ?? null) as Record<string, unknown> | null
      const delegation = sign?.({ to: memberKey, capability, scope }) ?? null
      insert.run(
        memberKey,
        originMember,
        capability,
        scope == null ? null : JSON.stringify(scope),
        writtenBy,
        delegation ? JSON.stringify(delegation) : null,
      )
    }
    db.exec('COMMIT')
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* best effort: rethrow the original error below */ }
    db.close()
    throw err
  }
  db.close()
  // A removed or narrowed grant of this device's own ends the member's connection; a passed-on step
  // ends only what the member reaches through this device from that provider.
  const after = listGrantsOfOrigin(nodeHome, memberKey, originMember)
  if (grantWasRemoved(before, after)) {
    if (originMember === '') notifyMeshGrantsRevoked(nodeHome, memberKey)
    else notifyMeshStepsRevoked(nodeHome, memberKey, originMember)
  }
  notifyMeshOffersChanged(nodeHome)
  return { ok: true }
}

/**
 * Drop everything a removed member held here, and every step passed on from
 * it: a capability exists only while a chain back to its provider does. Its
 * own connection ends; the other members lose only what they reached from it
 * through this device.
 */
export function deleteCapabilityGrants(nodeHome: string, fingerprint: string): void {
  const before = readGrantRows(nodeHome, `WHERE member_fingerprint = ? OR origin_member = ?`, [fingerprint, fingerprint])
  const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
  try {
    db.prepare(`DELETE FROM capability_grants WHERE member_fingerprint = ? OR origin_member = ?`).run(fingerprint, fingerprint)
  } finally {
    db.close()
  }
  if (before.some((row) => row.member_fingerprint === fingerprint)) notifyMeshGrantsRevoked(nodeHome, fingerprint)
  // Whoever reached the removed member through this device, by a step or by "everything", is cut off from it.
  notifyAllMeshStepsRevoked(nodeHome, fingerprint)
  if (before.length > 0) notifyMeshOffersChanged(nodeHome)
}

export function recordCapabilityActivity(
  nodeHome: string,
  entry: {
    capability: string
    directCaller: string
    reported?: readonly string[]
    verified?: readonly string[]
    originMember?: string
    outcome: string
    at?: number
  },
): void {
  try {
    const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
    try {
      db.prepare(
        `INSERT INTO capability_activity (at, capability_id, direct_caller, reported_chain_json, origin_member, outcome, verified_chain_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        entry.at ?? Date.now(),
        entry.capability,
        entry.directCaller,
        JSON.stringify(entry.reported ?? []),
        entry.originMember ?? '',
        entry.outcome,
        JSON.stringify(entry.verified ?? []),
      )
    } finally {
      db.close()
    }
  } catch {
    // best effort: activity logging must not fail the caller
  }
}

export function listCapabilityActivity(nodeHome: string, limit = 50): StoredCapabilityActivity[] {
  try {
    const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
    try {
      const rows = db.prepare(
        `SELECT id, at, capability_id, direct_caller, reported_chain_json, origin_member, outcome, verified_chain_json
         FROM capability_activity
         ORDER BY id DESC
         LIMIT ?`,
      ).all(Math.max(1, Math.min(limit, 500))) as Array<{
        id: number
        at: number
        capability_id: string
        direct_caller: string
        reported_chain_json: string
        origin_member: string
        outcome: string
        verified_chain_json: string
      }>
      // A malformed list reads as none.
      const keys = (json: string): string[] => {
        try {
          const parsed = JSON.parse(json) as unknown
          return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
        } catch {
          return []
        }
      }
      return rows.map((row) => {
        const reported = keys(row.reported_chain_json)
        return {
          id: row.id,
          at: row.at,
          capability: row.capability_id,
          directCaller: row.direct_caller,
          reported,
          verified: keys(row.verified_chain_json),
          originMember: row.origin_member,
          outcome: row.outcome,
        }
      })
    } finally {
      db.close()
    }
  } catch {
    return []
  }
}

/** Whether something a member held before is no longer covered: a grant removed, or narrowed. */
function grantWasRemoved(before: readonly StoredGrant[], after: readonly StoredGrant[]): boolean {
  return before.some((grant) => !after.some((next) => next.capability === grant.capability && scopeNarrows(grant.capability, next.scope, grant.scope)))
}
