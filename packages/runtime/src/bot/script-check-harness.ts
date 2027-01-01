export const checkHarness = String.raw`
export function createMockBehaviorContext(options, calls = []) {
  const trace = []
  const store = new Map(Object.entries(options?.initialKv ?? {}))
  const ctx = {
    state: Object.freeze({ ...(options?.state ?? {}) }),
    bot: {
      info: async () => options?.botInfo ?? {},
    },
    kv: {
      get: async (key) => {
        const value = store.get(key)
        trace.push({ kind: 'kv.get', target: key, detail: value })
        return value
      },
      set: async (key, value) => {
        store.set(key, value)
        trace.push({ kind: 'kv.set', target: key, detail: value })
      },
      delete: async (key) => {
        store.delete(key)
        trace.push({ kind: 'kv.delete', target: key })
      },
      list: async (prefix) => {
        const out = {}
        for (const [k, v] of store.entries()) {
          if (!prefix || k.startsWith(prefix)) out[k] = v
        }
        return out
      },
    },
    decisions: {
      models: async () => options?.decisions?.models?.() ?? [],
      ...Object.fromEntries(['ask', 'chooseMany', 'box', 'score'].map(name => [name, async input => {
        const result = await options?.decisions?.[name]?.(input) ?? { unresolved: true, choices: [], reason: 'mocked' }
        trace.push({ kind: 'decision', target: name, detail: { input, result } })
        return result
      }])),
      boolean: async (input) => {
        const result = options?.decisions?.boolean
          ? await options.decisions.boolean(input)
          : { answer: false, unresolved: true }
        trace.push({ kind: 'decision', target: 'boolean', detail: { input, result } })
        return result
      },
      choose: async (input) => {
        const result = options?.decisions?.choose
          ? await options.decisions.choose(input)
          : { choice: null, unresolved: true }
        trace.push({ kind: 'decision', target: 'choose', detail: { input, result } })
        return result
      },
    },
    actions: {
      list: async () => Object.keys(options?.actions ?? {}),
      call: async (name, input, callOptions) => {
        calls.push({ name, revision: callOptions?.revision ?? options?.actionsRevision })
        trace.push({
          kind: 'action.call',
          target: callOptions?.revision ? name + '@' + callOptions.revision : name,
          detail: input,
        })
        const handler = options?.actions?.[name]
        return handler ? await handler(input) : { mocked: true }
      },
    },
    home: {
      read: async (input) => {
        trace.push({ kind: 'home.read', target: 'read', detail: input })
        return options?.homeRead ? await options.homeRead(input) : { entries: [] }
      },
      post: async (input) => {
        trace.push({ kind: 'home.post', target: 'post', detail: input })
        return options?.homePost ? await options.homePost(input) : { entryId: 'dry-run-post', deduplicated: false }
      },
    },
    tasks: {
      list: async input => {
        trace.push({ kind: 'tasks.list', target: 'list', detail: input })
        return []
      },
      inspect: async taskId => {
        trace.push({ kind: 'tasks.inspect', target: taskId })
        return null
      },
      cancel: async taskId => {
        trace.push({ kind: 'tasks.cancel', target: taskId })
        return { cancelledTaskIds: [], cancelledInvocationIds: [], cancelledInteractionIds: [] }
      },
    },
    sessions: {
      dispatch: async input => {
        trace.push({ kind: 'sessions.dispatch', target: String(input.tasks.length), detail: input })
        const tasks = input.tasks.map((task, index) => ({
          taskId: 'dry-run-task-' + index, requestId: 'dry-run-req-' + index, invocationId: 'dry-run-inv-' + index,
          tag: task.tag, sessionRef: { environmentId: 'local', sessionId: task.target?.sessionId || 'dry-run-session-' + index },
        }))
        return { batchId: 'dry-run-batch', tasks, deduplicated: false }
      },
      list: async (input) => {
        trace.push({ kind: 'sessions.list', target: input?.role || 'home', detail: input })
        return options?.sessionsList ? await options.sessionsList(input) : []
      },
      inspect: async (sessionId) => {
        trace.push({ kind: 'sessions.inspect', target: sessionId })
        return options?.sessionsInspect
          ? await options.sessionsInspect(sessionId)
          : {
              sessionRef: { environmentId: 'local', sessionId },
              busy: false,
              hasPendingInteractions: false,
              contextTokens: 0,
              contextWindow: null,
              contextRatio: null,
              cacheState: 'unknown',
              cacheExpiresAt: null,
              lastActivityAt: null,
            }
      },
      read: async (sessionId, input) => {
        trace.push({ kind: 'sessions.read', target: sessionId, detail: input })
        return options?.sessionsRead
          ? await options.sessionsRead(sessionId, input)
          : { sessionId, role: 'work', messages: [{ role: 'user', text: 'mocked message' }] }
      },
      send: async (input) => {
        trace.push({ kind: 'sessions.send', target: input?.target?.kind || 'new', detail: input })
        return options?.sessionsSend
          ? await options.sessionsSend(input)
          : {
              accepted: true,
              sessionRef: { environmentId: 'local', sessionId: input?.target?.sessionId || 'dry-run-session' },
              targetKind: input?.target?.kind || 'new',
              invocationId: 'dry-run-inv',
              requestId: 'dry-run-req',
            }
      },
      spawn: async (input) => {
        trace.push({ kind: 'sessions.spawn', target: 'spawn', detail: input })
        return { sessionId: 'dry-run-spawned' }
      },
      settle: async (sessionId, minIdleMs, readyToSettleAt) => {
        trace.push({ kind: 'sessions.settle', target: sessionId, detail: { minIdleMs, readyToSettleAt } })
        return true
      },
      notify: async (input) => {
        trace.push({ kind: 'sessions.notify', target: input?.sessionId || 'notify', detail: input })
        return { delivered: true, sessionId: input?.sessionId || 'dry-run-spawned' }
      },
    },
    tools: {
      list: async () => [],
      layout: async (request) => {
        trace.push({ kind: 'tools.call', target: 'layout', detail: request })
        return { mocked: true }
      },
      call: async (name, args) => {
        trace.push({ kind: 'tools.call', target: name, detail: args })
        return { mocked: true }
      },
    },
  }
  return { ctx, trace, store }
}

globalThis.setTimeout = (fn, _delay, ...args) => Promise.resolve().then(() => fn(...args))
globalThis.clearTimeout = () => {}

function resolveHandler(mod, type) {
  const entry = mod.handlers?.[type]
  const fn = typeof entry === 'function' ? entry : (entry?.run ?? entry?.default ?? mod.run ?? mod.default)
  if (typeof fn !== 'function') throw Error('No exported handler for ' + (type || 'run'))
  return { fn, actionsRevision: entry?.meta?.actionsRevision ?? mod.meta?.actionsRevision }
}

export async function run(data) {
  const input = JSON.parse(data)
  const mod = await import(input.file)
  const calls = []
  if (!input.test) {
    const { fn, actionsRevision } = resolveHandler(mod, input.type)
    const { ctx, trace } = createMockBehaviorContext({ ...input, actionsRevision: input.type ? actionsRevision : undefined }, calls)
    const result = await fn(input.event, ctx)
    return JSON.stringify({ result, trace, actionsRevision, calls })
  }
  const test = mod.test ?? mod.default
  if (typeof test !== 'function') throw Error('No exported test() function')
  const invoke = async (rel, payload, overrides = {}) => {
    const { fn, actionsRevision } = resolveHandler(await import(rel), payload?.type)
    const { state, kv, ...rest } = overrides
    const mock = createMockBehaviorContext({ initialKv: kv, state, actionsRevision: input.behaviorTest ? actionsRevision : undefined }, calls)
    if (typeof kv?.get === 'function') rest.kv = kv
    return fn(payload, { ...mock.ctx, ...rest })
  }
  function equal(actual, expected, message) {
    if (actual !== expected)
      throw Error(message || 'Expected ' + JSON.stringify(expected) + ', received ' + JSON.stringify(actual))
  }
  await test({
    equal,
    deepEqual: (a, b, message) => equal(JSON.stringify(a), JSON.stringify(b), message),
    ok: (value, message) => equal(Boolean(value), true, message),
    runBehavior: invoke,
    runAction: invoke,
  })
  return JSON.stringify({ calls })
}
`
