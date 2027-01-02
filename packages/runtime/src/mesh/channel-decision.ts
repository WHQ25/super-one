import {
  fingerprintRaw,
  hexToBytes,
  mergeRoster,
  rosterRecordId,
  type MeshEntry,
  type MeshRecord,
} from '@superone/shared/mesh/roster'
import type { MeshClientDecision } from '@superone/relay-client/mesh-channel'
import { nodeMeshVerifier } from './sign'
import { readMeshDocument, syncMeshRecords } from './store'

export interface MeshProof {
  chain: unknown[]
  sig: string
  clientMessage: Uint8Array
  meshId?: string
  to?: string
}

function asRecord(value: unknown): MeshRecord | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Partial<MeshRecord>
  if (typeof record.meshId !== 'string' || typeof record.typ !== 'string') return null
  return record as MeshRecord
}

export interface MeshSessionHold {
  suspended: boolean
  paused: boolean
}

export function decideMeshClient(
  nodeHome: string,
  proof: MeshProof,
  hold?: (fingerprint: string, home: string) => MeshSessionHold | null,
): MeshClientDecision {
  const document = readMeshDocument(nodeHome)
  if (!document) return { status: 'unknown_member' }
  if (proof.meshId && proof.meshId.toLowerCase() !== document.meshId.toLowerCase()) {
    return { status: 'unknown_member' }
  }
  const chain = proof.chain.map(asRecord).filter((record): record is MeshRecord => record !== null)
  if (chain.some((record) => record.meshId.toLowerCase() !== document.meshId.toLowerCase())) {
    return { status: 'unknown_member' }
  }
  const owner = hexToBytes(document.ownerRosterPublicKey)
  if (!owner) return { status: 'unknown_member' }
  const verifier = nodeMeshVerifier()
  const combinedRecords = [...document.records, ...chain]
  const merged = mergeRoster(combinedRecords, {
    meshId: document.meshId,
    ownerRosterPublicKey: owner,
    verifier,
  })
  const signature = hexToBytes(proof.sig)
  if (!signature || signature.length !== 64) return { status: 'unknown_member' }

  const rejectedIds = new Set(merged.rejected.map((row) => row.id))
  const verifiedHistoricalEntries = combinedRecords.filter((record): record is MeshEntry => {
    if (record.typ !== 'entry') return false
    const id = rosterRecordId(verifier, record)
    if (rejectedIds.has(id)) return false
    const raw = hexToBytes(record.publicKey)
    return Boolean(raw && fingerprintRaw(verifier, raw) === record.key.toLowerCase())
  })

  const candidates = [
    ...merged.members.map((member) => ({ key: member.key, publicKey: member.publicKey })),
    ...verifiedHistoricalEntries.map((entry) => ({ key: entry.key.toLowerCase(), publicKey: entry.publicKey.toLowerCase() })),
  ]

  let fingerprint: string | undefined
  for (const candidate of candidates) {
    const publicKey = hexToBytes(candidate.publicKey)
    if (!publicKey || !verifier.verify(publicKey, proof.clientMessage, signature)) continue
    fingerprint = candidate.key
    break
  }
  if (!fingerprint) return { status: 'unknown_member' }

  const member = merged.members.find((item) => item.key === fingerprint)
  if (!member) {
    const removal = [...merged.records].reverse().find(
      (record) => record.typ === 'removal' && record.key.toLowerCase() === fingerprint,
    )
    return removal ? { status: 'removed', removal, fingerprint } : { status: 'unknown_member', fingerprint }
  }

  if (chain.length > 0 && merged.rosterHash !== mergeRoster(document.records, {
    meshId: document.meshId,
    ownerRosterPublicKey: owner,
    verifier,
  }).rosterHash) {
    syncMeshRecords(nodeHome, chain)
  }

  const state = hold?.(fingerprint, nodeHome) ?? null
  if (state?.suspended) return { status: 'suspended', fingerprint, rosterHead: merged.rosterHash }
  if (state?.paused) return { status: 'paused', fingerprint, rosterHead: merged.rosterHash }
  return { status: 'ok', fingerprint, name: member.name, rosterHead: merged.rosterHash, roster: merged.records }
}
