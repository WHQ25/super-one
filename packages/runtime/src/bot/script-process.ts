import { spawn } from 'node:child_process'
import { readdirSync, readFileSync, lstatSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { BotBehaviorDryRunTraceEntry } from '@superone/shared/bot-program'
import { checkHarness } from './script-check-harness'

const timeout = 30_000

// Keep the worker inline so the same entrypoint works in the bundled Electron app.
const worker = String.raw`
const pending = new Map()
let nextId = 0
function handler(mod, type) {
  const entry = mod.handlers?.[type]
  const fn = typeof entry === 'function' ? entry : (entry?.run ?? entry?.default ?? mod.run ?? mod.default)
  if (typeof fn !== 'function') throw Error('No exported handler for ' + (type || 'run'))
  return { fn, meta: { ...mod.meta, ...entry?.meta } }
}

async function live({ file, event, type, methods, state }) {
  const { fn, meta } = handler(await import(require('node:url').pathToFileURL(file).href), type)
  process.send({ ready: true, timeoutMs: meta.timeoutMs, actionsRevision: meta.actionsRevision })
  const ctx = { state: Object.freeze(state || {}) }
  const handoffs = new Set()
  for (const method of methods) {
    const [group, key] = method.split('.')
    ctx[group] ??= {}
    ctx[group][key] = (...args) => {
      const call = new Promise((resolve, reject) => {
        const id = ++nextId
        pending.set(id, { resolve, reject })
        process.send({ id, method, args })
      })
      if (method === 'sessions.dispatch' || method === 'sessions.send' || method === 'sessions.spawn') {
        handoffs.add(call)
        call.then(
          () => handoffs.delete(call),
          () => handoffs.delete(call),
        )
      }
      return call
    }
  }
  try {
    const result = await fn(event, ctx)
    return { result }
  } finally {
    await Promise.all(handoffs)
  }
}

async function check({ files, file, harness, ...input }) {
  const vm = require('node:vm')
  const path = require('node:path').posix
  const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } })
  const modules = new Map()
  const link = (specifier, parent) => {
    if (!specifier.startsWith('./') && !specifier.startsWith('../'))
      throw Error('Only local relative imports are available during checks: ' + specifier)
    const id = path.join(path.dirname(parent.identifier), specifier)
    if (!Object.hasOwn(files, id)) throw Error('Unknown local module: ' + id)
    if (!modules.has(id)) {
      const source = /\.[cm]?ts$/.test(id) ? require('node:module').stripTypeScriptTypes(files[id]) : files[id]
      modules.set(id, new vm.SourceTextModule(source, { context, identifier: id }))
    }
    return modules.get(id)
  }
  // Only the trusted harness has a dynamic loader. Never inject Node globals,
  // host objects, callbacks or exceptions into the script realm.
  const main = new vm.SourceTextModule(harness, {
    context,
    identifier: path.join(path.dirname(file), '#harness'),
    importModuleDynamically: async (specifier, parent) => {
      try {
        const target = link(specifier, parent)
        if (target.status === 'unlinked') await target.link(link)
        await target.evaluate()
        return target
      } catch (e) {
        throw String(e)
      }
    },
  })
  await main.link(link)
  await main.evaluate()
  return JSON.parse(await main.namespace.run(JSON.stringify({ ...input, file: './' + path.basename(file) })))
}
process.on('message', (msg) => {
  if (msg.id) {
    const call = pending.get(msg.id)
    pending.delete(msg.id)
    if (msg.error) call?.reject(Error(msg.error))
    else call?.resolve(msg.value)
    return
  }
  Promise.resolve()
    .then(() => (msg.harness ? check(msg) : live(msg)))
    .then((value) => process.send({ done: true, value }))
    .catch((err) => process.send({ done: true, error: String(err?.message || err) }))
})
`

export type ValidateAction = (name: string, revision?: string) => void

interface WorkerResult {
  calls?: Array<{ name: string; revision?: string }>
  result?: unknown
  trace: BotBehaviorDryRunTraceEntry[]
  actionsRevision?: string
}

interface ExecutionOptions {
  signal?: AbortSignal
  context?: (actionsRevision: string | undefined, signal: AbortSignal) => Record<string, unknown>
  cwd?: string
}

function execute(input: Record<string, unknown>, options: ExecutionOptions = {}): Promise<WorkerResult> {
  const { context, cwd } = options
  const controller = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
  signal.throwIfAborted()
  const methods = new Map<string, (...args: unknown[]) => unknown>()
  const bind = (revision?: string) => {
    for (const [group, api] of Object.entries(context?.(revision, signal) ?? {})) {
      if (group === 'state' || !api || typeof api !== 'object') continue
      for (const [key, fn] of Object.entries(api)) {
        if (typeof fn === 'function') methods.set(group + '.' + key, fn)
      }
    }
  }
  bind()
  return new Promise((resolve, reject) => {
    const checking = Boolean(input.harness)
    const flags = checking ? ['--experimental-vm-modules', '--permission', '--max-old-space-size=128'] : []
    const child = spawn(process.execPath, [...flags, '-e', worker], {
      cwd,
      env: { ...(checking ? {} : process.env), ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    let finished = false
    let timer: ReturnType<typeof setTimeout>
    let remaining = checking ? 5000 : timeout
    let started = Date.now()
    let waiting = 0
    const abort = () => finish(new Error('Bot script cancelled'))
    function finish(error?: Error, value?: WorkerResult) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      controller.abort()
      child.kill('SIGKILL')
      if (error) reject(error)
      else resolve(value!)
    }
    function arm() {
      clearTimeout(timer)
      started = Date.now()
      timer = setTimeout(() => finish(new Error('Behavior timed out after ' + remaining + 'ms')), remaining)
    }
    arm()
    signal.addEventListener('abort', abort, { once: true })
    child.once('error', finish)
    child.once('exit', (code) => finish(new Error('Bot script exited unexpectedly (' + code + ')')))
    child.on(
      'message',
      async (msg: {
        id?: number
        ready?: boolean
        timeoutMs?: number
        actionsRevision?: string
        method?: string
        args?: unknown[]
        done?: boolean
        error?: string
        value?: WorkerResult
      }) => {
        if (finished) return
        if (!msg || typeof msg !== 'object') return finish(new Error('Invalid Bot script response'))
        if (msg.done) return finish(msg.error ? new Error(msg.error) : undefined, msg.value)
        if (msg.ready) {
          try {
            bind(msg.actionsRevision)
          } catch (error) {
            return finish(error instanceof Error ? error : new Error(String(error)))
          }
          remaining = typeof msg.timeoutMs === 'number' && msg.timeoutMs > 0 ? Math.floor(msg.timeoutMs) : timeout
          arm()
          return
        }
        const fn = methods.get(msg.method ?? '')
        if (!fn || !Array.isArray(msg.args)) return finish(new Error('Unknown Bot API method'))
        // Model turns have their own budget, cancellation and lifetime. Charge
        // only the script's elapsed time while these operations are outstanding.
        const handoff = msg.method === 'sessions.dispatch' || msg.method === 'sessions.send' || msg.method === 'sessions.spawn'
        if (handoff && waiting++ === 0) {
          clearTimeout(timer)
          remaining = Math.max(1, remaining - (Date.now() - started))
        }
        try {
          const value = await fn(...msg.args)
          if (!finished) child.send({ id: msg.id, value })
        } catch (error) {
          if (!finished) child.send({ id: msg.id, error: String(error) })
        } finally {
          if (!finished && handoff && --waiting === 0) arm()
        }
      },
    )
    try {
      child.send({ ...input, methods: [...methods.keys()] })
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

export async function executeBotScript(
  input: ExecutionOptions & {
    file: string
    event?: unknown
    type?: string
    state?: Record<string, unknown>
  },
): Promise<unknown> {
  const { file, event, type, state } = input
  return (await execute({ file, event, type, state }, input)).result
}

export async function checkBotScript(
  dir: string,
  file: string,
  input: {
    test?: boolean
    behaviorTest?: boolean
    validateAction?: ValidateAction
    event?: unknown
    type?: string
    initialKv?: Record<string, unknown>
    botInfo?: Record<string, unknown>
    state?: Record<string, unknown>
  },
): Promise<WorkerResult> {
  const files: Record<string, string> = Object.create(null)
  let size = 0
  function collect(path: string) {
    if (lstatSync(path).isSymbolicLink()) throw new Error('Symlinked program directories are unsupported')
    for (const item of readdirSync(path, { withFileTypes: true })) {
      if (item.name.startsWith('.') || item.name === 'node_modules') continue
      const abs = join(path, item.name)
      if (item.isDirectory()) collect(abs)
      if (!item.isFile() || !/\.[cm]?[jt]s$/i.test(item.name)) continue
      size += lstatSync(abs).size
      if (size > 8 * 1024 * 1024) throw new Error('Bot script check exceeds 8 MiB')
      files[relative(dir, abs).split(sep).join('/')] = readFileSync(abs, 'utf8')
    }
  }
  collect(dir)
  const { validateAction, ...data } = input
  const checked = await execute({
    ...data,
    file: relative(dir, file).split(sep).join('/'),
    files,
    harness: checkHarness,
  })
  if (validateAction) {
    for (const call of checked.calls ?? []) validateAction(call.name, call.revision)
  }
  return checked
}
