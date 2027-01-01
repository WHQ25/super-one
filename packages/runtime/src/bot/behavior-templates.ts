import { join } from 'node:path'
import { BOT_GENERAL_CONTEXT_LIMIT, BOT_GENERAL_SESSION_KEY, BOT_PIPELINE_EVENT_TYPES } from '@superone/shared/bot-program'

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
    `   - Supported events (${BOT_PIPELINE_EVENT_TYPES.length}): ${BOT_PIPELINE_EVENT_TYPES.join(', ')}. Omitted events or empty arrays run no code and incur no model call.`,
    '   - Default pipeline.json: { "message_received": ["evolution", "session-router", "dispatch"], "message_routed": [], "message_posted": [], "turn_finished": [], "session_created": ["session-router"], "session_settled": ["evolution"] }.',
    '   - Prefer schemaVersion 2 declarations ({ "schemaVersion": 2, "extends": { "id": "@superone/default", "version": "latest" }, "dependencies": { ... }, "events": { ... } }) so official built-ins and new inherited subscriptions stay up to date. Supported selectors: "latest" (including new majors), "^x.y.z" (caret), or "x.y.z" (exact).',
    '   - Prefer adding a small local extension behavior (behaviors/<id>/) with ordered event edits ({ "before": "<anchor>", "insert": "<id>" }, { "after": "<anchor>", "insert": "<id>" }, or { "setEnabled": "<id>", "enabled": false }) instead of forking built-ins. Only use bot_behavior({ action: "fork", target }) when modifying a built-in directly is necessary, and return via action="use_upstream" when custom code is no longer needed.',
    '   - Arrays run serially. Forking uses { "parallel": [branch1, branch2] }, where each branch is a serial array. To stay strictly tree-shaped (no fan-in), a parallel block must be the last item of its array.',
    '   - Validation rejects unknown or legacy event keys (including "message"), duplicate IDs, non-final parallel blocks, missing anchors, source collisions, and active user constraint conflicts. Disable a node via { "id": "<id>", "enabled": false } or scoped { "setEnabled": "<id>", "enabled": false }.',
    '   - Respect explicit user constraints reported by the host and bot_behavior({ action: "status" }). Never attempt to override or bypass a user constraint without a superseding user instruction.',
    '   - Each behavior supports either a single index.ts exporting optional meta = { name, description, descriptions?: Partial<Record<EventType, string>>, actionsRevision?: string, timeoutMs?: number } and async function run(event, ctx), OR multiple per-event files imported and registered in index.ts via export const handlers = { message_received, session_settled, ... }.',
    '   - Available ctx: ctx.state (frozen), ctx.kv (get/set/delete/list), ctx.bot.info(), ctx.decisions (models/ask/boolean/choose/chooseMany/score/box), ctx.actions (list/call), ctx.home (read/post), ctx.sessions (list/inspect/read/send/dispatch/spawn/notify/settle), ctx.tasks (list/inspect/cancel).',
    '   - Routing selects a target ({ kind: "existing", sessionId }, { kind: "new" }, or { kind: "fork", sourceSessionId }) and dispatches via ctx.sessions.send({ event, target, contextIds? }). Fast deterministic handlers publish explicitly via ctx.home.post({ text, widget?, artifacts?, replyTo? }) and return { stop: true }.',
    '   - ctx.sessions.dispatch({ event?, key?, mode?: "parallel" | "serial", tasks: [{ target, instruction?, contextIds?, runtime?, replyTo?: "home" | "behavior", tag? }] }) returns { batchId, tasks, deduplicated }. Supply the current message event to forward it, otherwise give each task an instruction. Use a stable key for retries. Return { stop: true } after handling a message.',
    '   - For internal work set replyTo: "behavior". On task_finished, filter by event.tag/status before dispatching follow-ups. Read (await ctx.tasks.inspect(event.taskId)).result?.text or ctx.tasks.list({ batchId: event.batchId }). Cancel via ctx.tasks.cancel(taskId).',
    '   - ctx.decisions.ask({ model?, state, questions: { id: { type, instructions, criteria? } } }) returns { answers, model, usage, latencyMs, unresolved }. Use boolean, choice (option map), score (ordered levels), or box (image localization). Check unresolved before acting. chooseMany({ prompt, choices, context?, threshold? }) uses independent probabilities.',
    `2. Actions (${actionsDir}) — reusable TypeScript scripts actions/<name>.ts + <name>.test.ts callable from behaviors via ctx.actions.call(...) or by agents via bot_action. actions/ is its own plain git repository; pin a tag/commit via export const meta = { actionsRevision: 'v1' } or ctx.actions.call(name, input, { revision: 'v1' }).`,
    `3. Agent skills (${join(botHome, '.agents', 'skills')}) — Markdown SKILL.md playbooks read by agents.`,
    `4. Memory notes (${join(botHome, 'memory')}, shared user file ${userFile}, machine file ${machineFile}) — durable facts, user preferences, corrections, and lessons learned.`,
    `5. Bot profile (${join(botHome, 'SOUL.md')}) — lasting persona or behavior principles only.`,
    'Diagnostics, versioning & checks:',
    '- First inspect behavior health using `bot_behavior({ action: "status" })` and `bot_behavior({ action: "logs", status: "failed" })` to check running lock versions, blocked upgrades, pending update diagnostics, constraints, runtime errors, timeouts, or broken pipelines.',
    '- behaviors/ is a git repository with branches `main` (draft edits) and `deployed` (verified immutable runtime snapshot). Edits on disk stay in draft until deployed.',
    '- Use `bot_behavior` to inspect status, configure dependencies/edits, fork or return to upstream, inspect logs, run paired tests, dry-run behaviors or pipelines, commit, deploy, or roll back. Always run `test` and `dry_run` before `deploy`.',
    '- Checks use mocked host APIs and only support local relative script imports. Live scripts execute in a separate Node process. Await host calls. Never place side effects at module scope.',
    options?.withdrawnRules?.length ? `Respect withdrawn rules (never re-add): ${options.withdrawnRules.join('; ')}` : '',
    '</superone-bot-evolution-guide>',
  ].filter(Boolean).join('\n')
}

export const INITIAL_SESSION_ROUTER_BEHAVIOR_SOURCE = `export const meta = {
  name: 'Session router',
  description: 'Route incoming requests and settle completed Home sessions when a new one starts',
  descriptions: {
    message_received: 'Select eligible Home sessions for incoming requests, or start a fresh session',
    session_created: 'Settle completed Home sessions after an hour of inactivity',
  },
}

const LAST_ACCEPTED_KEY = 'router.lastAcceptedSessionId'
const LAST_ACCEPTED_AT_KEY = 'router.lastAcceptedAt'
const LEGACY_LAST_ASSIGNMENT_KEY = 'router.lastUserSessionId'
const PRIMARY_TASK_KEY = 'router.primaryTaskSessionId'
const GENERAL_KEY = '${BOT_GENERAL_SESSION_KEY}'
const GENERAL_CONTEXT_LIMIT = ${BOT_GENERAL_CONTEXT_LIMIT}
const SETTLE_IDLE_MS = 60 * 60 * 1000
const MAX_CANDIDATE_SESSIONS = 20
const CONTEXT_CHAR_BUDGET = 14000
const ATTACHMENT_CONTINUITY_WINDOW_MS = 10 * 60 * 1000

function isForkRequest(text) {
  return /\\b(separate discussion|side discussion|while that runs|without interrupting|fork|branch off|in a separate thread)\\b/i.test(text || '')
}

function summarizeAttachments(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return ''
  const parts = attachments.slice(0, 8).map((a) => {
    const label = a?.name || a?.kind || a?.mimeType || 'attachment'
    const type = a?.mimeType || a?.kind || 'file'
    return String(label).slice(0, 80) + ' (' + String(type).slice(0, 60) + ')'
  })
  return '[Attachments x' + attachments.length + ': ' + parts.join(', ') + ']'
}

function summarizeEntry(entry) {
  const parts = []
  if (typeof entry?.text === 'string' && entry.text.trim()) {
    parts.push(entry.text.trim().slice(0, 320))
  }
  const att = summarizeAttachments(entry?.attachments)
  if (att) parts.push(att)
  if (Array.isArray(entry?.widgets)) {
    for (const w of entry.widgets) {
      parts.push('[Card: ' + (w?.title || w?.template || 'widget') + ']')
    }
  }
  if (Array.isArray(entry?.artifacts)) {
    for (const a of entry.artifacts) {
      parts.push('[Artifact: ' + (a?.label || a?.kind || 'file') + ']')
    }
  }
  return parts.join(' ').trim()
}

function buildDecisionContext(event, sessions, entries, recentGroup) {
  const lines = []
  let chars = 0
  const push = (line) => {
    if (!line) return false
    if (chars + line.length + 1 > CONTEXT_CHAR_BUDGET) return false
    lines.push(line)
    chars += line.length + 1
    return true
  }

  push('Incoming request:')
  const incomingBody = [
    typeof event?.text === 'string' ? event.text.trim().slice(0, 1200) : '',
    summarizeAttachments(event?.attachments),
  ].filter(Boolean).join(' ')
  push('  ' + (incomingBody || '(empty)'))
  if (event?.quote?.replyToEntryId) {
    push('  Reply target: ' + event.quote.replyToEntryId + ' (eligibility: ' + (event.quote.sessionEligibility || 'none') + ', session: ' + (event.quote.sessionId || 'none') + ')')
    if (event.quote.excerpt) push('  Quoted excerpt: "' + event.quote.excerpt.slice(0, 400) + '"')
  }

  push('')
  if (recentGroup.length) push('Previous group of recipients: ' + JSON.stringify(recentGroup))
  push('Candidate Home sessions:')
  const perSession = Math.floor((CONTEXT_CHAR_BUDGET - chars - 2400) / Math.max(1, sessions.length))
  for (const s of sessions) {
    const bits = [
      'id=' + s.sessionId,
      s.title ? 'title="' + s.title.slice(0, 80) + '"' : '',
      s.firstUserText ? 'first="' + s.firstUserText.slice(0, 140) + '"' : '',
      Array.isArray(s.recentUserTexts) && s.recentUserTexts.length
        ? 'recent=' + JSON.stringify(s.recentUserTexts.slice(-3)).slice(0, 760)
        : '',
      s.summary ? 'summary="' + s.summary.slice(0, 180) + '"' : '',
      s.busy ? 'busy=true' : 'busy=false',
      s.hasPendingInteractions ? 'pending_interaction=true' : '',
      Array.isArray(s.workerTitles) && s.workerTitles.length ? 'workers=' + JSON.stringify(s.workerTitles.slice(0, 3)).slice(0, 240) : '',
      s.supportsFork ? 'fork=yes' : 'fork=no',
      s.lastUserActivityAt ? 'lastUser=' + s.lastUserActivityAt : '',
    ].filter(Boolean)
    // Reserve space for the latest visible question or options.
    const line = ('  - ' + bits.join(' | ')).slice(0, perSession - 1)
    if (chars + line.length > CONTEXT_CHAR_BUDGET - 2400 || !push(line)) break
  }

  push('')
  push('Recent Home timeline:')
  const recent = Array.isArray(entries) ? entries.slice(-16) : []
  const visible = new Map()
  for (const entry of recent) {
    if (!entry?.entryId) continue
    const body = summarizeEntry(entry)
    if (!body) continue
    const sid = entry.sourceRef?.sessionId || entry.assignedSessionId || 'home'
    const reply = entry.replyToEntryId ? ' -> ' + entry.replyToEntryId : ''
    const line = '  [' + entry.entryId + '] (' + entry.authorKind + '@' + sid + reply + '): ' + body.slice(0, 640)
    // A duplicate may omit the card. Keep the richer public representation.
    if ((visible.get(entry.entryId)?.length ?? 0) < line.length) visible.set(entry.entryId, line)
  }
  const timeline = []
  for (const line of [...visible.values()].reverse()) {
    if (chars + line.length + 1 > CONTEXT_CHAR_BUDGET) break
    timeline.push(line)
    chars += line.length + 1
  }
  lines.push(...timeline.reverse())
  return lines.join('\\n')
}

async function settleCompletedSessions(event, ctx) {
  if (event.role !== 'home') return {}
  const cutoff = Date.parse(event.occurredAt) - SETTLE_IDLE_MS
  const generalId = await ctx.kv.get(GENERAL_KEY)
  const sessions = await ctx.sessions.list({ role: 'home', readyToSettle: true })
  for (const s of sessions) {
    if (s.sessionId === event.sessionId || s.sessionId === generalId || s.sessionId === event.forkSourceSessionId) continue
    if (Date.parse(s.readyToSettleAt) <= cutoff) {
      await ctx.sessions.settle(s.sessionId, SETTLE_IDLE_MS, s.readyToSettleAt)
    }
  }
  return {}
}

export async function run(event, ctx) {
  if (event?.type === 'session_created') return settleCompletedSessions(event, ctx)
  if (!event || event.type !== 'message_received') return {}
  const text = typeof event.text === 'string' ? event.text.trim() : ''
  const hasAttachments = Array.isArray(event.attachments) && event.attachments.length > 0
  const wantsFresh = event.newContext === true || text === '/new' || text.startsWith('/new ')
  const quoteEntryId = event.quote?.replyToEntryId || event.replyToEntryId || null
  const quoteContext = quoteEntryId ? { contextIds: [quoteEntryId] } : {}

  if (wantsFresh) {
    return {
      state: {
        target: { kind: 'new' },
        ...quoteContext,
      },
    }
  }

  const allSessions = (await ctx.sessions.list({ role: 'home', limit: 20 })) || []
  const eligible = allSessions.filter((s) => !s.settled)
  const eligibleById = new Map(eligible.map((s) => [s.sessionId, s]))

  const resolveAuthorizedHomeSession = async (sessionId) => {
    if (!sessionId || typeof sessionId !== 'string') return { status: 'unavailable' }
    const listed = eligibleById.get(sessionId)
    if (listed) return { status: 'eligible', session: listed }
    if (typeof ctx.sessions?.inspect === 'function') {
      const inspected = await ctx.sessions.inspect(sessionId)
      if (!inspected) return { status: 'unavailable' }
      if (inspected.settled) return { status: 'settled' }
      if ((inspected.role === undefined || inspected.role === 'home') && inspected.eligibleForDispatch !== false) {
        return {
          status: 'eligible',
          session: {
            sessionId: inspected.sessionRef?.sessionId || sessionId,
            title: null,
            busy: Boolean(inspected.busy),
            hasPendingInteractions: Boolean(inspected.hasPendingInteractions),
            supportsFork: Boolean(inspected.supportsFork),
            settled: false,
            lastUserActivityAt: inspected.lastUserActivityAt ?? null,
            lastBackgroundActivityAt: inspected.lastBackgroundActivityAt ?? null,
          },
        }
      }
    }
    return { status: 'unavailable' }
  }

  if (event.source === 'task_suggestion') {
    const sourceId = event.quote?.sessionId
    const originContext = event.originEntryId ? { contextIds: [event.originEntryId] } : quoteContext
    if (sourceId && isForkRequest(text)) {
      const resolved = await resolveAuthorizedHomeSession(sourceId)
      if (resolved.status === 'eligible' && resolved.session.supportsFork) {
        return {
          state: {
            target: { kind: 'fork', sourceSessionId: resolved.session.sessionId },
            ...originContext,
          },
        }
      }
    }
    return {
      state: {
        target: { kind: 'new' },
        ...originContext,
      },
    }
  }

  if (event.quote?.replyToEntryId) {
    const q = event.quote
    if (q.sessionEligibility === 'settled') {
      return {
        state: {
          target: { kind: 'new' },
          contextIds: [q.replyToEntryId],
        },
      }
    }
    if (q.sessionEligibility === 'eligible' && q.sessionId) {
      const resolved = await resolveAuthorizedHomeSession(q.sessionId)
      if (resolved.status === 'settled') {
        return {
          state: {
            target: { kind: 'new' },
            contextIds: [q.replyToEntryId],
          },
        }
      }
      if (resolved.status === 'eligible') {
        if (isForkRequest(text) && resolved.session.supportsFork) {
          return {
            state: {
              target: { kind: 'fork', sourceSessionId: resolved.session.sessionId },
              contextIds: [q.replyToEntryId],
            },
          }
        }
        return {
          state: {
            target: { kind: 'existing', sessionId: resolved.session.sessionId },
            contextIds: [q.replyToEntryId],
          },
        }
      }
    }
  }

  const lastAcceptedRaw = await ctx.kv.get(LAST_ACCEPTED_KEY)
  const lastLegacyRaw = lastAcceptedRaw ? null : await ctx.kv.get(LEGACY_LAST_ASSIGNMENT_KEY)
  const meta = await ctx.kv.get('router.lastAcceptedMeta')
  const recentGroup = Array.isArray(meta?.sessionIds) ? meta.sessionIds.filter(id => eligibleById.has(id)) : []
  const lastSessionId = recentGroup.length ? null : typeof lastAcceptedRaw === 'string'
    ? lastAcceptedRaw
    : (typeof lastLegacyRaw === 'string' ? lastLegacyRaw : null)
  const lastAcceptedAt = await ctx.kv.get(LAST_ACCEPTED_AT_KEY)
  const primaryTaskId = await ctx.kv.get(PRIMARY_TASK_KEY)
  const lastResolved = lastSessionId ? await resolveAuthorizedHomeSession(lastSessionId) : { status: 'unavailable' }
  const lastEligible = lastResolved.status === 'eligible' ? lastResolved.session : undefined
  const primaryResolved = typeof primaryTaskId === 'string'
    ? await resolveAuthorizedHomeSession(primaryTaskId)
    : { status: 'unavailable' }
  const primaryEligible = primaryResolved.status === 'eligible' ? primaryResolved.session : undefined

  const nowMs = Date.parse(event.occurredAt || event.receivedAt || '') || Date.now()
  let homeEntriesCache = null
  const loadHomeEntries = async (limit) => {
    if (homeEntriesCache && homeEntriesCache.limit >= limit) return homeEntriesCache.entries
    const page = await ctx.home.read({ limit })
    const entries = Array.isArray(page?.entries) ? page.entries : (Array.isArray(page) ? page : [])
    homeEntriesCache = { limit, entries }
    return entries
  }

  const isRecentTimestamp = (iso) => {
    if (typeof iso !== 'string' || !iso) return false
    const ts = Date.parse(iso)
    if (!Number.isFinite(ts)) return false
    const delta = nowMs - ts
    return delta >= -60000 && delta <= ATTACHMENT_CONTINUITY_WINDOW_MS
  }

  let recentAttachmentContinuity = false
  if (hasAttachments && !text && lastEligible) {
    if (
      lastEligible.busy
      || lastEligible.hasPendingInteractions
      || isRecentTimestamp(lastAcceptedAt)
      || isRecentTimestamp(lastEligible.lastUserActivityAt)
      || isRecentTimestamp(lastEligible.lastBackgroundActivityAt)
    ) {
      recentAttachmentContinuity = true
    } else {
      const recentEntries = await loadHomeEntries(8)
      for (let i = recentEntries.length - 1; i >= 0; i -= 1) {
        const entry = recentEntries[i]
        const sid = entry?.sourceRef?.sessionId || entry?.assignedSessionId
        if (sid === lastEligible.sessionId && isRecentTimestamp(entry?.createdAt)) {
          recentAttachmentContinuity = true
          break
        }
      }
    }
    if (recentAttachmentContinuity) {
      return { state: { target: { kind: 'existing', sessionId: lastEligible.sessionId }, ...quoteContext } }
    }
  }

  const generalId = await ctx.kv.get(GENERAL_KEY)
  const general = typeof generalId === 'string' ? await resolveAuthorizedHomeSession(generalId) : null
  const candidateMap = new Map()
  if (general?.status === 'eligible') candidateMap.set(generalId, general.session)
  for (const s of eligible) {
    if (candidateMap.size >= MAX_CANDIDATE_SESSIONS) break
    candidateMap.set(s.sessionId, s)
  }
  if (lastEligible) candidateMap.set(lastEligible.sessionId, lastEligible)
  if (primaryEligible) candidateMap.set(primaryEligible.sessionId, primaryEligible)
  for (const s of eligible) {
    if (s.busy || s.hasPendingInteractions || s.sessionId === lastSessionId || s.sessionId === primaryTaskId || s.sessionId === event.quote?.sessionId) {
      candidateMap.set(s.sessionId, s)
    }
  }
  const candidates = [...candidateMap.values()]
  const choices = []
  for (const s of candidates) {
    choices.push('use:' + s.sessionId)
    if (s.supportsFork) choices.push('fork:' + s.sessionId)
  }
  choices.push('general', 'new')

  const context = buildDecisionContext(event, candidates, await loadHomeEntries(candidates.length <= 1 ? 12 : 20), recentGroup)
  const prompt = 'Choose use:<id> for a related follow-up, confirmation or upload, or fork:<id> for a separate discussion needing parent context. Choose general for simple independent requests such as greetings, quick lookups, calculations or short translations, even when unrelated to previous topics. Choose new for substantial, ongoing or sensitive tasks needing their own context. A topic change alone does not require new.'
  let decision
  if (candidates.length > 1 && typeof ctx.decisions.ask === 'function') {
    const questions = {
      single: { type: 'choice', instructions: prompt, criteria: Object.fromEntries(choices.map(c => [c, ''])) },
      multiple: {
        type: 'boolean',
        instructions: 'Should multiple independent Home sessions each execute this request? Include a shared follow-up to several recent tasks. Similar topics alone do not imply multiple recipients. A request for one comparison or summary needs a single coordinator.',
      },
      serial: {
        type: 'boolean',
        instructions: 'Could the tasks modify shared resources, commit code, deploy, or otherwise require sequential execution?',
      },
    }
    for (const [index, s] of candidates.entries()) {
      questions['candidate' + index] = {
        type: 'choice',
        instructions: 'If this request is for multiple sessions, should session ' + s.sessionId + ' handle part of it? Respect explicit exclusions.',
        criteria: {
          ignore: 'Not a recipient or insufficient evidence.',
          use: 'Continue the relevant task in this session.',
          ...(s.supportsFork ? { fork: 'Create a separate discussion using this session as context.' } : {}),
        },
      }
    }
    const result = await ctx.decisions.ask({ state: context, questions })
    const answers = result.unresolved ? null : result.answers
    if (answers?.multiple?.probability >= 0.7) {
      const targets = []
      for (const [index, s] of candidates.entries()) {
        const answer = answers['candidate' + index]
        if (!(answer?.probabilities?.[answer.choice] >= 0.6)) continue
        if (answer.choice === 'use') targets.push({ kind: 'existing', sessionId: s.sessionId })
        if (answer.choice === 'fork' && s.supportsFork) targets.push({ kind: 'fork', sourceSessionId: s.sessionId })
      }
      if (targets.length > 1) {
        const serial = /\\b(commit|push|merge|rebase|deploy)\\b|提交|推送|合并|部署/i.test(text) || !(answers.serial?.probability < 0.5)
        return { state: { targets, mode: serial ? 'serial' : 'parallel', ...quoteContext } }
      }
      if (targets.length === 1) return { state: { target: targets[0], ...quoteContext } }
    }
    if (result.reason !== 'unavailable') decision = { choice: answers?.single?.choice, unresolved: !answers }
  }
  decision ??= await ctx.decisions.choose({ prompt, choices, context })

  if (!decision.unresolved && typeof decision.choice === 'string') {
    if (decision.choice === 'general') {
      const current = general?.status === 'eligible' && typeof ctx.sessions?.inspect === 'function'
        ? await ctx.sessions.inspect(generalId)
        : null
      if (current?.eligibleForDispatch && !current.settled) {
        if (current.busy || current.hasPendingInteractions || current.workerSessionIds?.length) {
          return { state: { target: { kind: 'new' }, ...quoteContext } }
        }
        if (current.contextTokens < GENERAL_CONTEXT_LIMIT) {
          return { state: { target: { kind: 'existing', sessionId: generalId }, ...quoteContext } }
        }
      }
      return { state: { target: { kind: 'new', general: true }, ...quoteContext } }
    }
    if (decision.choice === 'new') {
      return {
        state: {
          target: { kind: 'new' },
          ...quoteContext,
        },
      }
    }
    if (decision.choice.startsWith('fork:')) {
      const sid = decision.choice.slice(5)
      if (candidateMap.has(sid)) {
        return {
          state: {
            target: { kind: 'fork', sourceSessionId: sid },
            ...quoteContext,
          },
        }
      }
    }
    if (decision.choice.startsWith('use:')) {
      const sid = decision.choice.slice(4)
      if (candidateMap.has(sid)) {
        return {
          state: {
            target: { kind: 'existing', sessionId: sid },
            ...quoteContext,
          },
        }
      }
    }
  }

  if (hasAttachments && !text && !recentAttachmentContinuity) {
    return {
      state: {
        target: { kind: 'new' },
        ...quoteContext,
      },
    }
  }
  const fallback = lastEligible || (eligible.length === 1 ? eligible[0] : null)
  if (fallback) {
    return { state: { target: { kind: 'existing', sessionId: fallback.sessionId }, ...quoteContext } }
  }
  return {
    state: {
      target: { kind: 'new' },
      ...quoteContext,
    },
  }
}
`

export const INITIAL_SESSION_ROUTER_TEST_SOURCE = `export async function test(t) {
  const fresh = await t.runBehavior(
    './index.ts',
    { type: 'message_received', text: 'start fresh', newContext: true, replyToEntryId: 'e1' },
    { sessions: { list: async () => [{ sessionId: 'sess-a', settled: false, supportsFork: true }] } },
  )
  t.equal(fresh?.state?.target?.kind, 'new')
  t.deepEqual(fresh?.state?.contextIds, ['e1'])

  const quotedEligible = await t.runBehavior(
    './index.ts',
    {
      type: 'message_received',
      text: 'Use option 2',
      replyToEntryId: 'e2',
      quote: { replyToEntryId: 'e2', sessionId: 'sess-a', sessionEligibility: 'eligible', excerpt: 'Option 1 or 2' },
    },
    {
      sessions: { list: async () => [{ sessionId: 'sess-a', settled: false, supportsFork: true }] },
    },
  )
  t.deepEqual(quotedEligible?.state?.target, { kind: 'existing', sessionId: 'sess-a' })

  const quotedSettled = await t.runBehavior(
    './index.ts',
    {
      type: 'message_received',
      text: 'Use option 2',
      replyToEntryId: 'e2',
      quote: { replyToEntryId: 'e2', sessionId: 'sess-old', sessionEligibility: 'settled', excerpt: 'Option 1 or 2' },
    },
    {
      sessions: { list: async () => [{ sessionId: 'sess-old', settled: true, supportsFork: true }] },
    },
  )
  t.equal(quotedSettled?.state?.target?.kind, 'new')

  const generalReuse = await t.runBehavior(
    './index.ts',
    { type: 'message_received', text: 'Translate hello' },
    {
      kv: { '${BOT_GENERAL_SESSION_KEY}': 'sess-gen' },
      decisions: { choose: async () => ({ choice: 'general', unresolved: false }) },
      sessions: {
        list: async () => [{ sessionId: 'sess-gen', settled: false, supportsFork: true }],
        inspect: async () => ({ eligibleForDispatch: true, settled: false, busy: false, hasPendingInteractions: false, workerSessionIds: [], contextTokens: ${BOT_GENERAL_CONTEXT_LIMIT} - 1 }),
      },
    },
  )
  t.deepEqual(generalReuse?.state?.target, { kind: 'existing', sessionId: 'sess-gen' })

  const generalRotate = await t.runBehavior(
    './index.ts',
    { type: 'message_received', text: 'Local time in Tokyo' },
    {
      kv: { '${BOT_GENERAL_SESSION_KEY}': 'sess-gen' },
      decisions: { choose: async () => ({ choice: 'general', unresolved: false }) },
      sessions: {
        list: async () => [{ sessionId: 'sess-gen', settled: false, supportsFork: true }],
        inspect: async () => ({ eligibleForDispatch: true, settled: false, busy: false, hasPendingInteractions: false, workerSessionIds: [], contextTokens: ${BOT_GENERAL_CONTEXT_LIMIT} }),
      },
    },
  )
  t.deepEqual(generalRotate?.state?.target, { kind: 'new', general: true })

  const generalBusy = await t.runBehavior(
    './index.ts',
    { type: 'message_received', text: 'Quick math' },
    {
      kv: { '${BOT_GENERAL_SESSION_KEY}': 'sess-gen' },
      decisions: { choose: async () => ({ choice: 'general', unresolved: false }) },
      sessions: {
        list: async () => [{ sessionId: 'sess-gen', settled: false, supportsFork: true }],
        inspect: async () => ({ eligibleForDispatch: true, settled: false, busy: true, hasPendingInteractions: false, workerSessionIds: [], contextTokens: ${BOT_GENERAL_CONTEXT_LIMIT} }),
      },
    },
  )
  t.deepEqual(generalBusy?.state?.target, { kind: 'new' })

  const settled = []
  const readyToSettleAt = '2026-01-01T00:00:00.000Z'
  const created = { type: 'session_created', sessionId: 'new', role: 'home', occurredAt: '2026-01-01T01:00:00.000Z', forkSourceSessionId: 'parent' }
  const lifecycle = {
    kv: { get: async () => 'general' },
    sessions: {
      list: async input => {
        t.equal(input.readyToSettle, true)
        return [
          ...['old', 'new', 'general', 'parent'].map(sessionId => ({ sessionId, readyToSettleAt })),
          { sessionId: 'recent', readyToSettleAt: '2026-01-01T00:00:00.001Z' },
          { sessionId: 'unfinished' },
        ]
      },
      settle: async (...args) => settled.push(args),
    },
  }
  await t.runBehavior('./index.ts', { ...created, role: 'work' }, lifecycle)
  t.equal(settled.length, 0)
  await t.runBehavior('./index.ts', created, lifecycle)
  t.deepEqual(settled, [['old', 3600000, readyToSettleAt]])
}
`

export const INITIAL_DISPATCH_BEHAVIOR_SOURCE = `export const meta = {
  name: 'Dispatch',
  description: 'Dispatch the incoming request to the selected Home sessions',
}

export async function run(event, ctx) {
  if (!event || event.type !== 'message_received') return {}
  if (Array.isArray(ctx.state?.targets) && ctx.state.targets.length) {
    await ctx.sessions.dispatch({
      event,
      mode: ctx.state.mode,
      tasks: ctx.state.targets.map(target => ({
        target,
        runtime: ctx.state.runtime,
        contextIds: ctx.state.contextIds,
        instruction: 'Handle only the part belonging to this session. Other sessions received the same request. Verify ownership of changes before committing and leave unrelated changes untouched.',
      })),
    })
    return {}
  }
  const target = ctx.state?.target ?? { kind: 'new' }
  await ctx.sessions.send({
    event,
    target,
    ...(Array.isArray(ctx.state?.contextIds) ? { contextIds: ctx.state.contextIds } : {}),
    ...(typeof ctx.state?.runtime === 'string' ? { runtime: ctx.state.runtime } : {}),
  })
  return {}
}
`

export const INITIAL_DISPATCH_TEST_SOURCE = `export async function test(t) {
  const sent = []
  await t.runBehavior(
    './index.ts',
    { type: 'message_received', text: 'hello' },
    {
      state: { target: { kind: 'existing', sessionId: 'sess-1' }, contextIds: ['e1'] },
      sessions: {
        send: async (payload) => {
          sent.push(payload)
          return { accepted: true, sessionRef: { environmentId: 'local', sessionId: 'sess-1' } }
        },
      },
    },
  )
  t.equal(sent.length, 1)
  t.deepEqual(sent[0]?.target, { kind: 'existing', sessionId: 'sess-1' })
  t.deepEqual(sent[0]?.contextIds, ['e1'])

  await t.runBehavior(
    './index.ts',
    { type: 'message_received', text: 'side question' },
    {
      state: { target: { kind: 'fork', sourceSessionId: 'sess-1' } },
      sessions: {
        send: async (payload) => {
          sent.push(payload)
          return { accepted: true, sessionRef: { environmentId: 'local', sessionId: 'sess-fork' } }
        },
      },
    },
  )
  t.equal(sent.length, 2)
  t.deepEqual(sent[1]?.target, { kind: 'fork', sourceSessionId: 'sess-1' })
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
    .map((m) => '  - ' + (m.role || m.authorKind || 'assistant') + ': ' + m.text.trim())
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
  if (!event || event.type !== 'message_received' || typeof event.text !== 'string') return {}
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
  await ctx.home.post({
    text: review.summary || 'Evolution review completed.',
    ...(event.entryId ? { replyTo: event.entryId } : {}),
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

  const rawIncoming = Array.isArray(event.batchedSessionIds) && event.batchedSessionIds.length
    ? event.batchedSessionIds
    : [event.sessionId]
  const incoming = []
  for (const raw of rawIncoming) {
    const id = typeof raw === 'string' ? raw.trim() : ''
    if (id && !incoming.includes(id)) incoming.push(id)
  }
  if (!incoming.length) return {}

  const ignored = readStringList(await ctx.kv.get(IGNORED_KEY))
  const remainingIgnored = new Set(ignored)
  const kept = []
  for (const id of incoming) {
    if (remainingIgnored.has(id)) {
      remainingIgnored.delete(id)
    } else {
      kept.push(id)
    }
  }
  if (remainingIgnored.size !== ignored.length) {
    await ctx.kv.set(IGNORED_KEY, [...remainingIgnored])
  }
  if (!kept.length) return { ignored: true }

  const reviews = typeof ctx?.sessions?.list === 'function'
    ? await ctx.sessions.list({ role: 'review' })
    : []
  const activeReview = Array.isArray(reviews)
    ? reviews.find((s) => s && s.busy && s.automatic !== false && typeof s.sessionId === 'string')
    : null
  if (activeReview && typeof ctx?.sessions?.notify === 'function') {
    const covered = new Set(readStringList(activeReview.sources))
    const fresh = kept.filter((id) => !covered.has(id))
    const readable = []
    const summaries = []
    for (const id of fresh) {
      const summary = await ctx.sessions.read(id, { limit: 16 })
      const body = summary?.messages?.length ? formatMessages(summary.messages) : ''
      if (!body) continue
      readable.push(id)
      summaries.push('Session ' + id + (summary.role ? ' (' + summary.role + ')' : '') + ':\\n' + body)
    }
    if (!readable.length) return { forwarded: 0, sessionId: activeReview.sessionId }
    await ctx.sessions.notify({
      sessionId: activeReview.sessionId,
      message: [
        'Additional sessions were settled while this evolution review is running. Include them in this same review (no separate evolution session will be started for them):',
        summaries.join('\\n'),
      ].join('\\n\\n'),
      sources: readable,
    })
    return { forwarded: readable.length, sessionId: activeReview.sessionId }
  }

  const stored = readStringList(await ctx.kv.get(PENDING_KEY))
  for (const id of kept) {
    if (!stored.includes(id)) stored.push(id)
  }
  await ctx.kv.set(PENDING_KEY, stored)
  if (stored.length < SESSION_THRESHOLD) return { queued: stored.length, threshold: SESSION_THRESHOLD }

  const unread = []
  const batch = []
  const summaries = []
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
    const review = await spawnEvolution(ctx, 'Evolution review (' + batch.length + ' sessions)', [
      'Trigger: sessions_settled',
      'Settled sessions to analyze:\\n' + summaries.join('\\n'),
    ], batch, { key: PENDING_KEY, value: remaining })
    await ctx.kv.set(PENDING_KEY, remaining)
    return { reviewed: batch.length, sessionId: review?.sessionId }
  }
  if (unread.length) throw Error(unread.length === stored.length ? 'No readable samples' : 'Partially readable batch')
  return { reviewed: 0 }
}
`

export const INITIAL_EVOLUTION_BEHAVIOR_SOURCE = `import * as messageReceived from './message_received.ts'
import * as sessionSettled from './session_settled.ts'

export const meta = {
  name: 'Evolution',
  description: 'Handle /learn commands and trigger self-evolution every 5 settled sessions',
}

export const handlers = {
  message_received: messageReceived,
  session_settled: sessionSettled,
}
`

export const INITIAL_EVOLUTION_MESSAGE_TEST_SOURCE = `export async function test(t) {
  const spawned = []
  const posts = []
  const kv = {}
  const ctx = {
    kv: {
      get: async (k) => kv[k],
      set: async (k, v) => { kv[k] = v },
    },
    home: {
      read: async () => ({ entries: [{ authorKind: 'user', text: 'remember to be concise' }] }),
      post: async (payload) => { posts.push(payload); return { entryId: 'post-' + posts.length } },
    },
    sessions: {
      spawn: async (input) => {
        spawned.push(input)
        return { sessionId: 'evo-' + spawned.length }
      },
    },
  }

  const pass = await t.runBehavior('./message_received.ts', { type: 'message_received', text: 'hello' }, ctx)
  t.equal(pass?.stop, undefined)
  t.equal(spawned.length, 0)

  const learn = await t.runBehavior('./message_received.ts', { type: 'message_received', text: '/learn reply pong to ping' }, ctx)
  t.equal(learn?.stop, true)
  t.equal(spawned.length, 1)
  t.ok(spawned[0].prompt.includes('<superone-bot-evolution-guide>'))
  t.ok(spawned[0].prompt.includes('reply pong to ping'))
  t.deepEqual(kv['evolution.ignoredSessions'], ['evo-1'])
  t.equal(posts.length, 1)
}
`

export const INITIAL_EVOLUTION_SESSION_SETTLED_TEST_SOURCE = `export async function test(t) {
  const spawned = []
  const notified = []
  const readIds = []
  let activeReviews = []
  const kv = { 'evolution.ignoredSessions': ['evo-1'] }
  const ctx = {
    kv: {
      get: async (k) => kv[k],
      set: async (k, v) => { kv[k] = v },
    },
    sessions: {
      list: async (q) => (q?.role === 'review' ? activeReviews : []),
      read: async (id) => {
        readIds.push(id)
        return { sessionId: id, role: 'work', messages: [{ role: 'user', text: 'task ' + id }] }
      },
      spawn: async (input) => {
        spawned.push(input)
        return { sessionId: 'evo-2' }
      },
      notify: async (input) => {
        notified.push(input)
        return { delivered: true, sessionId: input.sessionId }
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

  activeReviews = [{ sessionId: 'evo-2', role: 'review', busy: true, automatic: true, sources: ['s1', 's2', 's3', 's4', 's5'] }]
  const forwarded = await t.runBehavior('./session_settled.ts', {
    type: 'session_settled',
    role: 'home',
    sessionId: 's6',
    batchedSessionIds: ['s6', 's7'],
  }, ctx)
  t.equal(forwarded?.forwarded, 2)
  t.equal(forwarded?.sessionId, 'evo-2')
  t.equal(spawned.length, 1)
  t.equal(notified.length, 1)
  t.deepEqual(notified[0]?.sources, ['s6', 's7'])
  t.ok(notified[0]?.message.includes('task s6'))
  t.ok(notified[0]?.message.includes('task s7'))
}
`
