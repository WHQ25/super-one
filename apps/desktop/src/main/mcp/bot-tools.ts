/**
 * SuperOne MCP bot tools: bot_list / bot_apply / bot_delete. The main bot's
 * Home Thread only (docs/features/bots.md §Agent tools). Every write is
 * approved by the user through a confirm card with no deadline.
 */

import { randomUUID } from 'node:crypto'
import { encode as toonEncode } from '@toon-format/toon'
import { newSandboxName } from '@superone/shared/bot-sandbox'
import { roomsEndedWithout } from '@superone/shared/bot-rooms'
import type { AgentProfileDraft, HarnessId, PermissionMode, SandboxMode } from '@superone/shared/agent-types'
import {
  BOT_HARNESS_IDS,
  BOT_SPEC_VERSION,
  botPermissionMode,
  botSpecWidenings,
  diffBotSpecs,
  parseBotSpec,
  type BotConfirmDraft,
  type BotConfirmEnvironmentOption,
  type BotConfirmPayload,
  type BotDeleteDraft,
  type BotProject,
  type BotRuntime,
  type BotSpec,
  type BotSummary,
} from '@superone/shared/bot'
import { validateAgentProfileRuntime, type AgentProfileCatalog } from '@superone/shared/agent-launch-defaults'
import { HARNESS_LAUNCH_OPTIONS } from '@superone/shared/launch-options'
import type { AgentProfileOptions } from '@superone/shared/agent-launch-options'
import { BOTS_DISABLED_MESSAGE, getBotService, type BotLeftComputer, type BotService } from '../bots/bot-service'
import { harnessDisplayName } from '../session/launch-catalog'
import { listKnownEnvironments, resolveCatalogAndEditor } from './bot-tools-catalog'
import { botConfirms, type BotConfirmOutcome } from './bot-confirm'
import type { BuiltInSuperoneToolDeps, SessionTitleSetter } from './superone-mcp-builtins'
import log from '../logger'
import { listRoomRows } from '../db/db-bot-rooms'

function toolResult(value: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }],
    ...(isError ? { isError: true as const } : {}),
  }
}

function errorResult(message: string) {
  return toolResult({ status: 'error', message }, true)
}

type ToolResult = ReturnType<typeof toolResult>

/** The main bot's Home Thread, or why this session may not manage bots. */
export function mainBotCaller(sessionId: string, service: BotService | null = getBotService()): { service: BotService } | { error: string } {
  if (!service?.isEnabled()) return { error: BOTS_DISABLED_MESSAGE }
  const owner = service.sessionBot(sessionId)
  if (!owner?.bot.isMain || owner.role !== 'home' || owner.review) return { error: 'Only the main bot\'s Home Thread can manage bots.' }
  return { service }
}

/** Shown in the bot tools' result and by the chat ToolBlock. */
function botRow(bot: BotSummary) {
  return {
    id: bot.id,
    name: bot.name,
    description: bot.description,
    harnessId: bot.harnessId,
    ...(bot.isMain ? { isMain: true } : {}),
    state: bot.state,
    unread: bot.unread,
    ...(bot.avatar ? { avatar: bot.avatar } : {}),
  }
}

function availableView(harnessId: HarnessId, catalog: AgentProfileCatalog) {
  return {
    permissionModes: HARNESS_LAUNCH_OPTIONS[harnessId].permissionModes,
    sandboxModes: HARNESS_LAUNCH_OPTIONS[harnessId].sandboxModes,
    models: catalog.models.slice(0, 40).map((model) => ({
      id: model.id,
      efforts: model.supportedEffortLevels ?? model.supportedReasoningEfforts?.map((effort) => effort.value) ?? catalog.efforts ?? [],
    })),
  }
}

// ─── List ───

export async function botListHandler(args: { id?: string }, deps: Pick<BuiltInSuperoneToolDeps, 'sessionId'>) {
  const caller = mainBotCaller(deps.sessionId)
  if ('error' in caller) return errorResult(caller.error)
  const id = args.id?.trim()
  if (!id) {
    const bots = caller.service.list().map(botRow)
    return toolResult(toonEncode({ status: 'ok', count: bots.length, bots }))
  }
  const bot = caller.service.get(id)
  if (!bot) return errorResult(`Bot not found: ${id}. Call bot_list without id to discover ids.`)
  const resolved = await resolveCatalogAndEditor(bot.spec, draftOf(bot.spec))
  const catalog = resolved.ok ? resolved.catalog : { models: [] }
  return toolResult({
    status: 'ok',
    bot: { ...botRow(bot), spec: bot.spec, homePath: bot.homePath, permissionMode: botPermissionMode(bot.spec.runtime) ?? null },
    available: availableView(bot.harnessId, catalog),
  })
}

// ─── Apply ───

export interface BotApplyArgs {
  action: 'create' | 'update'
  id?: string
  name?: string
  description?: string
  emoji?: string
  soul?: string
  harnessId?: string
  model?: string
  effort?: string
  permissionMode?: string
  /** `local` (this machine) or the environmentId of a paired node. */
  environment?: string
  projects?: BotProject[]
}

function computerOf(environment: string | undefined, base: BotSpec['computer'] | undefined): BotSpec['computer'] {
  const id = environment?.trim()
  if (id === undefined) return base ?? { kind: 'host' }
  if (id === 'sandbox' || id === 'sandbox-gui') {
    const name = base?.kind === 'sandbox' ? base.environmentId : newSandboxName(randomUUID())
    return { kind: 'sandbox', environmentId: name, ...(id === 'sandbox-gui' ? { gui: true } : {}) }
  }
  return !id || id === 'local' ? { kind: 'host' } : { kind: 'remote', environmentId: id }
}

/** Lay the call's fields over `base`; an empty string clears model, effort or permission mode. */
function mergeSpec(base: BotSpec | null, args: BotApplyArgs): unknown {
  const harnessId = (args.harnessId?.trim() || base?.runtime.harnessId) as HarnessId | undefined
  const runtime: Partial<BotRuntime> = { ...(base?.runtime ?? {}), ...(harnessId ? { harnessId } : {}) }
  if (base && harnessId !== base.runtime.harnessId) {
    // A model, effort or option of the old harness means nothing on the new one.
    delete runtime.model
    delete runtime.effort
    delete runtime.options
    delete runtime.permissionMode
    delete runtime.sandboxMode
    delete runtime.acpAgentId
  }
  for (const key of ['model', 'effort', 'permissionMode'] as const) {
    const value = args[key]
    if (typeof value !== 'string') continue
    if (value.trim()) (runtime as Record<string, unknown>)[key] = value.trim()
    else delete runtime[key]
  }
  const emoji = args.emoji?.trim()
  return {
    version: BOT_SPEC_VERSION,
    name: args.name ?? base?.name,
    description: args.description ?? base?.description,
    ...(emoji ? { avatar: { emoji } } : base?.avatar ? { avatar: base.avatar } : {}),
    runtime,
    computer: computerOf(args.environment, base?.computer),
    ...(args.projects !== undefined ? { projects: args.projects } : base?.projects ? { projects: base.projects } : {}),
  }
}

function catalogErrors(spec: BotSpec, catalog: AgentProfileCatalog): string[] {
  const { model, effort, options } = spec.runtime
  return validateAgentProfileRuntime(
    { ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(options ? { options } : {}) },
    catalog,
    { id: spec.runtime.harnessId, name: harnessDisplayName(spec.runtime.harnessId) },
  )
}

function draftOf(spec: BotSpec): AgentProfileDraft {
  const { model, effort, permissionMode, options } = spec.runtime
  return {
    name: spec.name,
    description: spec.description,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    ...(options ? { options } : {}),
  }
}

function applyDraft(
  spec: BotSpec,
  json: string | undefined,
  initialSoul: string | undefined,
  allowSoul: boolean,
): { spec: BotSpec; soul?: string } | { error: string } {
  if (!json) return { spec, ...(initialSoul !== undefined ? { soul: initialSoul } : {}) }
  let draft: Partial<BotConfirmDraft>
  try {
    draft = JSON.parse(json) as Partial<BotConfirmDraft>
  } catch {
    return { error: 'The confirmed bot is not valid JSON.' }
  }
  const draftHarness = typeof draft.harnessId === 'string' && draft.harnessId.trim() ? draft.harnessId.trim() as HarnessId : spec.runtime.harnessId
  // On another harness nothing of the proposed runtime applies: only what the card sent is saved,
  // so a mode the card stopped showing after the switch cannot ride along.
  const runtime: BotRuntime = draftHarness === spec.runtime.harnessId ? { ...spec.runtime } : { harnessId: draftHarness }
  if ('acpAgentId' in draft) {
    if (typeof draft.acpAgentId === 'string' && draft.acpAgentId.trim()) runtime.acpAgentId = draft.acpAgentId.trim()
    else delete runtime.acpAgentId
  }
  for (const key of ['model', 'effort'] as const) {
    if (key in draft) {
      const value = draft[key]
      if (typeof value === 'string' && value.trim()) runtime[key] = value.trim()
      else delete runtime[key]
    }
  }
  if ('permissionMode' in draft) {
    if (draft.permissionMode) runtime.permissionMode = draft.permissionMode as PermissionMode
    else delete runtime.permissionMode
  }
  if ('sandboxMode' in draft) {
    if (draft.sandboxMode) runtime.sandboxMode = draft.sandboxMode as SandboxMode
    else delete runtime.sandboxMode
  }
  if ('options' in draft) {
    if (draft.options && Object.keys(draft.options).length) runtime.options = draft.options as AgentProfileOptions
    else delete runtime.options
  }
  if ('serviceTier' in draft) {
    if (draftHarness === 'codex' && typeof draft.serviceTier === 'string' && draft.serviceTier.trim()) {
      runtime.serviceTier = draft.serviceTier.trim()
    } else {
      delete runtime.serviceTier
    }
  }
  const nextAvatar = 'avatar' in draft ? (draft.avatar ?? undefined) : spec.avatar
  const nextComputer = 'computer' in draft && draft.computer ? draft.computer : spec.computer
  const nextProjects = 'projects' in draft ? (draft.projects?.length ? draft.projects : undefined) : spec.projects
  const parsed = parseBotSpec({
    version: spec.version,
    name: typeof draft.name === 'string' ? draft.name : spec.name,
    description: typeof draft.description === 'string' ? draft.description : spec.description,
    ...(nextAvatar ? { avatar: nextAvatar } : {}),
    runtime,
    computer: nextComputer,
    ...(nextProjects ? { projects: nextProjects } : {}),
  })
  if (!parsed.ok) return { error: parsed.error }
  const nextSoul = allowSoul && 'soul' in draft
    ? (typeof draft.soul === 'string' && draft.soul.trim() ? draft.soul.trim() : undefined)
    : initialSoul
  return { spec: parsed.value, ...(nextSoul !== undefined ? { soul: nextSoul } : {}) }
}

function summarizeConfirm(payload: BotConfirmPayload): string {
  const names = payload.bots.map((bot) => bot.spec.name).join(', ')
  if (payload.operation === 'delete') return `Delete bot(s): ${names}?`
  if (payload.operation === 'create') return `Create bot "${names}"?`
  const lines = (payload.changes ?? []).map((change) => `${change.field}: ${change.from ?? '—'} → ${change.to ?? '—'}`)
  return [`Update bot "${names}"?`, ...lines].join('\n')
}

/** Decline and cancel are neutral results: the model waits for the user rather than retrying. */
async function confirm(
  deps: BuiltInSuperoneToolDeps,
  payload: BotConfirmPayload,
  toolName: 'mcp__superone__bot_apply' | 'mcp__superone__bot_delete',
  input: Record<string, unknown>,
): Promise<{ refusal: ToolResult } | { accepted: BotConfirmOutcome }> {
  const session = deps.sessionHost?.getSession(deps.sessionId) as SessionTitleSetter | null | undefined
  if (!session?.emitHostEvent) return { refusal: errorResult('Cannot open confirmation: current session host is unavailable.') }
  let outcome: BotConfirmOutcome
  try {
    outcome = await botConfirms.open(session, (requestId) => ({
      requestId,
      toolName,
      toolUseId: requestId,
      input,
      allowAlwaysAllow: false,
      requiresHumanApproval: true,
      serverName: 'superone',
      requestKind: 'bot_confirm',
      botConfirm: payload,
      message: summarizeConfirm(payload),
      subtitle: payload.bots.map((bot) => bot.spec.name).slice(0, 8).join(', '),
      riskLevel: payload.operation === 'delete' || payload.widenings?.length ? 'high' : 'medium',
    }), { signal: deps.signal, abortError: () => new Error('Bot change cancelled') })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { refusal: toolResult({ status: 'cancelled', message }) }
  }
  if (outcome.action === 'accept') {
    return deps.signal?.aborted
      ? { refusal: toolResult({ status: 'cancelled', message: 'The tool call was cancelled.' }) }
      : { accepted: outcome }
  }
  return {
    refusal: toolResult({
      status: outcome.action === 'cancel' ? 'cancelled' : 'rejected',
      message: 'The user did not approve this change. Do not retry on your own; wait for the user.',
      ...(outcome.feedback ? { feedback: outcome.feedback } : {}),
    }),
  }
}

export async function botApplyHandler(args: BotApplyArgs, deps: BuiltInSuperoneToolDeps) {
  const caller = mainBotCaller(deps.sessionId)
  if ('error' in caller) return errorResult(caller.error)
  const { service } = caller
  if (args.action === 'create') {
    if (!args.harnessId || !(BOT_HARNESS_IDS as readonly string[]).includes(args.harnessId)) {
      return errorResult(`create requires harnessId, one of: ${BOT_HARNESS_IDS.join(', ')}.`)
    }
    if (!args.name?.trim() || !args.description?.trim()) return errorResult('create requires name and description (what this bot is for).')
  } else if (!args.id?.trim()) {
    return errorResult('update requires id (from bot_list).')
  }
  const current = args.action === 'update' ? service.get(args.id!.trim()) : null
  if (args.action === 'update' && !current) return errorResult(`Bot not found: ${args.id}. Call bot_list to discover ids.`)
  if (args.action === 'update' && args.soul !== undefined) {
    return errorResult(`soul is set on create only. Afterwards the bot edits ${current!.homePath}/SOUL.md itself; ask it to.`)
  }
  if (current?.isMain && args.projects?.length) {
    return errorResult('The main bot already has access to all projects on this machine.')
  }
  const taken = service.list().find((bot) => bot.id !== current?.id && bot.name.toLowerCase() === (args.name ?? current?.name ?? '').trim().toLowerCase())
  if (taken) return errorResult(`A bot named "${taken.name}" already exists (${taken.id}). Pick another name or update that one.`)

  const baseSpec = current?.isMain && current.spec.projects ? { ...current.spec, projects: undefined } : current?.spec ?? null
  const parsed = parseBotSpec(mergeSpec(baseSpec, args))
  if (!parsed.ok) return errorResult(parsed.error)
  const proposed = parsed.value
  if (current?.isMain && proposed.computer.kind !== 'host') return errorResult('The main bot runs on this machine.')
  const envs = await listKnownEnvironments()
  const resolved = await resolveCatalogAndEditor(proposed, draftOf(proposed), envs)
  if (!resolved.ok) return errorResult(resolved.error)
  const invalid = resolved.validateCatalog ? catalogErrors(proposed, resolved.catalog) : []
  if (invalid.length) return errorResult(invalid.join(' '))

  const changes = current ? diffBotSpecs(current.spec, proposed) : undefined
  if (current && !changes?.length) return toolResult({ status: 'ok', action: 'update', bot: botRow(current), note: 'Nothing changed.' })
  const soul = args.action === 'create' ? args.soul?.trim() || undefined : undefined
  const environments: BotConfirmEnvironmentOption[] = envs.map(({ environmentId, label, connected, harnessIds }) => ({
    environmentId,
    label,
    connected,
    harnessIds,
  }))
  const payload: BotConfirmPayload = {
    operation: args.action,
    bots: [{ ...(current ? { id: current.id, isMain: current.isMain } : {}), spec: proposed, ...(soul ? { soul } : {}) }],
    ...(changes ? { changes } : {}),
    widenings: botSpecWidenings(current?.spec ?? null, proposed),
    editor: resolved.editor,
    ...(resolved.environmentLabel ? { environmentLabel: resolved.environmentLabel } : {}),
    ...(environments.length ? { environments } : {}),
  }
  const confirmed = await confirm(deps, payload, 'mcp__superone__bot_apply', { action: args.action, ...(current ? { id: current.id } : {}), name: proposed.name })
  if ('refusal' in confirmed) return confirmed.refusal
  if (!service.isEnabled()) return errorResult(BOTS_DISABLED_MESSAGE)

  const edited = applyDraft(proposed, confirmed.accepted.draftJson, soul, args.action === 'create')
  if ('error' in edited) return errorResult(`The user's edits could not be saved: ${edited.error} Nothing was saved.`)
  const { spec, soul: finalSoul } = edited
  if (current?.isMain && spec.computer.kind !== 'host') return errorResult('The main bot runs on this machine. Nothing was saved.')
  if (current?.isMain && spec.projects?.length) return errorResult('The main bot already has access to all projects on this machine. Nothing was saved.')
  const collision = service.list().find((bot) => bot.id !== current?.id && bot.name.toLowerCase() === spec.name.toLowerCase())
  if (collision) return errorResult(`A bot named "${collision.name}" already exists (${collision.id}). Nothing was saved.`)
  const finalResolved = await resolveCatalogAndEditor(spec, draftOf(spec))
  if (!finalResolved.ok) return errorResult(`${finalResolved.error} Nothing was saved.`)
  const stillInvalid = finalResolved.validateCatalog ? catalogErrors(spec, finalResolved.catalog) : []
  if (stillInvalid.length) return errorResult(`${stillInvalid.join(' ')} Nothing was saved.`)
  const editedByUser: string[] = diffBotSpecs(proposed, spec).map((change) => change.field)
  if (args.action === 'create' && (finalSoul ?? undefined) !== (soul ?? undefined)) editedByUser.push('soul')
  try {
    if (!current) {
      const row = await service.createReady({ spec, soul: finalSoul })
      const created = service.get(row.id)!
      return toolResult({
        status: 'ok',
        action: 'create',
        bot: botRow(created),
        homePath: created.homePath,
        ...(editedByUser.length ? { editedByUser, note: 'The user changed these fields before approving; the bot was saved as shown.' } : {}),
      })
    }
    const before = service.get(current.id)
    if (!before || JSON.stringify(before.spec) !== JSON.stringify(current.spec)) {
      return errorResult('The bot changed while it was under review. Nothing was saved; call bot_list for its current state.')
    }
    const { rotatedHome, left } = await service.applyUpdate(current.id, spec)
    const notes = [
      ...(rotatedHome ? ['The harness changed, so the bot starts a new Home Thread.'] : []),
      ...(left ? leftComputerNote(left) : []),
    ]
    return toolResult({
      status: 'ok',
      action: 'update',
      bot: botRow(service.get(current.id)!),
      ...(notes.length ? { note: notes.join(' ') } : {}),
      ...(editedByUser.length ? { editedByUser } : {}),
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log.warn('[bot_apply] %s failed: %s', args.action, message)
    return errorResult(`${message} Nothing was saved.`)
  }
}

/** What a move to another computer removed on the old one, for the bot to tell the user. */
export function leftComputerNote(left: BotLeftComputer): string[] {
  if (left.computer === 'sandbox') return ['The bot moved to another computer: its old sandbox was stopped, and the routines in it no longer run. Create the ones it still needs again.']
  if (!left.routines) return []
  return [`The bot moved to another computer: its ${left.routines} routine(s) on the old one were removed. Create the ones it still needs again.`]
}

// ─── Delete ───

/** The delete card's checkbox; anything else archives the bot so it can be restored. */
function wantsDataDeleted(json: string | undefined): boolean {
  if (!json) return false
  try {
    return (JSON.parse(json) as Partial<BotDeleteDraft>).deleteData === true
  } catch {
    return false
  }
}

export async function botDeleteHandler(args: { ids: string[] }, deps: BuiltInSuperoneToolDeps) {
  const caller = mainBotCaller(deps.sessionId)
  if ('error' in caller) return errorResult(caller.error)
  const { service } = caller
  const ids = [...new Set((args.ids ?? []).map((id) => id.trim()).filter(Boolean))]
  if (!ids.length) return errorResult('ids must list at least one bot id.')
  const bots: BotSummary[] = []
  for (const id of ids) {
    const bot = service.get(id)
    if (!bot) return errorResult(`Bot not found: ${id}. Nothing was deleted.`)
    if (bot.isMain) return errorResult('The main bot cannot be deleted. Nothing was deleted.')
    bots.push(bot)
  }
  const rooms = roomsEndedWithout(listRoomRows(), ids).map((room) => room.name)
  const confirmed = await confirm(deps, { operation: 'delete', bots: bots.map((bot) => ({ id: bot.id, spec: bot.spec })), ...(rooms.length ? { rooms } : {}) }, 'mcp__superone__bot_delete', { ids })
  if ('refusal' in confirmed) return confirmed.refusal
  if (!service.isEnabled()) return errorResult(BOTS_DISABLED_MESSAGE)
  const deleteData = wantsDataDeleted(confirmed.accepted.draftJson)
  // A bot whose sandbox or node routines cannot be removed stays; the others are still deleted.
  const deleted: Array<{ id: string; name: string }> = []
  const failed: Array<{ id: string; name: string; reason: string }> = []
  for (const bot of bots) {
    try {
      await service.delete(bot.id, { deleteData })
      deleted.push({ id: bot.id, name: bot.name })
    } catch (err) {
      failed.push({ id: bot.id, name: bot.name, reason: err instanceof Error ? err.message : String(err) })
    }
  }
  return toolResult({
    status: failed.length ? (deleted.length ? 'partial' : 'error') : 'ok',
    action: 'delete',
    deleted,
    ...(failed.length ? { failed } : {}),
    ...(deleted.length ? {
      data: deleteData ? 'deleted' : 'archived',
      note: deleteData
        ? 'The user chose to delete their home folders for good: they cannot be restored.'
        : 'Their home folders (soul, memory, tools) are archived. The user can restore them from Settings → Bots → Deleted Bots; you cannot.',
    } : {}),
  }, deleted.length === 0)
}
