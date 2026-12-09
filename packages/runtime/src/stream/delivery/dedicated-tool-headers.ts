import { isSuperoneMcpServerName, parseMcpToolName } from '@superone/shared/tool-ui'
import { compactMediaToolResult, unwrapMcpEnvelope } from './remote-content'

/**
 * Collapsed headers of the SuperOne rows that draw their own chrome (browser,
 * device, terminal, collaboration, `session_read`). A header is the call's
 * result in its own format, cut to the fields the collapsed row and its
 * expand affordance read: statuses, counts, names, the error line. The row
 * paints it on first frame and loads the full result when opened. Bodies
 * (page text, screens, messages, transcripts) stay behind `remoteDetail`.
 *
 * Every family here pairs with a presenter that loads its detail on open; a
 * tool absent from `FAMILIES` keeps the empty shell and loads when shown.
 */

/** The visible part of an error, reason or title: the row shows one truncated line. */
const TEXT_MAX = 200
/** A body the row only needs to know is there. */
const PRESENT = '…'

type Json = Record<string, unknown>

interface Family {
  /** A JSON result, as the header. */
  json(record: Json): Json
  /** A non-JSON successful result. */
  text?(text: string): string
  /** A failed call's presenter prints its raw text; otherwise its JSON is reduced. */
  errorText: boolean
}

function record(value: unknown): Json | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined
}

function clip(text: string): string {
  return text.length > TEXT_MAX ? text.slice(0, TEXT_MAX) : text
}

/** Primitive fields, strings clipped. */
function scalars(source: Json, keys: readonly string[]): Json {
  const out: Json = {}
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'string') out[key] = clip(value)
    else if (typeof value === 'number' || typeof value === 'boolean') out[key] = value
  }
  return out
}

/** Arrays the row only counts, as that many placeholders. */
function counts(source: Json, keys: readonly string[]): Json {
  const out: Json = {}
  for (const key of keys) {
    const value = source[key]
    if (Array.isArray(value)) out[key] = new Array<number>(value.length).fill(0)
  }
  return out
}

function nested(source: Json, key: string, keys: readonly string[]): Json {
  const value = record(source[key])
  if (!value) return {}
  const picked = scalars(value, keys)
  return Object.keys(picked).length ? { [key]: picked } : {}
}

/** `name[N]` array headers and `total:` lines, which the TOON readers count. */
function toonCounts(text: string): string {
  const lines: string[] = []
  const total = /(?:^|\n)total: (\d+)/.exec(text)
  if (total) lines.push(`total: ${total[1]}`)
  const seen = new Set<string>()
  for (const match of text.matchAll(/(?:^|\n)\s*([A-Za-z_]\w*)\[(\d+)\]/g)) {
    if (seen.has(match[1]!)) continue
    seen.add(match[1]!)
    lines.push(`${match[1]}[${match[2]}]`)
  }
  return lines.length ? lines.join('\n') : PRESENT
}

/** `device_list` answers a total or the entries of one tier; the row shows how many. */
function deviceTotal(source: Json): Json {
  if (typeof source.total === 'number') return { total: source.total }
  const tiers = ['models', 'devices', 'running', 'recent'].filter((key) => Array.isArray(source[key]))
  if (!tiers.length) return {}
  const tierKeys = Array.isArray(source.models) ? ['models'] : Array.isArray(source.devices) ? ['devices'] : tiers
  return { total: tierKeys.reduce((sum, key) => sum + (source[key] as unknown[]).filter((entry) => record(entry)).length, 0) }
}

const browser: Family = {
  errorText: true,
  json: (source) => ({
    ...scalars(source, ['ok', 'error', 'status', 'reason', 'exists', 'count', 'path']),
    ...counts(source, ['closed']),
    ...nested(source, 'screenshot', ['path', 'width', 'height']),
    ...nested(source, 'recording', ['savedPath', 'path', 'mimeType', 'durationMs']),
  }),
  text: toonCounts,
}

const device: Family = {
  errorText: true,
  json: (source) => {
    const named = record(source.device)
    const controlled = Array.isArray(source.controlled)
      ? source.controlled.flatMap((entry) => typeof record(entry)?.name === 'string' ? [{ name: clip(record(entry)!.name as string) }] : [])
      : undefined
    return {
      ...scalars(source, ['status', 'runId', 'orientation', 'settled', 'truncated', 'alreadyRunning', 'alreadyControlled',
        'outcome', 'reason', 'failure', 'matches', 'waitedMs']),
      ...(typeof source.device === 'string' ? { device: clip(source.device) } : {}),
      ...(typeof named?.name === 'string' ? { device: { name: clip(named.name) } } : {}),
      ...(controlled?.length ? { controlled } : {}),
      ...deviceTotal(source),
      ...nested(source, 'image', ['path', 'mimeType']),
    }
  },
}

const terminal: Family = {
  errorText: true,
  json: (source) => {
    const screen = Array.isArray(source.screen) && source.screen.length > 0
    const scrollback = typeof source.scrollback === 'string' && source.scrollback.length > 0
    return {
      ...scalars(source, ['status', 'reason', 'tab', 'command']),
      ...counts(source, ['closed']),
      // The row offers the screen behind expand; one blank line says it has one.
      ...(screen || scrollback ? { screen: [''] } : {}),
    }
  },
  text: (text) => {
    const count = /^count:\s*(\d+)/m.exec(text)
    return count ? `count: ${count[1]}` : PRESENT
  },
}

function launch(entry: unknown): Json {
  const source = record(entry) ?? {}
  return { ...scalars(source, ['title', 'name', 'launchId']), ...nested(source, 'config', ['title', 'name']) }
}

const collaboration: Family = {
  errorText: false,
  json: (source) => ({
    ...scalars(source, ['status', 'title', 'name', 'sessionId', 'environmentId', 'peerSessionId', 'reused', 'remaining']),
    ...nested(source, 'to', ['title', 'name', 'sessionId']),
    ...(Array.isArray(source.launches) ? { launches: source.launches.map(launch) } : {}),
    // Its fields are the start row's details, which load when the row opens.
    ...(record(source.config) ? { config: {} } : {}),
    ...counts(source, ['messages']),
  }),
}

/** `remoteRows` marks the archive row's header (see `compactToolHeader`). */
const sessionRead: Family = {
  errorText: false,
  json: (source) => ({
    remoteRows: 0,
    ...scalars(source, ['status', 'message', 'title', 'view', 'sessionId']),
    ...nested(source, 'tool', ['toolName']),
  }),
  // A transcript page names its session on a `title:` line.
  text: (text) => {
    const title = /^title:\s*([^·\n]+)/m.exec(text)?.[1]?.trim()
    return JSON.stringify({ remoteRows: 0, ...(title ? { title: clip(title) } : {}) })
  },
}

const FAMILIES: Record<string, Family> = {
  browser_act: browser,
  browser_evaluate: browser,
  browser_network: browser,
  browser_query: browser,
  browser_snapshot: browser,
  browser_tabs: browser,
  browser_wait_for: browser,
  device_act: device,
  device_boot: device,
  device_configure: device,
  device_list: device,
  device_query: device,
  device_release: device,
  device_request_control: device,
  device_snapshot: device,
  device_wait_for: device,
  terminal_act: terminal,
  terminal_snapshot: terminal,
  terminal_tabs: terminal,
  terminal_wait_for: terminal,
  session_collab_detach: collaboration,
  session_collab_request: collaboration,
  session_collab_retrieve: collaboration,
  session_collab_send: collaboration,
  session_collab_start: collaboration,
  session_read: sessionRead,
}

function parseObject(text: string): Json | undefined {
  if (!text.trimStart().startsWith('{')) return undefined
  try { return record(JSON.parse(text)) } catch { return undefined }
}

/**
 * The collapsed header of a dedicated SuperOne row, or undefined when the tool
 * has none. `failed` covers errors, timeouts and denials.
 */
export function dedicatedToolHeader(toolName: string, result: string, failed: boolean): string | undefined {
  const name = parseMcpToolName(toolName)
  if (!name || !isSuperoneMcpServerName(name.serverName)) return
  const family = Object.hasOwn(FAMILIES, name.mcpToolName) ? FAMILIES[name.mcpToolName] : undefined
  if (!family) return
  const text = unwrapMcpEnvelope(result)
  const parsed = parseObject(text)
  if (failed || text.startsWith('[Error]') || text.startsWith('[denied] ')) {
    return family.errorText || !parsed || text.startsWith('[denied] ') ? clip(text) : JSON.stringify(family.json(parsed))
  }
  if (!parsed) return family.text ? family.text(text) : PRESENT
  // A screenshot keeps the fields the media gallery locates it by.
  const media = compactMediaToolResult(result)
  return JSON.stringify({ ...(media ? JSON.parse(media) as Json : {}), ...family.json(parsed) })
}
