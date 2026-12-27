import { join } from 'node:path'

export const BOT_BEHAVIORS_DIR = 'behaviors'
export const BOT_ACTIONS_DIR = 'actions'

export function buildBotEvolutionGuide(options?: {
  botHomePath?: string
  workingCopyDir?: string
  userPath?: string
  machinePath?: string
  withdrawnRules?: string[]
}): string {
  const botHome = options?.botHomePath ?? '<BOT_HOME>'
  const behaviorsDir = options?.workingCopyDir ? join(options.workingCopyDir, BOT_BEHAVIORS_DIR) : join(botHome, BOT_BEHAVIORS_DIR)
  const actionsDir = options?.workingCopyDir ? join(options.workingCopyDir, BOT_ACTIONS_DIR) : join(botHome, BOT_ACTIONS_DIR)
  const userFile = options?.userPath ?? '<USER.md>'
  const machineFile = options?.machinePath ?? '<MACHINE.md>'
  return [
    '<superone-bot-evolution-guide>',
    'Review the context below and decide the most appropriate layer (if any) to capture durable improvements. Make no changes if nothing warrants persistence.',
    'Five-layer bot home structure:',
    `1. Behaviors (${behaviorsDir}) — event-driven folders behaviors/<id>/index.ts + index.test.ts, orchestrated by behaviors/pipeline.json.`,
    '   - pipeline.json maps each event ("message", "session_settled") to a serial array of steps: { "message": ["evolution", "topic", "send-to-home-session"], "session_settled": ["evolution"] }.',
    '   - Arrays run serially. Forking uses { "parallel": [branch1, branch2] }, where each branch is a serial array. To stay strictly tree-shaped (no fan-in), a parallel block must be the last item of its array.',
    '   - Example with bypass and parallel tail: { "message": ["auth", { "id": "rate-limit", "enabled": false }, { "parallel": [["topic", "send-to-home-session"], ["audit-log"]] }], "session_settled": ["evolution"] }.',
    '   - Validation rejects duplicate IDs and non-final parallel blocks. Disable a node via { "id": "<id>", "enabled": false }, which transparently bypasses only that node and forwards state downstream.',
    '   - Each behavior supports either a single index.ts exporting optional meta = { name, description, descriptions?: { message, session_settled }, actionsRevision?: string, timeoutMs?: number } and async function run(event, ctx), OR multiple per-event files (e.g., message.ts, session_settled.ts) each exporting meta and run(event, ctx), imported and registered in index.ts via export const handlers = { message, session_settled }. Default per-node timeout is 30000ms unless meta.timeoutMs specifies another positive duration.',
    '   - Available ctx: ctx.state (frozen), ctx.kv (get/set/delete/list), ctx.bot.info(), ctx.decisions (boolean/choose/models), ctx.actions (list/call), ctx.home (send/reply/read), ctx.sessions (read/spawn).',
    '   - Dispatching to the active home session is explicit via behaviors/send-to-home-session/index.ts calling ctx.home.send(...). Fast deterministic handlers (e.g., ping -> pong) call ctx.home.reply(...) and return { stop: true }.',
    `2. Actions (${actionsDir}) — reusable TypeScript scripts actions/<name>.ts + <name>.test.ts callable from behaviors via ctx.actions.call(...) or by agents via bot_action. Each action can export optional meta = { name, description } so users can see its purpose in the Actions panel. actions/ is its own plain git repository (commit and tag versions like v1 with normal git commands); unpinned calls run the snapshot published together with behaviors. Pin a tag/commit via export const meta = { actionsRevision: 'v1' } or ctx.actions.call(name, input, { revision: 'v1' }).`,
    `3. Agent skills (${join(botHome, '.agents', 'skills')}) — Markdown SKILL.md playbooks read by agents.`,
    `4. Memory notes (${join(botHome, 'memory')}, shared user file ${userFile}, machine file ${machineFile}) — durable facts, user preferences, corrections, and lessons learned.`,
    `5. Bot profile (${join(botHome, 'SOUL.md')}) — lasting persona or behavior principles only.`,
    'Diagnostics, versioning & checks:',
    '- First inspect behavior health using `bot_behavior({ action: "status" })` and `bot_behavior({ action: "logs", status: "failed" })` to check for runtime errors, timeouts, or broken pipelines. Diagnose and fix failing or timed-out behaviors (or adjust `meta.timeoutMs` when legitimately slow), and roll back if needed.',
    '- behaviors/ is a git repository with branches `main` (draft edits) and `deployed` (active runtime snapshot). Edits on disk stay in draft until deployed.',
    '- Use the `bot_behavior` tool to inspect status (`status`), inspect runtime errors/traces (`logs`), run paired tests (`test`), simulate single behaviors or the full draft pipeline (`dry_run`), commit draft revisions (`commit`), run the test gate and publish (`deploy`), or roll back (`rollback`).',
    '- Always verify changes with `bot_behavior({ action: "test" })` and `bot_behavior({ action: "dry_run" })` before calling `bot_behavior({ action: "deploy" })`. Never manually edit `.git` refs or `.behaviors-runtime/`.',
    '- Checks use mocked host APIs and only support local relative script imports. Live scripts execute in a separate Node process. Await host calls. Never place side effects at module scope.',
    '- Keep paired tests passing (`<event>.test.ts` for per-event handler files, `index.test.ts` for single-file behaviors, and `<name>.test.ts` for actions).',
    options?.withdrawnRules?.length ? `Respect withdrawn rules (never re-add): ${options.withdrawnRules.join('; ')}` : '',
    '</superone-bot-evolution-guide>',
  ].filter(Boolean).join('\n')
}

export const INITIAL_TOPIC_BEHAVIOR_SOURCE = `export const meta = {
  name: 'Topic check',
  description: 'Start a fresh session when the topic shifts',
}

export async function run(event, ctx) {
  if (event?.newContext) {
    return { state: { newSession: true } }
  }
  const currentTopic = await ctx.kv.get('currentTopic')
  if (typeof currentTopic !== 'string' || !currentTopic.trim() || typeof event?.text !== 'string' || !event.text.trim()) {
    return {}
  }
  const decision = await ctx.decisions.boolean({
    prompt: 'Is this incoming message starting an unrelated new task or topic that should open a fresh session? Reply false for follow-ups, confirmations, or related questions.',
    context: \`Current topic: \${currentTopic}\\nIncoming message: \${event.text.slice(0, 400)}\`,
  })
  if (!decision.unresolved && decision.answer === true) {
    return { state: { newSession: true } }
  }
  return {}
}
`

export const INITIAL_TOPIC_TEST_SOURCE = `export async function test(t) {
  const same = await t.runBehavior('./index.ts', { text: 'continue please' }, {
    kv: { currentTopic: 'Fix CI' },
    decisions: { boolean: async () => ({ answer: false, unresolved: false }) },
  })
  t.equal(same?.state?.newSession, undefined)

  const next = await t.runBehavior('./index.ts', { text: 'Book a flight to Tokyo' }, {
    kv: { currentTopic: 'Fix CI' },
    decisions: { boolean: async () => ({ answer: true, unresolved: false }) },
  })
  t.equal(next?.state?.newSession, true)
}
`

export const INITIAL_SEND_TO_HOME_SESSION_SOURCE = `export const meta = {
  name: 'Send to home session',
  description: 'Dispatch the message to the active home session using upstream branch state',
}

export async function run(event, ctx) {
  await ctx.home.send({
    event,
    ...(ctx.state?.newSession !== undefined ? { newSession: ctx.state.newSession } : {}),
    ...(ctx.state?.runtime !== undefined ? { runtime: ctx.state.runtime } : {}),
    ...(ctx.state?.taskId !== undefined ? { taskId: ctx.state.taskId } : {}),
    ...(ctx.state?.context !== undefined ? { context: ctx.state.context } : {}),
    ...(ctx.state?.contextIds !== undefined ? { contextIds: ctx.state.contextIds } : {}),
  })
  return {}
}
`

export const INITIAL_SEND_TO_HOME_SESSION_TEST_SOURCE = `export async function test(t) {
  const sent = []
  await t.runBehavior(
    './index.ts',
    { type: 'message', text: 'hello' },
    {
      state: { newSession: true, runtime: 'fast' },
      home: { send: async (payload) => { sent.push(payload); return { ok: true } } },
    },
  )
  t.equal(sent.length, 1)
  t.equal(sent[0]?.newSession, true)
  t.equal(sent[0]?.runtime, 'fast')
}
`

export const INITIAL_EVOLUTION_SHARED_SOURCE = `export const EVOLUTION_GUIDE = \`${buildBotEvolutionGuide().replace(/`/g, '\\`')}\`

export const IGNORED_KEY = 'evolution.ignoredSessions'

export function readStringList(value) {
  return Array.isArray(value) ? value.filter((id) => typeof id === 'string' && id.trim()) : []
}

export async function markIgnored(ctx, sessionId) {
  if (!sessionId) return
  const ignored = readStringList(await ctx.kv.get(IGNORED_KEY))
  if (!ignored.includes(sessionId)) ignored.push(sessionId)
  await ctx.kv.set(IGNORED_KEY, ignored.slice(-50))
}

export function formatMessages(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((m) => m && typeof m.text === 'string' && m.text.trim())
    .map((m) => '  - ' + (m.role || 'assistant') + ': ' + m.text.trim())
    .join('\\n')
}

export function formatReactions(reactions) {
  const lines = (Array.isArray(reactions) ? reactions : [])
    .filter((r) => r && typeof r.emoji === 'string' && r.emoji.trim())
    .map((r) => {
      const tag = typeof r.sentiment === 'string' && r.sentiment ? ' [' + r.sentiment + ']' : ''
      const excerpt = typeof r.messageExcerpt === 'string' && r.messageExcerpt.trim() ? ' on: "' + r.messageExcerpt.trim() + '"' : ''
      return '  - ' + r.emoji.trim() + tag + excerpt
    })
  if (lines.length === 0) return ''
  return '<user-reactions>\\nUser emoji feedback (positive: 👍 < ❤️ < 🎉; negative: 😕 < 👎 < ❌):\\n' + lines.join('\\n') + '\\n</user-reactions>'
}

export async function spawnEvolution(ctx, title, sections, sources, ack) {
  let guide = EVOLUTION_GUIDE
  try {
    const info = typeof ctx?.bot?.info === 'function' ? await ctx.bot.info() : null
    if (info && typeof info === 'object') {
      if (typeof info.homePath === 'string' && info.homePath) {
        guide = guide.replaceAll('<BOT_HOME>', info.homePath)
      }
      if (typeof info.userPath === 'string' && info.userPath) {
        guide = guide.replaceAll('<USER.md>', info.userPath)
      }
      if (typeof info.machinePath === 'string' && info.machinePath) {
        guide = guide.replaceAll('<MACHINE.md>', info.machinePath)
      }
    }
  } catch {}
  const prompt = [guide, ...sections].filter(Boolean).join('\\n\\n')
  const spawned = await ctx.sessions.spawn({ title, prompt, sources, ack })
  const spawnedId = spawned && typeof spawned.sessionId === 'string' ? spawned.sessionId : ''
  await markIgnored(ctx, spawnedId)
  if (!spawnedId) throw Error('Review was not accepted')
  return spawned
}
`

export const INITIAL_EVOLUTION_MESSAGE_SOURCE = `import { formatMessages, formatReactions, spawnEvolution } from './shared.ts'

export const meta = {
  description: 'Handle /learn commands and start a manual evolution review',
}

const LEARN_COMMAND_RE = /^\\/learn(?:\\s+([\\s\\S]*))?$/i

export async function run(event, ctx) {
  if (!event || event.type !== 'message' || typeof event.text !== 'string') return {}
  const match = LEARN_COMMAND_RE.exec(event.text.trim())
  if (!match) return {}
  const note = match[1]?.trim() || ''
  const homePage = await ctx.home.read({ limit: 12 })
  const recent = Array.isArray(homePage) ? homePage : (homePage?.entries || [])
  const reactions = Array.isArray(homePage?.reactions) ? homePage.reactions : []
  const review = await spawnEvolution(ctx, note ? 'Evolution: ' + note.slice(0, 60) : 'Evolution review (manual)', [
    'Trigger: manual',
    note ? 'User instruction: ' + note : '',
    recent.length ? 'Recent Home conversation:\\n' + formatMessages(recent) : '',
    formatReactions(reactions),
  ])
  await ctx.home.reply({
    text: review.summary || 'Evolution review completed.',
  })
  return { stop: true, reason: 'learn_command', sessionId: review.sessionId }
}
`

export const INITIAL_EVOLUTION_SESSION_SETTLED_SOURCE = `import { IGNORED_KEY, formatMessages, readStringList, spawnEvolution } from './shared.ts'

export const meta = {
  description: 'Queue settled sessions and trigger self-evolution every 5 sessions',
}

const PENDING_KEY = 'evolution.pendingSessions'
const SESSION_THRESHOLD = 5

export async function run(event, ctx) {
  if (!event || event.type !== 'session_settled') return {}
  if (event.role !== 'home' && event.role !== 'work') return {}
  const sessionId = typeof event.sessionId === 'string' ? event.sessionId.trim() : ''
  if (!sessionId) return {}

  const ignored = readStringList(await ctx.kv.get(IGNORED_KEY))
  if (ignored.includes(sessionId)) {
    await ctx.kv.set(IGNORED_KEY, ignored.filter((id) => id !== sessionId))
    return { ignored: true }
  }

  const stored = readStringList(await ctx.kv.get(PENDING_KEY))
  if (!stored.includes(sessionId)) stored.push(sessionId)
  await ctx.kv.set(PENDING_KEY, stored)
  if (stored.length < SESSION_THRESHOLD) return { queued: stored.length, threshold: SESSION_THRESHOLD }

  // The host serializes deliveries and retries failed events. Keep unreadable
  // samples for a later pass without starving newer sessions.
  const unread = []
  const batch = []
  const summaries = []
  let reviewed = 0
  let lastReview
  for (const id of stored) {
    const summary = await ctx.sessions.read(id, { limit: 16 })
    if (!summary?.messages?.length) {
      unread.push(id)
      continue
    }
    batch.push(id)
    summaries.push('Session ' + id + (summary.role ? ' (' + summary.role + ')' : '') + ':\\n' + formatMessages(summary.messages))
    if (batch.length < SESSION_THRESHOLD) continue
    const remaining = [...unread, ...stored.slice(stored.indexOf(id) + 1)]
    lastReview = await spawnEvolution(ctx, 'Evolution review (' + batch.length + ' sessions)', [
      'Trigger: sessions_settled',
      'Settled sessions to analyze:\\n' + summaries.join('\\n'),
    ], batch, { key: PENDING_KEY, value: remaining })
    reviewed += batch.length
    batch.length = 0
    summaries.length = 0
    await ctx.kv.set(PENDING_KEY, remaining)
  }
  if (unread.length && !reviewed) throw Error(unread.length === stored.length ? 'No readable samples' : 'Partially readable batch')
  return { reviewed, sessionId: lastReview?.sessionId }
}
`

export const INITIAL_EVOLUTION_BEHAVIOR_SOURCE = `import * as message from './message.ts'
import * as sessionSettled from './session_settled.ts'

export const meta = {
  name: 'Evolution',
  description: 'Handle /learn commands and trigger self-evolution every 5 settled sessions',
}

export const handlers = {
  message,
  session_settled: sessionSettled,
}
`

export const INITIAL_EVOLUTION_MESSAGE_TEST_SOURCE = `export async function test(t) {
  const spawned = []
  const replies = []
  const kv = {}
  const ctx = {
    kv: {
      get: async (k) => kv[k],
      set: async (k, v) => { kv[k] = v },
    },
    home: {
      read: async () => [{ role: 'user', text: 'remember to be concise' }],
      reply: async (payload) => { replies.push(payload); return { ok: true } },
    },
    sessions: {
      spawn: async (input) => {
        spawned.push(input)
        return { sessionId: 'evo-' + spawned.length }
      },
    },
  }

  const pass = await t.runBehavior('./message.ts', { type: 'message', text: 'hello' }, ctx)
  t.equal(pass?.stop, undefined)
  t.equal(spawned.length, 0)

  const learn = await t.runBehavior('./message.ts', { type: 'message', text: '/learn reply pong to ping' }, ctx)
  t.equal(learn?.stop, true)
  t.equal(spawned.length, 1)
  t.ok(spawned[0].prompt.includes('<superone-bot-evolution-guide>'))
  t.ok(spawned[0].prompt.includes('reply pong to ping'))
  t.deepEqual(kv['evolution.ignoredSessions'], ['evo-1'])
  t.equal(replies.length, 1)
}
`

export const INITIAL_EVOLUTION_SESSION_SETTLED_TEST_SOURCE = `export async function test(t) {
  const spawned = []
  const readIds = []
  const kv = { 'evolution.ignoredSessions': ['evo-1'] }
  const ctx = {
    kv: {
      get: async (k) => kv[k],
      set: async (k, v) => { kv[k] = v },
    },
    sessions: {
      read: async (id) => {
        readIds.push(id)
        return { sessionId: id, role: 'work', messages: [{ role: 'user', text: 'task ' + id }] }
      },
      spawn: async (input) => {
        spawned.push(input)
        return { sessionId: 'evo-2' }
      },
    },
  }

  const selfSettled = await t.runBehavior('./session_settled.ts', { type: 'session_settled', role: 'work', sessionId: 'evo-1' }, ctx)
  t.equal(selfSettled?.ignored, true)
  t.equal(spawned.length, 0)

  for (let i = 1; i <= 4; i += 1) {
    const res = await t.runBehavior('./session_settled.ts', { type: 'session_settled', role: 'work', sessionId: 's' + i }, ctx)
    t.equal(res?.queued, i)
    t.equal(spawned.length, 0)
  }
  const fifth = await t.runBehavior('./session_settled.ts', { type: 'session_settled', role: 'home', sessionId: 's5' }, ctx)
  t.equal(fifth?.reviewed, 5)
  t.equal(spawned.length, 1)
  t.deepEqual(readIds, ['s1', 's2', 's3', 's4', 's5'])
}
`

