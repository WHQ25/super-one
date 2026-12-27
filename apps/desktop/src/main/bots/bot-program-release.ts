import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { flattenPipelineNodes, type BotBehaviorTestFileResult } from '@superone/shared/bot-program'
import {
  BOT_PIPELINE_EVENTS,
  behaviorEntryPath,
  botActionsDir,
  botBehaviorsDir,
  checkBotScript,
  commitBehaviorRepo,
  dryRunBehaviorPipeline,
  listScriptEntries,
  isTestFileName,
  readPipelineManifest,
  resolveActionsRuntimeDir,
  resolveBehaviorEventView,
  resolveBehaviorRefDir,
  runBehaviorTestFiles,
} from '@superone/runtime/bot'

// Included in the behavior commit so a single ref update publishes (or
// restores) the entire program, even when an Action tag later moves.
const releaseDir = '.action-snapshots'

export function releasedActions(dir: string, revision?: string) {
  const key = revision ? createHash('sha256').update(revision).digest('hex') : 'default'
  const path = join(dir, releaseDir, key)
  if (revision && !existsSync(path)) throw new Error(`Action revision "${revision}" was not included in this release`)
  return path
}

export function resolveActionPath(actionsDir: string, name: string): { actionName: string; absPath: string } {
  const cleaned = name.trim().replace(/\\/g, '/')
  if (!cleaned || cleaned.includes('..') || cleaned.includes('/') || basename(cleaned) !== cleaned) {
    throw Object.assign(new Error(`Invalid action name: ${name}`), { code: 'invalid_argument' })
  }
  const file = /\.(ts|mts|cts|js|mjs|cjs)$/i.test(cleaned) ? cleaned : `${cleaned}.ts`
  const absPath = resolve(join(actionsDir, file))
  const root = resolve(actionsDir)
  if (!absPath.startsWith(`${root}${sep}`)) {
    throw Object.assign(new Error(`Action path escapes actions directory: ${name}`), { code: 'invalid_argument' })
  }
  if (isTestFileName(file) || !existsSync(absPath) || !lstatSync(absPath).isFile()) {
    throw Object.assign(new Error(`Action not found: actions/${file}`), { code: 'not_found' })
  }
  return { actionName: file.replace(/\.(ts|mts|cts|js|mjs|cjs)$/i, ''), absPath }
}

function scripts(dir: string, prefix = '', out = new Map<string, string>()) {
  if (!existsSync(dir)) return out
  if (lstatSync(dir).isSymbolicLink()) throw new Error('Unsupported program directory link')
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const path = join(dir, entry.name)
    const file = join(prefix, entry.name)
    if (entry.isSymbolicLink()) throw new Error(`Unsupported program link: ${file}`)
    if (entry.isDirectory()) scripts(path, file, out)
    if (entry.isFile() && /\.[cm]?[jt]s$/i.test(file)) out.set(file, readFileSync(path, 'utf8'))
  }
  return out
}

export function actionsChanged(home: string) {
  const draft = scripts(botActionsDir(home))
  const saved = scripts(releasedActions(botBehaviorsDir(home)))
  return saved.size !== draft.size || [...draft].some(([file, source]) => saved.get(file) !== source)
}

export async function commitPrograms(home: string, message?: string, verify?: (hash: string) => Promise<void>) {
  const dir = botBehaviorsDir(home)
  const manifest = readPipelineManifest(dir)
  if (!manifest.ok) throw new Error('pipeline.json: ' + manifest.error)
  const pins = new Set<string>()
  const versions = new Map<string, Map<string, string>>()
  const current = scripts(botActionsDir(home))
  versions.set('default', current)
  for (const type of BOT_PIPELINE_EVENTS) {
    for (const node of flattenPipelineNodes(manifest.value[type] ?? [])) {
      if (node.enabled === false) continue
      const view = resolveBehaviorEventView(dir, node.id, type)
      if (view.actionsRevision) pins.add(view.actionsRevision)
      for (const match of view.source?.matchAll(/\brevision\s*:\s*['"]([^'"]+)['"]/g) ?? []) pins.add(match[1]!)
    }
  }
  for (const pin of pins) {
    const key = createHash('sha256').update(pin).digest('hex')
    let source: string
    try {
      source = await resolveActionsRuntimeDir(home, pin)
    } catch (error) {
      // A portable import includes the pinned sources without the original .git.
      source = join(dir, releaseDir, key)
      if (!existsSync(source)) throw error
    }
    versions.set(key, scripts(source))
  }
  const root = join(dir, releaseDir)
  if (existsSync(root)) {
    if (lstatSync(root).isSymbolicLink()) throw new Error('Unsupported Action snapshot link')
    for (const file of readdirSync(root)) {
      if (!/^(default|[a-f0-9]{64})$/.test(file)) throw new Error('Unexpected Action snapshot entry: ' + file)
      rmSync(join(root, file), { recursive: true })
    }
  }
  for (const [key, files] of versions) {
    for (const [file, source] of files) {
      const target = join(root, key, file)
      mkdirSync(join(target, '..'), { recursive: true })
      writeFileSync(target, source)
    }
  }
  return commitBehaviorRepo(dir, message, verify)
}

export async function verifyRelease(
  home: string,
  hash: string,
  record: (scope: 'behaviors' | 'actions', file: BotBehaviorTestFileResult) => void,
) {
  const dir = await resolveBehaviorRefDir(home, { kind: 'revision', hash })
  const manifest = readPipelineManifest(dir)
  if (!manifest.ok) throw new Error('pipeline.json: ' + manifest.error)
  const validateCalls = (base?: string) => (name: string, revision?: string) => {
    resolveActionPath(revision ? releasedActions(dir, revision) : (base ?? releasedActions(dir)), name)
  }
  const validateTests = async (scope: 'behaviors' | 'actions', baseDir: string) => {
    const tests = await runBehaviorTestFiles({
      botHomePath: home,
      scope,
      baseDir,
      validateAction: validateCalls(scope === 'actions' ? baseDir : undefined),
    })
    for (const file of tests.files) record(scope, file)
    const failed = tests.files.find((file) => !file.ok)
    if (failed) throw new Error(`${scope}/${failed.file}: ${failed.error ?? 'test failed'}`)
    if (!tests.files.length) throw new Error(`No tests in ${scope}`)
  }
  const root = join(dir, releaseDir)
  for (const key of existsSync(root) ? readdirSync(root) : []) {
    const baseDir = join(root, key)
    for (const script of listScriptEntries(baseDir)) {
      if (!script.testFile) throw new Error(`Missing paired test: actions/${script.file}`)
      await checkBotScript(baseDir, join(baseDir, script.file), { event: {}, validateAction: validateCalls(baseDir) })
    }
    await validateTests('actions', baseDir)
  }
  await validateTests('behaviors', dir)
  for (const type of BOT_PIPELINE_EVENTS) {
    const nodes = flattenPipelineNodes(manifest.value[type] ?? []).filter((node) => node.enabled !== false)
    if (type === 'message' && !nodes.length) throw new Error('Missing message behavior')
    const dry = await dryRunBehaviorPipeline({
      botHomePath: home,
      baseDir: dir,
      eventType: type,
      validateAction: validateCalls(),
    })
    if (!dry.ok) throw new Error(dry.error)
    for (const node of nodes) {
      const view = resolveBehaviorEventView(dir, node.id, type)
      if (view.source === undefined) throw new Error('Missing behavior file: ' + view.handlerFile)
      if (!view.testFile) throw new Error(`Missing paired test: ${view.handlerFile}`)
      if (view.actionsRevision) releasedActions(dir, view.actionsRevision)
      // A stop in a previous step can hide an invalid handler from the dry run.
      if (!dry.steps.some((step) => step.behaviorId === node.id)) {
        const checked = await checkBotScript(dir, behaviorEntryPath(dir, node.id), {
          type,
          validateAction: validateCalls(),
          event:
            type === 'message'
              ? { type, text: 'ping' }
              : { type, role: 'work', sessionId: 'dry-run-session', status: 'completed' },
        })
        if (checked.actionsRevision) releasedActions(dir, checked.actionsRevision)
      }
    }
  }
}
