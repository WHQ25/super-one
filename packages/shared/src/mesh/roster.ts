import {
  MESH_RECORD_TYPES,
  bytesToHex,
  canonicalJson,
  encodeUtf8,
  fingerprintRaw,
  hexToBytes,
  rosterRecordId,
  validateMeshRecord,
  verifyWith,
  type MergeRosterInput,
  type MergedRoster,
  type MeshDelegation,
  type MeshEntry,
  type MeshHandover,
  type MeshRecord,
  type MeshRemoval,
  type MeshVerifier,
  type RosterMember,
  type RosterRejection,
} from './roster-encoding'

import { mergePersonalRoster, personalGenesis } from './roster-personal'

export * from './roster-encoding'
export { personalMeshId } from './roster-personal'
export * from './roster-delegation'

interface Tagged {
  record: MeshRecord
  id: string
}

function reject(rejected: RosterRejection[], id: string, reason: string): void {
  rejected.push({ id, reason })
}

function keepUnion(removals: MeshRemoval[]): Set<string> {
  const ids = new Set<string>()
  for (const removal of removals) {
    for (const id of removal.keep ?? []) ids.add(id)
  }
  return ids
}

function highestEntry(entries: Tagged[], removedEpochs: Set<number>): (Tagged & { record: MeshEntry }) | null {
  const epochs = [...new Set(entries.map((row) => (row.record as MeshEntry).epoch))].sort((a, b) => b - a)
  const top = epochs[0]
  if (top === undefined || removedEpochs.has(top)) return null
  const atTop = entries.filter((row): row is Tagged & { record: MeshEntry } => row.record.typ === 'entry' && row.record.epoch === top)
  atTop.sort((a, b) => (a.id < b.id ? -1 : 1))
  return atTop[0] ?? null
}

function memberFrom(entry: MeshEntry, id: string, ownerKey: string): RosterMember {
  const key = entry.key.toLowerCase()
  return {
    key,
    publicKey: entry.publicKey.toLowerCase(),
    environmentId: entry.environmentId,
    name: entry.name,
    kind: entry.kind,
    admin: entry.admin || key === ownerKey,
    owner: key === ownerKey,
    epoch: entry.epoch,
    ...(entry.rosterKey ? { rosterKey: entry.rosterKey.toLowerCase() } : {}),
    routes: entry.routes ? entry.routes.map((route) => ({ url: route.url })) : [],
    entryId: id,
  }
}

function hashRosterState(
  verifier: MeshVerifier,
  members: readonly RosterMember[],
  removals: readonly MeshRemoval[],
  delegations: readonly MeshDelegation[],
): string {
  const memberLines = members.map((member) => canonicalJson({
    admin: member.admin,
    environmentId: member.environmentId,
    epoch: member.epoch,
    key: member.key,
    kind: member.kind,
    name: member.name,
    owner: member.owner,
    publicKey: member.publicKey,
    rosterKey: member.rosterKey ?? null,
    routes: member.routes.map((route) => route.url).sort(),
  }))
  const removalLines = removals
    .map((removal) => canonicalJson({
      epoch: removal.epoch,
      keep: removal.keep ? [...removal.keep].sort() : null,
      key: removal.key.toLowerCase(),
    }))
    .sort()
  const delegationLines = delegations
    .map((delegation) => canonicalJson({
      capability: delegation.capability,
      from: delegation.from.toLowerCase(),
      scope: delegation.scope ?? null,
      to: delegation.to.toLowerCase(),
    }))
    .sort()
  return bytesToHex(verifier.sha256(encodeUtf8([...memberLines, ...removalLines, ...delegationLines].join('\n'))))
}

function resolveActiveAdmins(ownerAccepted: readonly Tagged[], ownerKeys: ReadonlySet<string>): Map<string, { entry: MeshEntry; key: Uint8Array }> {
  const entriesByKey = new Map<string, Tagged[]>()
  const removedByKey = new Map<string, Set<number>>()
  for (const row of ownerAccepted) {
    if (row.record.typ === 'entry' && !ownerKeys.has(row.record.key.toLowerCase())) {
      const target = row.record.key.toLowerCase()
      const list = entriesByKey.get(target) ?? []
      list.push(row)
      entriesByKey.set(target, list)
    } else if (row.record.typ === 'removal') {
      const target = row.record.key.toLowerCase()
      const epochs = removedByKey.get(target) ?? new Set<number>()
      epochs.add(row.record.epoch)
      removedByKey.set(target, epochs)
    }
  }
  const admins = new Map<string, { entry: MeshEntry; key: Uint8Array }>()
  for (const [key, list] of entriesByKey) {
    const allEpochs = [...list].sort((a, b) => (b.record as MeshEntry).epoch - (a.record as MeshEntry).epoch || (a.id < b.id ? -1 : 1))
    const latest = allEpochs[0]?.record as MeshEntry | undefined
    if (!latest?.admin) continue
    const raw = hexToBytes(latest.rosterKey ?? '')
    if (raw) admins.set(key, { entry: latest, key: raw })
  }
  for (const [key] of entriesByKey) {
    if (admins.has(key)) continue
    const adminCandidates = (entriesByKey.get(key) ?? []).filter(
      (row): row is Tagged & { record: MeshEntry } => row.record.typ === 'entry' && row.record.admin,
    )
    if (adminCandidates.length === 0) continue
    adminCandidates.sort((a, b) => b.record.epoch - a.record.epoch || (a.id < b.id ? -1 : 1))
    const highestRemovedAdmin = adminCandidates[0]!
    const allCandidates = [...(entriesByKey.get(key) ?? [])].sort(
      (a, b) => (b.record as MeshEntry).epoch - (a.record as MeshEntry).epoch || (a.id < b.id ? -1 : 1),
    )
    if ((allCandidates[0]!.record as MeshEntry).epoch > highestRemovedAdmin.record.epoch) continue
    if (removedByKey.get(key)?.has(highestRemovedAdmin.record.epoch)) {
      const raw = hexToBytes(highestRemovedAdmin.record.rosterKey ?? '')
      if (raw) admins.set(key, { entry: highestRemovedAdmin.record, key: raw })
    }
  }
  return admins
}

function applyOwnerLayer(
  tagged: readonly Tagged[],
  ownerKey: string,
  ownerRosterKey: Uint8Array,
  protectedKeys: Set<string>,
  accepted: Map<string, Tagged>,
  voided: Set<string>,
  verifier: MeshVerifier,
  rejected: RosterRejection[],
): void {
  const ownerRows = tagged.filter(
    (row) => row.record.typ !== 'delegation' && row.record.typ !== 'handover' && row.record.issuer.toLowerCase() === ownerKey && verifyWith(verifier, ownerRosterKey, row.record),
  )
  for (const row of ownerRows) {
    if (row.record.typ === 'removal' && protectedKeys.has(row.record.key.toLowerCase())) {
      if (!accepted.has(row.id)) reject(rejected, row.id, 'cannot_remove_owner')
      continue
    }
    accepted.set(row.id, row)
  }
}

export function mergeRoster(inputRecords: readonly MeshRecord[], input: MergeRosterInput): MergedRoster {
  const verifier = input.verifier
  const meshId = input.meshId.toLowerCase()
  const genesis = personalGenesis(inputRecords, input)
  if (genesis) return mergePersonalRoster(inputRecords, input, genesis)
  const ownerRoster = input.ownerRosterPublicKey
  const ownerRosterHex = bytesToHex(ownerRoster)
  const rejected: RosterRejection[] = []
  const seen = new Set<string>()
  const tagged: Tagged[] = []

  for (const record of inputRecords) {
    if (!record || typeof record !== 'object' || !MESH_RECORD_TYPES.includes(record.typ)) {
      reject(rejected, '', 'malformed')
      continue
    }
    const id = rosterRecordId(verifier, record)
    if (seen.has(id)) continue
    seen.add(id)
    const problem = validateMeshRecord(record, meshId)
    if (problem) {
      reject(rejected, id, problem)
      continue
    }
    if (record.typ === 'entry') {
      const raw = hexToBytes(record.publicKey)
      if (!raw || fingerprintRaw(verifier, raw) !== record.key.toLowerCase()) {
        reject(rejected, id, 'key_mismatch')
        continue
      }
      if (record.key.toLowerCase() === meshId && record.rosterKey?.toLowerCase() !== ownerRosterHex) {
        reject(rejected, id, 'owner_roster_key')
        continue
      }
    }
    tagged.push({ record, id })
  }

  const initialOwnerEntries = tagged.filter(
    (row): row is Tagged & { record: MeshEntry } =>
      row.record.typ === 'entry'
      && row.record.key.toLowerCase() === meshId
      && row.record.issuer.toLowerCase() === meshId
      && row.record.admin
      && verifyWith(verifier, ownerRoster, row.record),
  )
  if (initialOwnerEntries.length === 0) {
    for (const row of tagged) {
      if (row.record.typ !== 'delegation' && row.record.issuer.toLowerCase() === meshId) {
        reject(rejected, row.id, 'invalid_signature')
      }
    }
    return {
      meshId,
      type: 'managed',
      members: [],
      rosterHash: hashRosterState(verifier, [], [], []),
      frozen: false,
      ownerKey: meshId,
      ownerRosterPublicKey: ownerRosterHex,
      records: [],
      delegations: [],
      rejected,
    }
  }

  let ownerKey = meshId
  let ownerRosterKey = ownerRoster
  let frozen = false
  const protectedOwnerKeys = new Set<string>([meshId])
  const accepted = new Map<string, Tagged>()
  const voidedByHandover = new Set<string>()

  applyOwnerLayer(tagged, ownerKey, ownerRosterKey, protectedOwnerKeys, accepted, voidedByHandover, verifier, rejected)

  const handovers = tagged.filter((row): row is Tagged & { record: MeshHandover } => row.record.typ === 'handover')
  for (let expectedNumber = 1; ; expectedNumber += 1) {
    const matching = handovers.filter((row) => (
      row.record.number === expectedNumber
      && row.record.fromKey.toLowerCase() === ownerKey
      && row.record.issuer.toLowerCase() === ownerKey
      && verifyWith(verifier, ownerRosterKey, row.record)
      && !voidedByHandover.has(row.id)
    ))
    if (matching.length === 0) {
      const skipped = handovers.some((row) => (
        row.record.number > expectedNumber
        && row.record.fromKey.toLowerCase() === ownerKey
        && row.record.issuer.toLowerCase() === ownerKey
        && verifyWith(verifier, ownerRosterKey, row.record)
      ))
      if (skipped) frozen = true
      break
    }
    if (matching.length > 1) {
      frozen = true
      break
    }
    const handover = matching[0]!
    const currentMembers = buildMembers(accepted, voidedByHandover, ownerKey, [])
    const targetKey = handover.record.toKey.toLowerCase()
    if (!currentMembers.has(targetKey)) {
      reject(rejected, handover.id, 'handover_target')
      accepted.delete(handover.id)
      break
    }
    const nextRoster = hexToBytes(handover.record.toRosterKey)
    if (!nextRoster) {
      frozen = true
      break
    }
    accepted.set(handover.id, handover)
    if (handover.record.keep) {
      const keep = new Set(handover.record.keep)
      for (const row of accepted.values()) {
        if (row.id === handover.id) continue
        if (row.record.issuer.toLowerCase() !== ownerKey) continue
        if (row.record.typ === 'entry' && row.record.key.toLowerCase() === targetKey) continue
        if (!keep.has(row.id)) voidedByHandover.add(row.id)
      }
    }
    ownerKey = targetKey
    ownerRosterKey = nextRoster
    protectedOwnerKeys.add(ownerKey)
    applyOwnerLayer(tagged, ownerKey, ownerRosterKey, protectedOwnerKeys, accepted, voidedByHandover, verifier, rejected)
  }

  const activeOwnerAccepted = [...accepted.values()].filter((row) => !voidedByHandover.has(row.id))
  const admins = resolveActiveAdmins(activeOwnerAccepted, protectedOwnerKeys)

  const adminSigned: Tagged[] = []
  for (const row of tagged) {
    if (accepted.has(row.id) || row.record.typ === 'delegation') continue
    const issuer = row.record.issuer.toLowerCase()
    const adminInfo = admins.get(issuer)
    if (!adminInfo) continue
    if (!verifyWith(verifier, adminInfo.key, row.record)) {
      reject(rejected, row.id, 'invalid_signature')
      continue
    }
    if (row.record.typ === 'entry' && row.record.admin) {
      reject(rejected, row.id, 'admin_cannot_issue_admin')
      continue
    }
    if (row.record.typ === 'removal' && (protectedOwnerKeys.has(row.record.key.toLowerCase()) || admins.has(row.record.key.toLowerCase()))) {
      reject(rejected, row.id, 'admin_cannot_remove_admin')
      continue
    }
    if (row.record.typ === 'handover') {
      reject(rejected, row.id, 'admin_cannot_handover')
      continue
    }
    adminSigned.push(row)
    accepted.set(row.id, row)
  }

  const removedAdmins = new Map<string, MeshRemoval[]>()
  for (const row of activeOwnerAccepted) {
    if (row.record.typ !== 'removal') continue
    const target = row.record.key.toLowerCase()
    const adminInfo = admins.get(target)
    if (!adminInfo || adminInfo.entry.epoch !== row.record.epoch) continue
    const list = removedAdmins.get(target) ?? []
    list.push(row.record)
    removedAdmins.set(target, list)
  }

  for (const [adminKey, removals] of removedAdmins) {
    const keep = keepUnion(removals)
    for (const row of adminSigned) {
      if (row.record.issuer.toLowerCase() !== adminKey) continue
      if (keep.has(row.id)) continue
      accepted.delete(row.id)
      reject(rejected, row.id, 'admin_void')
    }
  }

  const rejectedIds = new Set(rejected.map((row) => row.id))
  for (const row of tagged) {
    if (row.record.typ === 'delegation' || accepted.has(row.id) || rejectedIds.has(row.id)) continue
    reject(rejected, row.id, frozen ? 'roster_frozen' : 'invalid_signature')
  }

  const members = [...buildMembers(accepted, voidedByHandover, ownerKey, rejected).values()]
    .sort((a, b) => (a.key < b.key ? -1 : 1))
  const delegations: MeshDelegation[] = []
  for (const row of tagged) {
    if (row.record.typ !== 'delegation') continue
    const delegation = row.record
    const signer = members.find((member) => member.key === delegation.from.toLowerCase())
    const raw = signer ? hexToBytes(signer.publicKey) : null
    if (!signer || !raw || delegation.issuer.toLowerCase() !== signer.key || !verifyWith(verifier, raw, delegation)) {
      reject(rejected, row.id, 'invalid_signature')
      continue
    }
    delegations.push(delegation)
  }

  const validRecords = [...accepted.values()].filter((row) => !voidedByHandover.has(row.id)).map((row) => row.record)
  const validRemovals = validRecords.filter((row): row is MeshRemoval => row.typ === 'removal')

  return {
    meshId,
    type: 'managed',
    members,
    rosterHash: hashRosterState(verifier, members, validRemovals, delegations),
    frozen,
    ownerKey,
    ownerRosterPublicKey: bytesToHex(ownerRosterKey),
    records: [...validRecords, ...delegations],
    delegations,
    rejected,
  }
}

function buildMembers(
  accepted: Map<string, Tagged>,
  voided: Set<string>,
  ownerKey: string,
  rejected: RosterRejection[],
): Map<string, RosterMember> {
  const entries = new Map<string, Tagged[]>()
  const removals = new Map<string, Set<number>>()
  for (const row of accepted.values()) {
    if (voided.has(row.id)) continue
    if (row.record.typ === 'entry') {
      const key = row.record.key.toLowerCase()
      const list = entries.get(key) ?? []
      list.push(row)
      entries.set(key, list)
    } else if (row.record.typ === 'removal') {
      const key = row.record.key.toLowerCase()
      const epochs = removals.get(key) ?? new Set<number>()
      epochs.add(row.record.epoch)
      removals.set(key, epochs)
    }
  }
  const earliestIssued = new Map<string, number>()
  for (const [key, list] of entries) {
    let min = Number.POSITIVE_INFINITY
    for (const row of list) {
      if (row.record.issuedAt < min) min = row.record.issuedAt
    }
    earliestIssued.set(key, min)
  }
  const members = new Map<string, RosterMember>()
  for (const [key, list] of entries) {
    const chosen = highestEntry(list, removals.get(key) ?? new Set())
    if (!chosen) continue
    members.set(key, memberFrom(chosen.record, chosen.id, ownerKey))
  }
  const byEnvironment = new Map<string, RosterMember[]>()
  for (const member of members.values()) {
    const list = byEnvironment.get(member.environmentId) ?? []
    list.push(member)
    byEnvironment.set(member.environmentId, list)
  }
  for (const group of byEnvironment.values()) {
    if (group.length < 2) continue
    group.sort((a, b) => {
      if (a.owner !== b.owner) return a.owner ? -1 : 1
      const issuedDiff = (earliestIssued.get(a.key) ?? 0) - (earliestIssued.get(b.key) ?? 0)
      if (issuedDiff !== 0) return issuedDiff
      return a.key < b.key ? -1 : 1
    })
    for (const loser of group.slice(1)) {
      members.delete(loser.key)
      reject(rejected, loser.entryId, 'environment_id_reused')
    }
  }
  return members
}

export function createRosterStore(input: MergeRosterInput) {
  const records: MeshRecord[] = []
  const seen = new Set<string>()
  return {
    ingest(incoming: readonly MeshRecord[]): MergedRoster {
      for (const record of incoming) {
        const id = rosterRecordId(input.verifier, record)
        if (seen.has(id)) continue
        seen.add(id)
        records.push(record)
      }
      return mergeRoster(records, input)
    },
  }
}
