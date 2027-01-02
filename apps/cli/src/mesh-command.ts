import WebSocket from 'ws'
import { resolveNodeHome, nodePaths } from './config'
import {
  addMeshMember,
  forgetPersonalMesh,
  leavePersonalMesh,
  listMeshes,
  keptPersonalMeshHome,
  meshHomeById,
  returnToPersonalMesh,
  setPersonalMeshWorker,
  createMesh,
  forgetMeshProfile,
  handoverMesh,
  leaveMesh,
  listMeshProfiles,
  meshStatus,
  readMeshLocalLimits,
  removeMeshMember,
  setMeshMemberBlocks,
  writeMeshLocalLimits,
  ROSTER_KEY_FILE_WARNING,
  startMeshAdmit,
  startMeshJoin,
  switchMeshProfile,
} from '@superone/runtime/mesh'
import { MANAGED_MESH_CREATION } from '@superone/shared/mesh/roster-encoding'

export function openPairSocket(url: string) {
  const ws = new WebSocket(url)
  const socket = {
    send: (data: string) => ws.send(data),
    close: () => ws.close(1000),
    onopen: null as ((ev?: unknown) => void) | null,
    onmessage: null as ((ev: { data: string }) => void) | null,
    onclose: null as ((ev?: unknown) => void) | null,
    onerror: null as ((ev?: unknown) => void) | null,
  }
  ws.on('open', () => socket.onopen?.())
  ws.on('message', (raw) => socket.onmessage?.({ data: raw.toString() }))
  ws.on('close', () => socket.onclose?.())
  ws.on('error', () => socket.onerror?.())
  return socket
}

function argValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  if (index >= 0 && index + 1 < args.length) return args[index + 1]
  return undefined
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2))
}

const VALUE_FLAGS = new Set([
  '--home',
  '--name',
  '--kind',
  '--key',
  '--public-key',
  '--environment-id',
  '--roster-key',
  '--epoch',
  '--keep',
  '--to',
  '--to-roster-key',
  '--number',
  '--relay',
  '--room',
  '--temp-key',
  '--code',
  '--mesh-id',
  '--disable',
  '--member',
  '--block',
])

function positionalArgs(args: string[]): string[] {
  const result: string[] = []
  for (let i = 0; i < args.length; i += 1) {
    const cur = args[i]!
    if (VALUE_FLAGS.has(cur)) {
      i += 1
      continue
    }
    if (cur.startsWith('--')) continue
    result.push(cur)
  }
  return result
}

/** The home of the mesh `--mesh-id` names, or the managed mesh's without it. An id of no mesh here is never taken for the managed one. */
function namedMesh(home: string, argv: string[]): string {
  if (!argv.includes('--mesh-id')) return home
  const meshId = argValue(argv, '--mesh-id')
  const named = meshId && (keptPersonalMeshHome(home, meshId) ?? meshHomeById(home, meshId))
  if (!named) throw new Error('--mesh-id names no mesh of this machine')
  return named
}

export async function runMeshCommand(argv: string[]): Promise<void> {
  const home = resolveNodeHome(argValue(argv, '--home'))
  const positional = positionalArgs(argv)
  const sub = positional[0]
  const warning = { warning: ROSTER_KEY_FILE_WARNING, rosterKeyPath: nodePaths(home).rosterKey }
  try {
    if (sub === 'create') {
      if (!MANAGED_MESH_CREATION) throw new Error('Create a mesh in the SuperOne app, then add this machine to it')
      print({ ...createMesh(home, { name: argValue(argv, '--name'), kind: argValue(argv, '--kind') || 'node' }), ...warning })
      return
    }
    if (sub === 'status') {
      const status = meshStatus(namedMesh(home, argv))
      print({ ...(status.inMesh ? { ...status, ...warning } : status), meshes: listMeshes(home) })
      return
    }
    if (sub === 'worker') {
      // Whether the controllers of a personal mesh may use this machine is decided only on it.
      const meshId = argValue(argv, '--mesh-id')
      const value = positional[1]
      if (!meshId || (value !== 'on' && value !== 'off')) throw new Error('worker needs on or off, and --mesh-id')
      setPersonalMeshWorker(namedMesh(home, argv), value === 'on')
      print({ meshId, worker: value === 'on' })
      return
    }
    if (sub === 'leave') {
      const named = namedMesh(home, argv)
      if (named !== home) {
        leavePersonalMesh(named)
        print({ meshes: listMeshes(home) })
        return
      }
      print({ ...leaveMesh(home), profiles: listMeshProfiles(home) })
      return
    }
    if (sub === 'limits') {
      // Local limits are set only on this machine; no grant or admin lifts them. Without --mesh-id they hold in every mesh.
      const target = namedMesh(home, argv)
      const disable = argValue(argv, '--disable')
      const member = argValue(argv, '--member')
      const block = argValue(argv, '--block')
      const list = (value: string) => value.split(',').map((item) => item.trim()).filter(Boolean)
      if (disable !== undefined) writeMeshLocalLimits(target, { disabledCapabilities: list(disable) })
      if (member && block !== undefined) setMeshMemberBlocks(target, member, list(block))
      else if (member || block !== undefined) throw new Error('limits needs --member KEY with --block CAPS')
      print(readMeshLocalLimits(target))
      return
    }
    if (sub === 'profiles') {
      print({ profiles: listMeshProfiles(home) })
      return
    }
    if (sub === 'switch' || sub === 'forget') {
      const meshId = argValue(argv, '--mesh-id')
      if (!meshId) throw new Error(`${sub} needs --mesh-id`)
      const personal = keptPersonalMeshHome(home, meshId)
      if (personal) {
        if (sub === 'switch') returnToPersonalMesh(personal)
        else forgetPersonalMesh(personal)
        print({ meshes: listMeshes(home) })
        return
      }
      print(sub === 'switch' ? switchMeshProfile(home, meshId) : { profiles: forgetMeshProfile(home, meshId) })
      return
    }
    if (sub === 'admin' && positional[1] === 'add') {
      const key = argValue(argv, '--key')
      const publicKey = argValue(argv, '--public-key')
      const environmentId = argValue(argv, '--environment-id')
      const name = argValue(argv, '--name')
      const admin = argv.includes('--admin')
      const rosterKey = argValue(argv, '--roster-key')
      if (!key || !publicKey || !environmentId || !name) throw new Error('admin add needs --key --public-key --environment-id --name')
      if (admin && !rosterKey) throw new Error('admin add with --admin needs --roster-key')
      print({
        ...addMeshMember(home, {
          key,
          publicKey,
          environmentId,
          name,
          kind: argValue(argv, '--kind'),
          admin,
          rosterKey,
        }),
        ...warning,
      })
      return
    }
    if (sub === 'admin' && positional[1] === 'remove') {
      const key = argValue(argv, '--key')
      const epoch = Number(argValue(argv, '--epoch') || '1')
      if (!key) throw new Error('admin remove needs --key')
      const keep = argValue(argv, '--keep')
      print({ ...removeMeshMember(home, { key, epoch, ...(keep ? { keep: keep.split(',') } : {}) }), ...warning })
      return
    }
    if (sub === 'handover') {
      const to = argValue(argv, '--to')
      const toRosterKey = argValue(argv, '--to-roster-key')
      if (!to || !toRosterKey) throw new Error('handover needs --to and --to-roster-key')
      const rawNum = argValue(argv, '--number')
      print({
        ...handoverMesh(home, { to, toRosterKey, ...(rawNum ? { number: Number(rawNum) } : {}) }),
        ...warning,
      })
      return
    }
    if (sub === 'join') {
      const relay = argValue(argv, '--relay')
      const channelId = argValue(argv, '--room')
      const tempKeyHex = argValue(argv, '--temp-key')
      const code = argValue(argv, '--code')
      const meshId = argValue(argv, '--mesh-id')
      if (!relay || !channelId || !tempKeyHex || !code || !meshId) {
        print({
          inMesh: meshStatus(home).inMesh,
          message: 'Join reuses the pairing room and a six-digit confirmation code.',
          ...warning,
        })
        return
      }
      const room = {
        relayUrl: relay,
        channelId,
        tempKeyHex,
        code,
        meshId,
        openSocket: openPairSocket,
        // The node serves its own relay room on the relay it joined through.
        routes: [{ url: relay }],
        ...(argValue(argv, '--name') ? { name: argValue(argv, '--name') } : {}),
        ...(argValue(argv, '--kind') ? { kind: argValue(argv, '--kind') } : {}),
      }
      if (argv.includes('--admit')) {
        const admitted = await startMeshAdmit(home, room).done
        print({ ...meshStatus(home), admitted: admitted.key, ...warning })
        return
      }
      const joined = await startMeshJoin(home, { ...room, ...(argv.includes('--no-worker') ? { worker: false } : {}) }).done
      print({ ...joined.status, adminFingerprint: joined.adminFingerprint, ...warning })
      return
    }
    throw new Error('Usage: superone mesh <create|status|worker on|worker off|leave|profiles|switch|forget|limits|admin add|admin remove|handover|join> [--home DIR]')
  } catch (error) {
    print({ ok: false, message: error instanceof Error ? error.message : String(error), ...warning })
    process.exitCode = 1
  }
}
