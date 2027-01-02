import {
  MESH_RECORD_TYPES,
  bytesToHex,
  encodeUtf8,
  fingerprintRaw,
  hexToBytes,
  isHex64,
  rosterRecordId,
  validateMeshRecord,
  verifyWith,
  type MergeRosterInput,
  type MergedRoster,
  type MeshEntry,
  type MeshRecord,
  type MeshRemoval,
  type MeshVerifier,
  type RosterMember,
  type RosterRejection,
} from './roster-encoding'

/**
 * The roster of a personal mesh: one person's devices, each with a role.
 *
 * Every controller that keeps a roster key (a desktop or a phone) manages
 * the mesh: it admits and removes any device, other managers and the creator
 * included, so losing the first device does not lose the mesh. Only another
 * manager gives a device the controller role. A device may give up its own,
 * with an entry that names a fresh roster key for when it gets the role back;
 * it destroys the old key, so nothing it held can sign any more. Giving up
 * leaves the epoch alone and is no answer to what others sign: a stolen device
 * cannot use it to get ahead of the record that takes it out.
 *
 * Records are replayed in the order of their dates, which the signing side
 * keeps after every record it knows. Managers are equals, so two can remove
 * each other at once. What is signed by a device that was taken out counts
 * only if the record that took it out names it in `keep`:
 * - an admission it does not name is dropped, whatever its date, so a stolen
 *   device cannot bring in another one by dating it back;
 * - two removals that do not know of each other both count. A stolen device
 *   can then take the device that removed it along, but cannot stay.
 */

interface Tagged<T extends MeshEntry | MeshRemoval = MeshEntry | MeshRemoval> {
  record: T
  id: string
}

interface Current {
  /** The entry another device signed, or the first one. */
  row: Tagged<MeshEntry>
  /** The entry by which the device itself gave up the controller role `row` gave it. */
  gaveUp?: Tagged<MeshEntry>
  controller: boolean
  /** Hex roster key while it may sign, else null. */
  rosterKey: string | null
}

/** How a device lost the right to sign. */
interface Loss {
  by: Tagged
  rosterKey: string
}

/** The id of a personal mesh. It binds the type, the creator and its roster key, so none can be changed later. */
export function personalMeshId(verifier: Pick<MeshVerifier, 'sha256'>, creatorKey: string, rosterPublicKeyHex: string): string {
  return bytesToHex(verifier.sha256(encodeUtf8(`superone-mesh/personal|${creatorKey.toLowerCase()}|${rosterPublicKeyHex.toLowerCase()}`)))
}

/** The entry that created the mesh, when `meshId` is a personal mesh's. */
export function personalGenesis(records: readonly MeshRecord[], input: MergeRosterInput): { record: MeshEntry; id: string } | null {
  const meshId = input.meshId.toLowerCase()
  const rosterHex = bytesToHex(input.ownerRosterPublicKey)
  let first: { record: MeshEntry; id: string } | null = null
  for (const record of records) {
    if (record?.typ !== 'entry' || record.epoch !== 1 || !record.admin || record.controller !== true) continue
    if (!isHex64(record.key) || record.key.toLowerCase() !== String(record.issuer).toLowerCase()) continue
    if (record.rosterKey?.toLowerCase() !== rosterHex || personalMeshId(input.verifier, record.key, rosterHex) !== meshId) continue
    if (validateMeshRecord(record, meshId) || !ownsKey(input.verifier, record) || !verifyWith(input.verifier, input.ownerRosterPublicKey, record)) continue
    const row = { record, id: rosterRecordId(input.verifier, record) }
    if (!first || before(row, first)) first = row
  }
  return first
}

const lower = (value: string) => value.toLowerCase()

function before(left: Tagged, right: Tagged): boolean {
  return left.record.issuedAt - right.record.issuedAt < 0 || (left.record.issuedAt === right.record.issuedAt && left.id < right.id)
}

function ownsKey(verifier: MeshVerifier, entry: MeshEntry): boolean {
  const raw = hexToBytes(entry.publicKey)
  return raw !== null && fingerprintRaw(verifier, raw) === lower(entry.key)
}

/** The roster key an entry lets its device sign with. A node keeps none that is safe, so it never manages the mesh. */
function signingKey(entry: MeshEntry): string | null {
  return entry.admin && entry.controller === true && (entry.kind === 'desktop' || entry.kind === 'phone') && entry.rosterKey
    ? lower(entry.rosterKey)
    : null
}

export function mergePersonalRoster(inputRecords: readonly MeshRecord[], input: MergeRosterInput, genesis: { record: MeshEntry; id: string }): MergedRoster {
  const { verifier } = input
  const meshId = lower(input.meshId)
  const rejected: RosterRejection[] = []
  const rows = new Map<string, Tagged>()
  for (const record of inputRecords) {
    if (!record || typeof record !== 'object' || !MESH_RECORD_TYPES.includes(record.typ)) {
      rejected.push({ id: '', reason: 'malformed' })
      continue
    }
    const id = rosterRecordId(verifier, record)
    if (rows.has(id)) continue
    const problem = validateMeshRecord(record, meshId)
      ?? (record.typ !== 'entry' && record.typ !== 'removal' ? 'unsupported_record' : null)
      ?? (record.typ === 'entry' && !ownsKey(verifier, record) ? 'key_mismatch' : null)
      ?? (record.typ === 'entry' && id !== genesis.id && record.controller !== false && lower(record.issuer) === lower(record.key) ? 'own_role' : null)
    if (problem) rejected.push({ id, reason: problem })
    else rows.set(id, { record: record as MeshEntry | MeshRemoval, id })
  }

  const signers = verifiedSigners([...rows.values()], genesis, verifier)
  const ordered = [...rows.values()].filter((row) => {
    if (signers.has(row.id)) return true
    rejected.push({ id: row.id, reason: 'invalid_signature' })
    return false
  }).sort((left, right) => (before(left, right) ? -1 : 1))

  const dropped = new Set<string>()
  let state = replay(ordered, genesis, signers, dropped)
  for (let last = -1; last !== dropped.size;) {
    last = dropped.size
    for (const { by } of state.losses) {
      const issuer = lower(by.record.key)
      const keep = new Set(by.record.keep ?? [])
      for (const row of state.accepted) {
        if (row.id === genesis.id || row.id === by.id || state.ending.has(row.id) || keep.has(row.id)) continue
        if (lower(row.record.issuer) === issuer && before(row, by)) dropped.add(row.id)
      }
    }
    if (dropped.size !== last) state = replay(ordered, genesis, signers, dropped)
  }

  const accepted = new Set(state.accepted.map((row) => row.id))
  for (const row of ordered) if (!accepted.has(row.id)) rejected.push({ id: row.id, reason: dropped.has(row.id) ? 'admin_void' : 'issuer_not_admin' })
  const members = [...state.members.values()].map(memberFrom).sort((a, b) => (a.key < b.key ? -1 : 1))
  return {
    meshId,
    type: 'personal',
    ...(genesis.record.meshName ? { name: genesis.record.meshName } : {}),
    members,
    // Every verified record is kept, counted or not: another one may still change whether it counts.
    rosterHash: bytesToHex(verifier.sha256(encodeUtf8(ordered.map((row) => row.id).sort().join('\n')))),
    frozen: false,
    ownerKey: lower(genesis.record.key),
    ownerRosterPublicKey: bytesToHex(input.ownerRosterPublicKey),
    records: ordered.map((row) => row.record),
    delegations: [],
    rejected,
  }
}

/** The roster key each record verifies with, among those an entry leading back to the first one gave its issuer. */
function verifiedSigners(rows: readonly Tagged[], genesis: { record: MeshEntry; id: string }, verifier: MeshVerifier): Map<string, string> {
  const signers = new Map<string, string>([[genesis.id, lower(genesis.record.rosterKey!)]])
  const byIssuer = new Map<string, Tagged[]>()
  for (const row of rows) {
    const issuer = lower(row.record.issuer)
    byIssuer.set(issuer, [...byIssuer.get(issuer) ?? [], row])
  }
  const queue = [{ key: lower(genesis.record.key), rosterKey: lower(genesis.record.rosterKey!) }]
  const seen = new Set<string>()
  for (let next = queue.pop(); next; next = queue.pop()) {
    const known = `${next.key}|${next.rosterKey}`
    const publicKey = hexToBytes(next.rosterKey)
    if (seen.has(known) || !publicKey) continue
    seen.add(known)
    for (const row of byIssuer.get(next.key) ?? []) {
      if (signers.has(row.id) || !verifyWith(verifier, publicKey, row.record)) continue
      signers.set(row.id, next.rosterKey)
      const granted = row.record.typ === 'entry' ? signingKey(row.record) : null
      if (granted) queue.push({ key: lower(row.record.key), rosterKey: granted })
    }
  }
  return signers
}

interface Replay {
  members: Map<string, Current>
  accepted: Tagged[]
  /** Records that took a device out or its role away. */
  ending: Set<string>
  losses: Loss[]
}

function replay(ordered: readonly Tagged[], genesis: { record: MeshEntry; id: string }, signers: ReadonlyMap<string, string>, dropped: ReadonlySet<string>): Replay {
  const members = new Map<string, Current>()
  const epochs = new Map<string, number>()
  /** The entry each device was last admitted to sign by, kept after it lost that. */
  const admittedBy = new Map<string, Tagged<MeshEntry>>()
  const lost = new Map<string, Loss>()
  const state: Replay = { members, accepted: [], ending: new Set(), losses: [] }

  const admit = (row: Tagged<MeshEntry>) => {
    const key = lower(row.record.key)
    const rosterKey = signingKey(row.record)
    members.set(key, { row, controller: row.record.controller === true, rosterKey })
    epochs.set(key, row.record.epoch)
    if (rosterKey) {
      admittedBy.set(key, row)
      lost.delete(key)
    }
    state.accepted.push(row)
  }
  /** Whether `row` takes out a device `loss` rests on without knowing the record it rests on. */
  const undercuts = (row: Tagged, loss: Loss): boolean => {
    const target = lower(row.record.key)
    const keep = new Set(row.record.keep ?? [])
    const visited = new Set<string>()
    for (let step: Tagged | undefined = loss.by; step && step.id !== genesis.id && !visited.has(step.id);) {
      visited.add(step.id)
      const issuer = lower(step.record.issuer)
      if (issuer === target) return !keep.has(step.id)
      step = admittedBy.get(issuer)
    }
    return false
  }

  admit(genesis)
  for (const row of ordered) {
    if (row.id === genesis.id || dropped.has(row.id)) continue
    const { record } = row
    const key = lower(record.key)
    const issuer = lower(record.issuer)
    const target = members.get(key)
    if (record.typ === 'entry' && issuer === key) {
      if (!target || target.rosterKey !== signers.get(row.id) || record.epoch <= (epochs.get(key) ?? 0)) continue
      members.set(key, { ...target, controller: false, rosterKey: null, gaveUp: row as Tagged<MeshEntry> })
      state.accepted.push(row)
      continue
    }
    // What another device gave it, given up since or not: the record that ends that also settles what it signed.
    const held = target ? signingKey(target.row.record) : null
    const ends = target?.row.record.controller === true && !(record.typ === 'entry' && record.controller === true)
    const signer = signers.get(row.id)
    const loss = lost.get(issuer)
    const allowed = members.get(issuer)?.rosterKey === signer
      || (loss !== undefined && loss.rosterKey === signer && (record.typ === 'removal' || ends) && undercuts(row, loss))
    if (!allowed) continue
    if (record.typ === 'entry') {
      if (record.epoch <= (epochs.get(key) ?? 0)) continue
      if ([...members].some(([other, member]) => other !== key && member.row.record.environmentId === record.environmentId)) continue
    } else if (!target || record.epoch < target.row.record.epoch) continue
    if (held && (record.typ === 'removal' || !signingKey(record))) {
      const entry = { by: row, rosterKey: held }
      lost.set(key, entry)
      state.losses.push(entry)
    }
    if (record.typ === 'removal' || ends) state.ending.add(row.id)
    if (record.typ === 'entry') admit(row as Tagged<MeshEntry>)
    else {
      members.delete(key)
      epochs.set(key, Math.max(epochs.get(key) ?? 0, record.epoch))
      state.accepted.push(row)
    }
  }
  return state
}

function memberFrom({ row, gaveUp, controller, rosterKey }: Current): RosterMember {
  const { record, id } = row
  const offeredKey = (gaveUp ?? row).record.rosterKey
  return {
    key: lower(record.key),
    publicKey: lower(record.publicKey),
    environmentId: record.environmentId,
    name: record.name,
    kind: record.kind,
    admin: rosterKey !== null,
    owner: false,
    controller,
    epoch: record.epoch,
    ...(offeredKey ? { rosterKey: lower(offeredKey) } : {}),
    routes: (record.routes ?? []).map((route) => ({ url: route.url })),
    entryId: id,
  }
}
