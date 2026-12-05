import { CONFIG_APPLY_FIELD, type ConfigConfirmPayload } from '@superone/shared/agent-types'
import {
  BOT_REQUEST_SECRET_DESCRIPTION_MAX,
  BOT_REQUEST_SECRET_LABEL_MAX,
} from '@superone/shared/environment/host-action-bot-descriptors'
import log from '../logger'
import {
  botSecretRef,
  hasBotSecret,
  isValidBotSecretName,
  setBotSecret,
} from '../bots/bot-secrets'
import { BOTS_DISABLED_MESSAGE, getBotService } from '../bots/bot-service'
import type { HostConfirmEmitter } from '../session/host-confirm-registry'
import { botSecretConfirms, rejectBotSecretConfirm, type BotSecretConfirmOutcome } from './bot-secret-confirm'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

export const BOT_SECRET_FIELD = 'secretValue'

export interface BotRequestSecretArgs {
  name: string
  label: string
  description?: string
  helpUrl?: string
  replace?: boolean
}

export interface BotSecretRequestOutcome {
  ok: boolean
  isError: boolean
  value: Record<string, unknown>
}

function reply(value: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    ...(isError ? { isError: true as const } : {}),
  }
}

function validateHelpUrl(raw: unknown): { ok: true; url?: string } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true }
  if (typeof raw !== 'string') return { ok: false, message: 'helpUrl must be an https:// URL.' }
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, message: 'helpUrl must be a valid https:// URL.' }
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, message: 'helpUrl must use the https:// protocol.' }
  }
  return { ok: true, url: parsed.toString() }
}

function extractSecretValue(content?: Record<string, unknown>): string {
  const raw = content?.[CONFIG_APPLY_FIELD]
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const value = (parsed as Record<string, unknown>)[BOT_SECRET_FIELD]
        if (typeof value === 'string') return value
      }
    } catch {
      // not JSON: fall back to the structured content below
    }
  }
  const direct = content?.[BOT_SECRET_FIELD]
  return typeof direct === 'string' ? direct : ''
}

function buildSecretNote(description?: string, helpUrl?: string): string | undefined {
  const parts: string[] = []
  if (description) parts.push(description)
  if (helpUrl) parts.push(`Create or copy token: ${helpUrl}`)
  return parts.length ? parts.join('\n') : undefined
}

export async function requestBotSecretForBot(
  botId: string,
  args: BotRequestSecretArgs,
  emitter: HostConfirmEmitter | null | undefined,
  signal?: AbortSignal,
): Promise<BotSecretRequestOutcome> {
  const name = typeof args?.name === 'string' ? args.name.trim() : ''
  if (!isValidBotSecretName(name)) {
    return {
      ok: false,
      isError: true,
      value: { status: 'error', message: 'Secret name must start with a letter and use only letters, digits, _ or - (max 64 chars).' },
    }
  }
  const cleanLabel = typeof args?.label === 'string' ? args.label.trim() : ''
  if (!cleanLabel || cleanLabel.length > BOT_REQUEST_SECRET_LABEL_MAX) {
    return {
      ok: false,
      isError: true,
      value: { status: 'error', message: `label must be a non-empty string up to ${BOT_REQUEST_SECRET_LABEL_MAX} characters.` },
    }
  }
  let cleanDesc: string | undefined
  if (args?.description !== undefined) {
    if (typeof args.description !== 'string') {
      return { ok: false, isError: true, value: { status: 'error', message: 'description must be a string.' } }
    }
    const trimmed = args.description.trim()
    if (trimmed.length > BOT_REQUEST_SECRET_DESCRIPTION_MAX) {
      return {
        ok: false,
        isError: true,
        value: { status: 'error', message: `description must be at most ${BOT_REQUEST_SECRET_DESCRIPTION_MAX} characters.` },
      }
    }
    if (trimmed) cleanDesc = trimmed
  }
  const helpCheck = validateHelpUrl(args?.helpUrl)
  if (!helpCheck.ok) {
    return { ok: false, isError: true, value: { status: 'error', message: helpCheck.message } }
  }
  if (!args?.replace && hasBotSecret(botId, name)) {
    return {
      ok: true,
      isError: false,
      value: {
        status: 'already_exists',
        name,
        ref: botSecretRef(name),
        hint: `Secret "${name}" is already saved. Reference it with ${botSecretRef(name)} and pass replace: true only if you need to rotate it.`,
      },
    }
  }
  if (!emitter?.emitHostEvent) {
    return {
      ok: false,
      isError: true,
      value: { status: 'error', message: 'Cannot open secret entry card: current session host is unavailable.' },
    }
  }

  const note = buildSecretNote(cleanDesc, helpCheck.url)
  const payload: ConfigConfirmPayload = {
    fields: [
      {
        key: BOT_SECRET_FIELD,
        domain: 'bot_secret',
        label: cleanLabel,
        type: 'string',
        secret: true,
        clearable: false,
        ...(note ? { note } : {}),
        currentValue: null,
        proposedValue: '',
      },
    ],
  }

  let outcome: BotSecretConfirmOutcome
  try {
    outcome = await botSecretConfirms.open(
      emitter,
      (requestId) => ({
        requestId,
        toolName: 'mcp__superone__bot_request_secret',
        toolUseId: requestId,
        input: {
          name,
          label: cleanLabel,
          ...(cleanDesc ? { description: cleanDesc } : {}),
          ...(helpCheck.url ? { helpUrl: helpCheck.url } : {}),
        },
        allowAlwaysAllow: false,
        requiresHumanApproval: true,
        requestKind: 'config_confirm' as const,
        serverName: 'superone',
        message: `Enter secret for bot: ${cleanLabel} (${name})`,
        configConfirm: payload,
      }),
      { signal, abortError: () => new Error('Secret request cancelled') },
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      isError: false,
      value: {
        status: 'cancelled',
        message,
        hint: 'The secret request was cancelled. Do NOT retry on your own — ask the user before continuing.',
      },
    }
  }

  if (outcome.action === 'cancel') {
    return {
      ok: false,
      isError: false,
      value: {
        status: 'cancelled',
        hint: 'The user dismissed the secret entry card without choosing. Do NOT retry on your own — wait for further instructions.',
      },
    }
  }
  if (outcome.action === 'decline') {
    const feedback = typeof outcome.content?.feedback === 'string' ? outcome.content.feedback.trim() : ''
    return {
      ok: false,
      isError: false,
      value: {
        status: 'rejected',
        ...(feedback ? { feedback } : {}),
        hint: 'The user declined to provide this secret. Do not retry on your own; ask the user or proceed without it.',
      },
    }
  }
  if (signal?.aborted) {
    return { ok: false, isError: false, value: { status: 'cancelled', message: 'The tool call was cancelled.' } }
  }

  const secretValue = extractSecretValue(outcome.content)
  if (!secretValue.trim()) {
    return {
      ok: false,
      isError: true,
      value: { status: 'error', message: 'No secret value was entered. Nothing was saved.' },
    }
  }

  try {
    setBotSecret(botId, name, cleanLabel, secretValue, cleanDesc)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, isError: true, value: { status: 'error', message } }
  }

  return {
    ok: true,
    isError: false,
    value: {
      status: 'saved',
      name,
      ref: botSecretRef(name),
      hint: `Use ${botSecretRef(name)} in your MCP server env, headers, or args, then call bot_tools_reload to apply.`,
    },
  }
}

export async function botRequestSecretHandler(args: BotRequestSecretArgs, deps: BuiltInSuperoneToolDeps) {
  const bots = getBotService()
  if (!bots?.isEnabled()) return reply({ status: 'error', message: BOTS_DISABLED_MESSAGE }, true)
  const owner = bots.sessionBot(deps.sessionId)
  if (!owner || owner.review || owner.role === 'work') {
    return reply({ status: 'error', message: 'bot_request_secret is only available in a bot\'s own sessions.' }, true)
  }
  const session = deps.sessionHost?.getSession(deps.sessionId) ?? null
  const outcome = await requestBotSecretForBot(owner.bot.id, args, session, deps.signal)
  return reply(outcome.value, outcome.isError)
}

export async function botSecretRequestFromNode(input: {
  environmentId: string | null
  connectionId: string
  sessionId: string
  args: BotRequestSecretArgs
  signal?: AbortSignal
}) {
  const bots = getBotService()
  if (!bots?.isEnabled()) return reply({ status: 'error', message: BOTS_DISABLED_MESSAGE }, true)
  if (!input.environmentId) {
    return reply({ status: 'error', message: 'bot_request_secret is only available in a bot\'s own sessions.' }, true)
  }
  const { nodeBotSession, requestNodeBotSecretConfirm, syncNodeBotSecrets } = await import('../bots/bot-node')
  const owner = await nodeBotSession(input.environmentId, input.sessionId)
  if (!owner || !owner.bound || owner.role === 'work') {
    return reply({ status: 'error', message: 'bot_request_secret is only available in a bot\'s own sessions.' }, true)
  }
  const { bot } = owner
  const remoteEmitter: HostConfirmEmitter = {
    emitHostEvent(event) {
      if (event.type !== 'permission_request' || !event.request.configConfirm) return
      void requestNodeBotSecretConfirm(input.environmentId!, input.connectionId, {
        sessionId: input.sessionId,
        interactionId: event.request.requestId,
        toolName: event.request.toolName,
        input: event.request.input,
        message: event.request.message ?? 'Enter secret',
        configConfirm: event.request.configConfirm,
      }).then((res) => {
        if (!res) {
          rejectBotSecretConfirm(event.request.requestId, 'This node version does not support secret prompts.')
          return
        }
        if (res.action === 'cancel') {
          rejectBotSecretConfirm(event.request.requestId, res.reason === 'aborted' ? 'Secret request aborted' : 'User cancelled')
        } else if (res.action === 'decline') {
          rejectBotSecretConfirm(event.request.requestId, 'User declined')
        } else if (res.action === 'accept') {
          rejectBotSecretConfirm(event.request.requestId, 'Secret response bypassed desktop host')
        }
      }).catch((err) => {
        rejectBotSecretConfirm(event.request.requestId, err instanceof Error ? err.message : String(err))
      })
    },
  }
  const outcome = await requestBotSecretForBot(bot.id, input.args, remoteEmitter, input.signal)
  if (outcome.value.status === 'saved' || outcome.value.status === 'already_exists') {
    await syncNodeBotSecrets(bot, input.environmentId).catch((err) =>
      log.warn('[bots] syncing secrets for bot %s to node %s failed: %s', bot.id, input.environmentId, String(err)),
    )
  }
  return reply(outcome.value, outcome.isError)
}
