import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { checkBotScript, type ValidateAction } from './script-process'
import type {
  BotBehaviorCatalog,
  BotBehaviorDecision,
  BotBehaviorDryRunResult,
  BotBehaviorDryRunTraceEntry,
  BotBehaviorPipelineDryRunResult,
  BotBehaviorPipelineDryRunStep,
  BotBehaviorReleaseLock,
  BotBehaviorTestFileResult,
  BotBehaviorTestResult,
  BotPipelineDeclaration,
  BotPipelineEventType,
  BotPipelineInput,
  BotPipelineManifest,
  BotPipelineStep,
} from '@superone/shared/bot-program'
import {
  BOT_BEHAVIOR_EVENT_BY_TYPE,
  BOT_PIPELINE_EVENT_TYPES,
  isBotPipelineEventType,
  isPipelineDeclaration,
  isPipelineParallel,
  normalizePipelineNode,
} from '@superone/shared/bot-program'

import {
  BOT_BEHAVIORS_DIR,
  BOT_ACTIONS_DIR,
} from './behavior-templates'
import {
  BOT_DECLARATION_FILE,
  BOT_DEFAULT_BASE_ID,
  BOT_LOCK_FILE,
  DEFAULT_BASE_PIPELINE_EVENTS,
  compareCodeUnits,
  getBuiltinBehaviorCatalog,
} from './behavior-catalog'
import { validatePipelineDeclaration, validatePipelineStepList } from './behavior-declaration'
export * from './behavior-templates'

export const BOT_PIPELINE_FILE = 'pipeline.json'
export const BOT_SESSION_ROUTER_BEHAVIOR_ID = 'session-router'
export const BOT_DISPATCH_BEHAVIOR_ID = 'dispatch'
export const BOT_EVOLUTION_BEHAVIOR_ID = 'evolution'
export const BOT_BEHAVIOR_ENTRY_FILE = 'index.ts'
export const BOT_BEHAVIOR_TEST_FILE = 'index.test.ts'
export const DEFAULT_BEHAVIOR_TIMEOUT_MS = 30_000
export const BOT_PIPELINE_EVENTS: readonly BotPipelineEventType[] = BOT_PIPELINE_EVENT_TYPES

export const INITIAL_PIPELINE_MANIFEST: BotPipelineManifest = DEFAULT_BASE_PIPELINE_EVENTS

export function botBehaviorsDir(botHomePath: string): string {
  return join(botHomePath, BOT_BEHAVIORS_DIR)
}

export function botActionsDir(botHomePath: string): string {
  return join(botHomePath, BOT_ACTIONS_DIR)
}

export function botPipelinePath(botHomePath: string): string {
  return join(botBehaviorsDir(botHomePath), BOT_PIPELINE_FILE)
}

export function behaviorEntryRelPath(id: string): string {
  return `${id}/${BOT_BEHAVIOR_ENTRY_FILE}`
}

export function behaviorTestRelPath(id: string): string {
  return `${id}/${BOT_BEHAVIOR_TEST_FILE}`
}

export function behaviorEntryPath(behaviorsDir: string, id: string): string {
  return join(behaviorsDir, id, BOT_BEHAVIOR_ENTRY_FILE)
}

export function behaviorTestPath(behaviorsDir: string, id: string): string {
  return join(behaviorsDir, id, BOT_BEHAVIOR_TEST_FILE)
}

export function defaultBehaviorFiles(catalog: BotBehaviorCatalog = getBuiltinBehaviorCatalog()): Record<string, string> {
  const base = catalog.bases.find((item) => item.id === BOT_DEFAULT_BASE_ID)
  const files: Record<string, string> = {
    [BOT_PIPELINE_FILE]: `${JSON.stringify(base?.events ?? INITIAL_PIPELINE_MANIFEST, null, 2)}\n`,
  }
  for (const id of Object.keys(base?.defaultDependencies ?? {}).sort(compareCodeUnits)) {
    const dep = base!.defaultDependencies[id]!
    const catalogId = dep.catalogId ?? id
    const entry = catalog.behaviors.find((item) => item.id === catalogId)
    if (!entry) continue
    for (const [relPath, content] of Object.entries(entry.files)) {
      files[`${id}/${relPath}`] = content
    }
  }
  return files
}

export function ensureBotBehaviorsWorkspace(botHomePath: string): {
  behaviorsDir: string
  actionsDir: string
  pipelinePath: string
} {
  const behaviorsDir = botBehaviorsDir(botHomePath)
  const actionsDir = botActionsDir(botHomePath)
  mkdirSync(behaviorsDir, { recursive: true })
  mkdirSync(actionsDir, { recursive: true })

  const defaults = defaultBehaviorFiles()
  for (const [relPath, content] of Object.entries(defaults)) {
    const target = join(behaviorsDir, relPath)
    mkdirSync(dirname(target), { recursive: true })
    if (!existsSync(target)) writeFileSync(target, content, 'utf8')
  }

  return { behaviorsDir, actionsDir, pipelinePath: join(behaviorsDir, BOT_PIPELINE_FILE) }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function validatePipelineManifest(raw: unknown): { ok: true; value: BotPipelineManifest } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) return { ok: false, error: 'pipeline.json must be a JSON object.' }
  for (const key of Object.keys(raw)) {
    if (key === 'message') {
      return { ok: false, error: 'pipeline.json uses unsupported legacy event key "message". Replace it with "message_received".' }
    }
    if (!isBotPipelineEventType(key)) {
      return { ok: false, error: `pipeline.json contains unknown event key "${key}".` }
    }
  }
  const manifest: BotPipelineManifest = {}
  for (const eventType of BOT_PIPELINE_EVENTS) {
    const list = raw[eventType]
    if (list === undefined) continue
    const parsed = validatePipelineStepList(list, eventType, new Set<string>())
    if (!parsed.ok) return { ok: false, error: parsed.error.message }
    manifest[eventType] = parsed.value
  }
  return { ok: true, value: manifest }
}

export function readPipelineManifest(behaviorsDir: string): { ok: true; value: BotPipelineManifest } | { ok: false; error: string } {
  const filePath = join(behaviorsDir, BOT_PIPELINE_FILE)
  if (!existsSync(filePath)) return { ok: true, value: {} }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
    return validatePipelineManifest(parsed)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function writePipelineManifest(behaviorsDir: string, manifest: BotPipelineManifest): void {
  const checked = validatePipelineManifest(manifest)
  if (!checked.ok) throw new Error(checked.error)
  mkdirSync(behaviorsDir, { recursive: true })
  writeFileSync(join(behaviorsDir, BOT_PIPELINE_FILE), `${JSON.stringify(checked.value, null, 2)}\n`, 'utf8')
}

export function readPipelineInput(behaviorsDir: string): { ok: true; value: BotPipelineInput } | { ok: false; error: string } {
  const filePath = join(behaviorsDir, BOT_PIPELINE_FILE)
  if (!existsSync(filePath)) return { ok: true, value: {} }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
    if (isPipelineDeclaration(parsed)) {
      const checked = validatePipelineDeclaration(parsed)
      return checked.ok ? { ok: true, value: checked.value } : { ok: false, error: checked.error.message }
    }
    return validatePipelineManifest(parsed)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function writePipelineInput(behaviorsDir: string, input: BotPipelineInput): void {
  if (isPipelineDeclaration(input)) {
    const checked = validatePipelineDeclaration(input)
    if (!checked.ok) throw new Error(checked.error.message)
    mkdirSync(behaviorsDir, { recursive: true })
    writeFileSync(join(behaviorsDir, BOT_PIPELINE_FILE), `${JSON.stringify(checked.value, null, 2)}\n`, 'utf8')
    return
  }
  writePipelineManifest(behaviorsDir, input)
}

export function readSnapshotDeclaration(snapshotDir: string): BotPipelineInput | null {
  const declPath = join(snapshotDir, BOT_DECLARATION_FILE)
  if (existsSync(declPath)) {
    try {
      const parsed = JSON.parse(readFileSync(declPath, 'utf8')) as unknown
      if (isPipelineDeclaration(parsed)) {
        const checked = validatePipelineDeclaration(parsed)
        return checked.ok ? checked.value : null
      }
      const manifest = validatePipelineManifest(parsed)
      return manifest.ok ? manifest.value : null
    } catch {
      return null
    }
  }
  const input = readPipelineInput(snapshotDir)
  return input.ok ? input.value : null
}

export function readSnapshotLock(snapshotDir: string): BotBehaviorReleaseLock | null {
  const lockPath = join(snapshotDir, BOT_LOCK_FILE)
  if (!existsSync(lockPath)) return null
  try {
    const parsed = JSON.parse(readFileSync(lockPath, 'utf8')) as BotBehaviorReleaseLock
    if (!parsed || typeof parsed !== 'object' || parsed.lockVersion !== 1) return null
    return parsed
  } catch {
    return null
  }
}

export function readLocalBehaviorFiles(behaviorsDir: string): Record<string, Record<string, string>> {
  if (!existsSync(behaviorsDir)) return {}
  const out: Record<string, Record<string, string>> = {}
  const walk = (root: string, current: string, prefix: string, files: Record<string, string>): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const abs = join(current, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(root, abs, rel, files)
      } else if (entry.isFile()) {
        files[rel] = readFileSync(abs, 'utf8')
      }
    }
  }
  for (const entry of readdirSync(behaviorsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const files: Record<string, string> = {}
    const subDir = join(behaviorsDir, entry.name)
    walk(subDir, subDir, '', files)
    if (Object.keys(files).length > 0) {
      out[entry.name] = files
    }
  }
  return out
}

export function extractExtraBehaviorFilesFromMap(
  files: Record<string, string>,
  excludeTopDirs: ReadonlySet<string> = new Set(),
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const relPath of Object.keys(files).sort(compareCodeUnits)) {
    if (!relPath || relPath === BOT_PIPELINE_FILE) continue
    const parts = relPath.split('/')
    const top = parts[0] ?? ''
    if (!top || top.startsWith('.') || top === 'node_modules') continue
    if (parts.length > 1 && excludeTopDirs.has(top)) continue
    out[relPath] = files[relPath]!
  }
  return out
}

export function readExtraBehaviorFiles(
  behaviorsDir: string,
  excludeTopDirs: ReadonlySet<string> = new Set(),
): Record<string, string> {
  if (!existsSync(behaviorsDir)) return {}
  const out: Record<string, string> = {}
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (!prefix && entry.isDirectory() && excludeTopDirs.has(entry.name)) continue
      if (!prefix && entry.isFile() && entry.name === BOT_PIPELINE_FILE) continue
      const abs = join(current, entry.name)
      if (entry.isDirectory()) walk(abs, rel)
      else if (entry.isFile()) out[rel] = readFileSync(abs, 'utf8')
    }
  }
  walk(behaviorsDir, '')
  return out
}

export function ensurePipelineDeclaration(input: BotPipelineInput): BotPipelineDeclaration | null {
  return isPipelineDeclaration(input) ? input : null
}

export function isTestFileName(name: string): boolean {
  return /\.test\.(ts|mts|cts|js|mjs|cjs)$/i.test(name)
}

export function pairedTestFile(dir: string, file: string): string | undefined {
  const candidate = file.replace(/\.(ts|mts|cts|js|mjs|cjs)$/i, '.test.$1')
  if (candidate !== file && existsSync(join(dir, candidate))) return candidate
  return undefined
}

export function listScriptEntries(dir: string): Array<{ file: string; testFile?: string }> {
  if (!existsSync(dir)) return []
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && /\.(ts|mts|cts|js|mjs|cjs)$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
  return names
    .filter((name) => !isTestFileName(name))
    .map((file) => {
      const testFile = pairedTestFile(dir, file)
      return { file, ...(testFile ? { testFile } : {}) }
    })
}

export function listBehaviorIds(behaviorsDir: string): string[] {
  if (!existsSync(behaviorsDir)) return []
  return readdirSync(behaviorsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && existsSync(join(behaviorsDir, entry.name, BOT_BEHAVIOR_ENTRY_FILE)))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
}

export function listTestFiles(dir: string, scope: 'behaviors' | 'actions' = 'actions'): string[] {
  if (!existsSync(dir)) return []
  if (scope === 'behaviors') {
    const out: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const subDir = join(dir, entry.name)
      const tests = readdirSync(subDir, { withFileTypes: true })
        .filter((item) => item.isFile() && isTestFileName(item.name))
        .map((item) => `${entry.name}/${item.name}`)
        .sort((a, b) => a.localeCompare(b))
      out.push(...tests)
    }
    return out.sort((a, b) => a.localeCompare(b))
  }
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isTestFileName(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
}

function extractObjectLiteralBody(source: string, anchor: RegExp): string | null {
  const match = anchor.exec(source)
  if (!match) return null
  const start = source.indexOf('{', match.index + match[0].length - 1)
  if (start < 0) return null
  let depth = 0
  let quote: string | null = null
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i]!
    if (quote) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start + 1, i)
    }
  }
  return null
}

function unescapeQuoted(raw: string): string {
  return raw.replace(/\\(.)/g, '$1')
}

function readMetaString(body: string, key: string): string | undefined {
  const match = new RegExp(`(?:^|[,\\s])${key}\\s*:\\s*(['"\`])((?:\\\\.|(?!\\1).)*)\\1`).exec(body)
  return match?.[2] ? unescapeQuoted(match[2]).trim() || undefined : undefined
}

function readMetaNumber(body: string, key: string): number | undefined {
  const match = new RegExp(`(?:^|[,\\s])${key}\\s*:\\s*([0-9]+(?:_[0-9]+)*)`).exec(body)
  if (!match?.[1]) return undefined
  const num = Number(match[1].replaceAll('_', ''))
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : undefined
}

function parseMetaFromSource(source: string): {
  name?: string
  description?: string
  actionsRevision?: string
  timeoutMs?: number
  descriptions?: Partial<Record<BotPipelineEventType, string>>
} {
  const body = extractObjectLiteralBody(source, /export\s+const\s+meta\s*=\s*\{/)
  if (!body) return {}
  const descBody = extractObjectLiteralBody(body, /(?:^|[,\s])descriptions\s*:\s*\{/)
  const descriptions: Partial<Record<BotPipelineEventType, string>> = {}
  if (descBody) {
    for (const eventType of BOT_PIPELINE_EVENTS) {
      const value = readMetaString(descBody, eventType)
      if (value) descriptions[eventType] = value
    }
  }
  return {
    ...extractBehaviorMeta({
      name: readMetaString(body, 'name'),
      description: readMetaString(body, 'description'),
      actionsRevision: readMetaString(body, 'actionsRevision'),
      timeoutMs: readMetaNumber(body, 'timeoutMs'),
    }),
    ...(Object.keys(descriptions).length > 0 ? { descriptions } : {}),
  }
}

function resolveHandlerImportRel(source: string, eventType: BotPipelineEventType): string | null {
  const handlersBody = extractObjectLiteralBody(source, /export\s+const\s+handlers\s*=\s*\{/)
  if (!handlersBody) return null
  const entryMatch = new RegExp(`(?:^|,)\\s*(?:['"]?${eventType}['"]?)\\s*(?::\\s*([A-Za-z_$][\\w$]*)|(?=\\s*(?:,|$)))`).exec(handlersBody)
  if (!entryMatch) return null
  const ident = entryMatch[1] ?? eventType
  const importRe = /import\s+(?:\*\s+as\s+)?([A-Za-z_$][\w$]*)\s+from\s+['"](\.[^'"]+)['"]/g
  let importMatch: RegExpExecArray | null
  while ((importMatch = importRe.exec(source)) !== null) {
    if (importMatch[1] === ident) return importMatch[2]!.replace(/^\.\//, '')
  }
  return null
}

export function resolveBehaviorEventView(
  behaviorsDir: string,
  id: string,
  eventType: BotPipelineEventType,
): { name?: string; description?: string; actionsRevision?: string; timeoutMs?: number; handlerFile: string; testFile?: string; source?: string; testSource?: string } {
  const indexRel = behaviorEntryRelPath(id)
  const indexAbs = behaviorEntryPath(behaviorsDir, id)
  if (!existsSync(indexAbs)) return { handlerFile: indexRel }
  try {
    const indexSource = readFileSync(indexAbs, 'utf8')
    const indexMeta = parseMetaFromSource(indexSource)
    const importedRel = resolveHandlerImportRel(indexSource, eventType)
    if (importedRel) {
      const behaviorDir = resolve(behaviorsDir, id)
      const handlerAbs = resolve(behaviorDir, importedRel)
      if (handlerAbs.startsWith(`${behaviorDir}${sep}`) && existsSync(handlerAbs)) {
        const handlerFile = `${id}/${importedRel}`
        const handlerSource = readFileSync(handlerAbs, 'utf8')
        const handlerMeta = parseMetaFromSource(handlerSource)
        const name = handlerMeta.name ?? indexMeta.name
        const description = handlerMeta.description ?? indexMeta.descriptions?.[eventType] ?? indexMeta.description
        const actionsRevision = handlerMeta.actionsRevision ?? indexMeta.actionsRevision
        const timeoutMs = handlerMeta.timeoutMs ?? indexMeta.timeoutMs
        const testFile = pairedTestFile(behaviorsDir, handlerFile) ?? pairedTestFile(behaviorsDir, indexRel)
        const testSource = testFile ? readFileSync(join(behaviorsDir, testFile), 'utf8') : undefined
        return {
          ...(name ? { name } : {}),
          ...(description ? { description } : {}),
          ...(actionsRevision ? { actionsRevision } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          handlerFile,
          ...(testFile ? { testFile } : {}),
          source: handlerSource,
          ...(testSource !== undefined ? { testSource } : {}),
        }
      }
    }
    const description = indexMeta.descriptions?.[eventType] ?? indexMeta.description
    const testFile = pairedTestFile(behaviorsDir, indexRel)
    const testSource = testFile ? readFileSync(join(behaviorsDir, testFile), 'utf8') : undefined
    return {
      ...(indexMeta.name ? { name: indexMeta.name } : {}),
      ...(description ? { description } : {}),
      ...(indexMeta.actionsRevision ? { actionsRevision: indexMeta.actionsRevision } : {}),
      ...(indexMeta.timeoutMs !== undefined ? { timeoutMs: indexMeta.timeoutMs } : {}),
      handlerFile: indexRel,
      ...(testFile ? { testFile } : {}),
      source: indexSource,
      ...(testSource !== undefined ? { testSource } : {}),
    }
  } catch {
    return { handlerFile: indexRel }
  }
}

export function resolveActionView(
  actionsDir: string,
  file: string,
  testFile?: string,
): { displayName?: string; description?: string; source?: string; testSource?: string } {
  const absPath = join(actionsDir, file)
  if (!existsSync(absPath)) return {}
  try {
    const source = readFileSync(absPath, 'utf8')
    const meta = parseMetaFromSource(source)
    const testAbsPath = testFile ? join(actionsDir, testFile) : undefined
    const testSource = testAbsPath && existsSync(testAbsPath) ? readFileSync(testAbsPath, 'utf8') : undefined
    return {
      ...(meta.name ? { displayName: meta.name } : {}),
      ...(meta.description ? { description: meta.description } : {}),
      source,
      ...(testSource !== undefined ? { testSource } : {}),
    }
  } catch {
    return {}
  }
}

export function extractBehaviorMeta(raw: unknown): { name?: string; description?: string; actionsRevision?: string; timeoutMs?: number } {
  if (!isPlainRecord(raw)) return {}
  const timeoutMs = typeof raw.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs) && raw.timeoutMs > 0
    ? Math.floor(raw.timeoutMs)
    : undefined
  return {
    ...(typeof raw.name === 'string' && raw.name.trim() ? { name: raw.name.trim() } : {}),
    ...(typeof raw.description === 'string' && raw.description.trim() ? { description: raw.description.trim() } : {}),
    ...(typeof raw.actionsRevision === 'string' && raw.actionsRevision.trim() ? { actionsRevision: raw.actionsRevision.trim() } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  }
}

export function normalizeBehaviorDecision(raw: unknown): BotBehaviorDecision {
  if (!isPlainRecord(raw)) return { action: 'continue' }
  if (raw.stop === true || raw.action === 'stop') {
    return { action: 'stop', ...(typeof raw.reason === 'string' ? { reason: raw.reason } : {}) }
  }
  const state = isPlainRecord(raw.state) ? raw.state : undefined
  return {
    action: 'continue',
    ...(state ? { state } : {}),
  }
}

function resolveTargetRel(scope: 'behaviors' | 'actions', file: string): string {
  if (scope === 'behaviors' && !file.includes('/') && !/\.(ts|mts|cts|js|mjs|cjs)$/i.test(file)) {
    return behaviorEntryRelPath(file)
  }
  return file
}

function resolveSafePath(baseDir: string, rel: string): string | null {
  const root = resolve(baseDir)
  const abs = resolve(root, rel)
  if (abs === root || !abs.startsWith(`${root}${sep}`)) return null
  return abs
}

export async function dryRunBehaviorFile(input: {
  botHomePath: string
  baseDir?: string
  scope: 'behaviors' | 'actions'
  file: string
  event?: unknown
  botInfo?: Record<string, unknown>
  initialKv?: Record<string, unknown>
  state?: Record<string, unknown>
}): Promise<BotBehaviorDryRunResult> {
  const started = Date.now()
  const baseDir = input.baseDir ?? (input.scope === 'behaviors' ? botBehaviorsDir(input.botHomePath) : botActionsDir(input.botHomePath))
  const rel = resolveTargetRel(input.scope, input.file)
  const absPath = resolveSafePath(baseDir, rel)
  const trace: BotBehaviorDryRunTraceEntry[] = []
  if (!absPath) {
    return {
      ok: false,
      scope: input.scope,
      file: rel,
      trace,
      durationMs: Date.now() - started,
      error: `Invalid path: ${input.scope}/${rel}`,
    }
  }
  if (!existsSync(absPath)) {
    return {
      ok: false,
      scope: input.scope,
      file: rel,
      trace,
      durationMs: Date.now() - started,
      error: `File not found: ${input.scope}/${rel}`,
    }
  }
  try {
    const event = input.event ?? (input.scope === 'behaviors' ? BOT_BEHAVIOR_EVENT_BY_TYPE.message_received.examplePayload : {})
    const checked = await checkBotScript(baseDir, absPath, {
      event, type: input.scope === 'behaviors' && isPlainRecord(event) ? String(event.type) : undefined,
      botInfo: input.botInfo, initialKv: input.initialKv, state: input.state,
    })
    trace.push(...checked.trace)
    const result = checked.result
    const decision = input.scope === 'behaviors' ? normalizeBehaviorDecision(result) : undefined
    const nextState = decision?.action === 'continue' && decision.state
      ? { ...(input.state ?? {}), ...decision.state }
      : undefined
    return {
      ok: true,
      scope: input.scope,
      file: rel,
      result,
      ...(decision ? { decision } : {}),
      ...(nextState ? { state: nextState } : {}),
      trace,
      durationMs: Date.now() - started,
    }
  } catch (err) {
    return {
      ok: false,
      scope: input.scope,
      file: rel,
      trace,
      durationMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export async function dryRunBehaviorPipeline(input: {
  botHomePath: string
  baseDir?: string
  validateAction?: ValidateAction
  eventType: BotPipelineEventType
  event?: unknown
  botInfo?: Record<string, unknown>
  initialKv?: Record<string, unknown>
  state?: Record<string, unknown>
}): Promise<BotBehaviorPipelineDryRunResult> {
  const started = Date.now()
  const behaviorsDir = input.baseDir ?? botBehaviorsDir(input.botHomePath)
  const manifestResult = readPipelineManifest(behaviorsDir)
  if (!manifestResult.ok) {
    return {
      ok: false,
      eventType: input.eventType,
      stopped: false,
      pipelineError: manifestResult.error,
      error: `${BOT_PIPELINE_FILE}: ${manifestResult.error}`,
      steps: [],
      finalKv: { ...(input.initialKv ?? {}) },
      durationMs: Date.now() - started,
    }
  }

  const kvStore = new Map<string, unknown>(Object.entries(input.initialKv ?? {}))
  const baseExample = BOT_BEHAVIOR_EVENT_BY_TYPE[input.eventType].examplePayload
  const eventPayload = isPlainRecord(input.event)
    ? { ...baseExample, ...input.event, type: input.eventType }
    : { ...baseExample }

  const runSequence = async (
    steps: BotPipelineStep[],
    inheritedState: Record<string, unknown>,
  ): Promise<{ steps: BotBehaviorPipelineDryRunStep[]; stopped: boolean; firstError?: string }> => {
    const out: BotBehaviorPipelineDryRunStep[] = []
    let currentState = inheritedState
    let firstError: string | undefined

    for (const step of steps) {
      if (isPipelineParallel(step)) {
        const settled = await Promise.all(step.parallel.map((branch) => runSequence(branch, currentState)))
        let stopped = false
        for (const branch of settled) {
          out.push(...branch.steps)
          if (branch.stopped) stopped = true
          if (!firstError && branch.firstError) firstError = branch.firstError
        }
        return { steps: out, stopped, ...(firstError ? { firstError } : {}) }
      }
      const node = normalizePipelineNode(step)
      const rel = behaviorEntryRelPath(node.id)
      if (node.enabled === false) {
        out.push({
          behaviorId: node.id,
          file: rel,
          enabled: false,
          status: 'skipped',
          trace: [],
          durationMs: 0,
        })
        continue
      }

      const nodeStarted = Date.now()
      const trace: BotBehaviorDryRunTraceEntry[] = []
      const absPath = resolveSafePath(behaviorsDir, rel)
      try {
        if (!absPath || !existsSync(absPath)) {
          throw new Error(`Behavior file not found: behaviors/${rel}`)
        }
        const { result: raw, trace: entries } = await checkBotScript(behaviorsDir, absPath, {
          event: eventPayload, type: input.eventType, botInfo: input.botInfo,
          initialKv: Object.fromEntries(kvStore), state: currentState, validateAction: input.validateAction,
        })
        trace.push(...entries)
        for (const entry of trace) {
          if (entry.kind === 'kv.set') kvStore.set(entry.target, entry.detail)
          if (entry.kind === 'kv.delete') kvStore.delete(entry.target)
        }
        const decision = normalizeBehaviorDecision(raw)
        const nextState = decision.action === 'continue' && decision.state
          ? { ...currentState, ...decision.state }
          : undefined
        out.push({
          behaviorId: node.id,
          file: rel,
          enabled: true,
          status: decision.action === 'stop' ? 'stopped' : 'completed',
          decision,
          ...(nextState ? { state: nextState } : {}),
          trace,
          durationMs: Date.now() - nodeStarted,
        })
        if (decision.action === 'stop') {
          return { steps: out, stopped: true, ...(firstError ? { firstError } : {}) }
        }
        if (nextState) currentState = nextState
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err)
        if (!firstError) firstError = `${rel}: ${error}`
        out.push({
          behaviorId: node.id,
          file: rel,
          enabled: true,
          status: 'failed',
          trace,
          durationMs: Date.now() - nodeStarted,
          error,
        })
      }
    }

    return { steps: out, stopped: false, ...(firstError ? { firstError } : {}) }
  }

  const res = await runSequence(manifestResult.value[input.eventType] ?? [], input.state ?? {})
  return {
    ok: !res.firstError,
    eventType: input.eventType,
    stopped: res.stopped,
    ...(res.firstError ? { error: res.firstError } : {}),
    steps: res.steps,
    finalKv: Object.fromEntries(kvStore.entries()),
    durationMs: Date.now() - started,
  }
}

export async function runBehaviorTestFiles(input: {
  botHomePath: string
  baseDir?: string
  validateAction?: ValidateAction
  scope: 'behaviors' | 'actions'
  file?: string
}): Promise<BotBehaviorTestResult> {
  const baseDir = input.baseDir ?? (input.scope === 'behaviors' ? botBehaviorsDir(input.botHomePath) : botActionsDir(input.botHomePath))
  const targets = input.file ? [input.file] : listTestFiles(baseDir, input.scope)
  const results: BotBehaviorTestFileResult[] = []

  for (const testFile of targets) {
    const absPath = resolveSafePath(baseDir, testFile)
    const started = Date.now()
    if (!absPath) {
      results.push({ file: testFile, ok: false, durationMs: 0, error: `Invalid test file path: ${input.scope}/${testFile}` })
      continue
    }
    if (!existsSync(absPath)) {
      results.push({ file: testFile, ok: false, durationMs: 0, error: `Test file not found: ${input.scope}/${testFile}` })
      continue
    }
    try {
      await checkBotScript(baseDir, absPath, { test: true, behaviorTest: input.scope === 'behaviors', validateAction: input.validateAction })
      results.push({ file: testFile, ok: true, durationMs: Date.now() - started })
    } catch (err) {
      results.push({
        file: testFile,
        ok: false,
        durationMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return {
    scope: input.scope,
    ok: (results.length > 0 || (input.scope === 'actions' && !listScriptEntries(baseDir).length)) && results.every((item) => item.ok),
    files: results,
  }
}
