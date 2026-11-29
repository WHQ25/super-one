/**
 * node_modules/.bin/tsx apps/cli/scripts/benchmark-remote-first-paint.ts --node-home ~/.superone/alpha/node
 *
 * What a controlling desktop receives from a CLI node between a fresh socket
 * and a painted chat, per RPC: the JSON the node produced and the bytes that
 * crossed the socket. Run the same script in two checkouts to compare them.
 *
 * The node's database is copied (`VACUUM INTO`) into a temporary home and a
 * second node serves that copy on a loopback port with simulated harnesses,
 * so the node that owns `--node-home` is only read.
 *
 * Options: --session <id> (repeatable; default every session with messages),
 * --viewport <width>x<height> (default 900x800), --json <file>.
 */
import Database from 'better-sqlite3'
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Socket } from 'node:net'
import type { TranscriptWindowRequest, TranscriptWindowResult } from '@superone/shared/environment/transcript-window'
import { loadRemoteTranscriptWindow } from '../../desktop/src/main/environment/remote-transcript-window'
import { startNodeRuntime } from '../src/runtime'
import { connectAuthedRpc } from '../src/test/ws-rpc'

/** Links the totals are projected onto: the slow SSH route measured in the field, and two faster ones. */
const LINKS = [
  { name: 'slow ssh', bytesPerSecond: 10 * 1024, rttMs: 350 },
  { name: 'dsl', bytesPerSecond: 250 * 1024, rttMs: 80 },
  { name: 'lan', bytesPerSecond: 12 * 1024 * 1024, rttMs: 2 },
]

interface Read { step: string; method: string; jsonBytes: number; wireBytes: number; ms: number }

function args(name: string): string[] {
  const out: string[] = []
  for (let i = 2; i < process.argv.length; i++) if (process.argv[i] === `--${name}` && process.argv[i + 1]) out.push(process.argv[++i]!)
  return out
}

const size = (value: unknown): number => value === undefined ? 0 : Buffer.byteLength(JSON.stringify(value))
const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`

async function main(): Promise<void> {
  const source = resolve((args('node-home')[0] ?? '~/.superone/node').replace(/^~/, homedir()))
  if (!existsSync(join(source, 'state.sqlite'))) throw new Error(`No state.sqlite under ${source}`)
  const [width, height] = (args('viewport')[0] ?? '900x800').split('x').map(Number)
  const viewport = { width: width!, height: height! }
  /** Characters that fill the pane once, as `windowBudget` estimates them. */
  const screenChars = (viewport.width / 8) * (viewport.height / 22)

  const nodeHome = mkdtempSync(join(tmpdir(), 'first-paint-node-'))
  const live = new Database(join(source, 'state.sqlite'), { readonly: true })
  live.prepare('VACUUM INTO ?').run(join(nodeHome, 'state.sqlite'))
  live.close()
  // Rows name the environment that wrote them.
  if (existsSync(join(source, 'environment-id'))) copyFileSync(join(source, 'environment-id'), join(nodeHome, 'environment-id'))

  const runtime = await startNodeRuntime({ nodeHome, bindHost: '127.0.0.1', bindPort: 0, simulatedHarness: true })
  const reads: Read[] = []
  /** What the sockets negotiated: `permessage-deflate` when the node compresses. */
  let extensions = ''
  try {
    const connect = async () => {
      const client = await connectAuthedRpc(runtime, 'first-paint-benchmark')
      const tcp = (client.socket as unknown as { _socket: Socket })._socket
      extensions = client.socket.extensions
      let json = 0
      client.socket.on('message', (data: Buffer) => { json += data.length })
      /** One request and everything the node sent until its reply. */
      const read = async <T>(step: string, method: string, payload: unknown = {}): Promise<T> => {
        const before = { json, wire: tcp.bytesRead, at: performance.now() }
        const result = await client.rpc(method, payload) as T
        reads.push({ step, method, jsonBytes: json - before.json, wireBytes: tcp.bytesRead - before.wire, ms: Math.round(performance.now() - before.at) })
        return result
      }
      /** Pushed frames that follow a subscribe, counted until the socket has been quiet for a moment. */
      const settle = async (step: string, method: string): Promise<void> => {
        const before = { json, wire: tcp.bytesRead }
        let seen = -1
        while (seen !== tcp.bytesRead) {
          seen = tcp.bytesRead
          await new Promise((done) => setTimeout(done, 150))
        }
        reads.push({ step, method, jsonBytes: json - before.json, wireBytes: tcp.bytesRead - before.wire, ms: 0 })
      }
      return { client, read, settle }
    }

    // What every (re)connect issues before any chat opens: the environment, the
    // session feed's head and list topics, and the sidebar's lists.
    const shell = await connect()
    const descriptor = await shell.read<{ environmentId: string }>('connect', 'environment.descriptor')
    await shell.read('connect', 'session.hostActionsPoll', { waitMs: 0, limit: 200 })
    const head = await shell.read<{ snapshotSequence: string }>('connect', 'session.snapshot', { omitSessions: true })
    const environmentId = descriptor.environmentId
    await shell.read('connect', 'topic.subscribe', {
      subscriptionId: 'first-paint', afterSequence: head.snapshotSequence,
      topics: (['sessionList', 'projects', 'environment'] as const).map((kind) => ({ kind, environmentId })),
    })
    await shell.settle('connect', 'topic.subscribe (pushed)')
    const projects = await shell.read<Array<{ projectId: string }>>('sidebar', 'project.list')
    const sessions: Array<{ sessionId: string; title?: string }> = []
    for (const project of projects) {
      const page = await shell.read<unknown>('sidebar', 'session.list', { projectId: project.projectId, limit: 50, offset: 0, rootsOnly: true })
      const rows = Array.isArray(page) ? page : (page as { sessions?: unknown[] })?.sessions ?? []
      sessions.push(...rows as Array<{ sessionId: string; title?: string }>)
    }
    await shell.read('sidebar', 'session.listPinned', {})
    shell.client.close()

    const wanted = args('session')
    const opened: Array<Record<string, unknown>> = []
    for (const session of sessions) {
      if (wanted.length && !wanted.includes(session.sessionId)) continue
      // A cold open: a socket that holds no window, as after an app start.
      const cold = await connect()
      const windows: TranscriptWindowResult[] = []
      const requests: TranscriptWindowRequest[] = []
      const call = (step: string) => async (request: TranscriptWindowRequest & { holder: string }) => {
        requests.push(request)
        const result = await cold.read<TranscriptWindowResult>(step, 'session.transcriptWindow', request)
        windows.push(result)
        return result
      }
      const first = reads.length
      const loaded = await loadRemoteTranscriptWindow(call('open'), null, { sessionId: session.sessionId, viewport })
      if (!loaded.snapshot.messages.length) { cold.client.close(); reads.length = first; continue }
      const result = windows.at(-1)!
      const kinds: Record<string, number> = {}
      for (const message of result.messages) for (const fragment of message.fragments) {
        const body = fragment.body
        const kind = !body ? 'held' : body.kind === 'block' ? `block:${body.block.type}` : body.kind
        kinds[kind] = (kinds[kind] ?? 0) + size(fragment)
      }
      // The chat pages older rows in while its top edge is within a screen of
      // the scrollport: after a tail shorter than two screens, once it has painted.
      const painted = reads.length
      const older = loaded.snapshot.transcriptWindow?.older
      if (older && (requests.at(-1)?.budget?.targetChars ?? Infinity) < 2 * screenChars) {
        await loadRemoteTranscriptWindow(call('fill'), loaded.held, { sessionId: session.sessionId, anchor: older, direction: 'before', viewport })
      }
      // Reconnect: main still holds the window, the new socket does not.
      const again = await connect()
      const reopenAt = reads.length
      await loadRemoteTranscriptWindow(async (request) => again.read<TranscriptWindowResult>('reopen', 'session.transcriptWindow', request), loaded.held, { sessionId: session.sessionId, viewport })
      const sum = (from: number, to: number, key: 'jsonBytes' | 'wireBytes') => reads.slice(from, to).reduce((total, read) => total + read[key], 0)
      opened.push({
        session: session.sessionId.slice(0, 8),
        total: result.total,
        rows: result.messages.length,
        fragments: result.messages.reduce((count, message) => count + message.fragments.length, 0),
        reads: painted - first,
        paintJson: sum(first, painted, 'jsonBytes'),
        paintWire: sum(first, painted, 'wireBytes'),
        messages: size(result.messages),
        state: size(result.state),
        fillJson: sum(painted, reopenAt, 'jsonBytes'),
        fillWire: sum(painted, reopenAt, 'wireBytes'),
        reopenJson: sum(reopenAt, reads.length, 'jsonBytes'),
        reopenWire: sum(reopenAt, reads.length, 'wireBytes'),
        kinds,
      })
      cold.client.close()
      again.client.close()
    }

    const group = (step: string) => reads.filter((read) => read.step === step)
    const total = (rows: Read[], key: 'jsonBytes' | 'wireBytes') => rows.reduce((bytes, read) => bytes + read[key], 0)
    console.log(`\nviewport ${viewport.width}x${viewport.height}, ${sessions.length} sessions, ${projects.length} projects`)
    console.log(`socket extensions: ${extensions || 'none'}`)
    console.table([...group('connect'), ...group('sidebar')].map((read) => ({ step: read.step, method: read.method, json: kb(read.jsonBytes), wire: kb(read.wireBytes) })))
    console.table(opened.map(({ kinds: _kinds, ...row }) => Object.fromEntries(Object.entries(row).map(([key, value]) =>
      [key, typeof value === 'number' && !['total', 'rows', 'fragments', 'reads'].includes(key) ? kb(value) : value]))))
    for (const row of opened) console.log(row.session, Object.fromEntries(Object.entries(row.kinds as Record<string, number>).sort((a, b) => b[1] - a[1]).map(([kind, bytes]) => [kind, kb(bytes)])))

    // A link drains its queue in order, so a chat paints once everything issued
    // before it and its own window have arrived.
    const shellWire = total([...group('connect'), ...group('sidebar')], 'wireBytes')
    // The desktop issues these side by side; the longest chain is descriptor, feed head, subscribe.
    const shellTrips = 3
    const worst = opened.reduce<Record<string, unknown> | null>((max, row) => !max || (row.paintWire as number) > (max.paintWire as number) ? row : max, null)
    const mean = (key: string) => opened.reduce((bytes, row) => bytes + (row[key] as number), 0) / Math.max(1, opened.length)
    const projection = LINKS.map((link) => {
      const seconds = (bytes: number, trips: number) => Number((bytes / link.bytesPerSecond + trips * link.rttMs / 1000).toFixed(1))
      return {
        link: link.name,
        'sidebar s': seconds(shellWire, shellTrips),
        ...(worst ? {
          'chat paint s (mean)': seconds(mean('paintWire'), 1),
          'chat paint s (largest)': seconds(worst.paintWire as number, worst.reads as number),
          'connect + largest chat s': seconds(shellWire + (worst.paintWire as number), shellTrips + (worst.reads as number)),
          'reopen s (largest)': seconds(Math.max(...opened.map((row) => row.reopenWire as number)), 1),
        } : {}),
      }
    })
    console.table(projection)
    const out = args('json')[0]
    if (out) writeFileSync(out, JSON.stringify({ viewport, reads, opened, projection }, null, 2))
  } finally {
    await runtime.stop().catch(() => {})
    rmSync(nodeHome, { recursive: true, force: true })
  }
}

main().then(() => process.exit(0), (error) => {
  console.error(error)
  process.exit(1)
})
