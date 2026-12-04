import type {
  ChatMessage,
  CodexMcpServerStartup,
  ContentBlock,
  ModelFallbackMeta,
  ModelOption,
  PluginNoticeMeta,
  SystemNoticeMeta,
} from '@superone/shared/agent-types'
import { isDismissedCodexAsyncAnswer } from '@superone/shared/codex-async-question'
import { readableContent } from '@superone/shared/codex-content'
import type { TFunction } from 'i18next'
import { findLastAssistantMessageId, isAssistantTurnMessage } from './ChatMessageIndicators'
import { isModelOnlyWakeMessage } from './collaboration-label'
import type { FooterNoticeDetailRow, FooterNoticeItem } from './FooterNoticeBadge'
import {
  isFooterAttachableModelFallback,
  resolveModelDisplayName,
  resolveModelFallbackReason,
} from './model-fallback'

export function isFooterAttachableNoticeMessage(message: ChatMessage): boolean {
  if (message.metadata?.botNotice) return false
  return Boolean(message.metadata?.systemNotice)
    || message.metadata?.pluginNotice?.level === 'error'
    || isFooterAttachableModelFallback(message.metadata?.modelFallback)
}

export interface PartitionedFooterNotices {
  attachedByAssistantId: Map<string, ChatMessage[]>
  foldedIds: Set<string>
  compactErrorTargetId: string | null
}

export function partitionFooterNotices(
  messages: readonly ChatMessage[],
  options?: {
    compactError?: string | null
    mountedAssistantIds?: ReadonlySet<string>
    disabled?: boolean
  },
): PartitionedFooterNotices {
  const attachedByAssistantId = new Map<string, ChatMessage[]>()
  const foldedIds = new Set<string>()
  if (options?.disabled) {
    return { attachedByAssistantId, foldedIds, compactErrorTargetId: null }
  }

  let currentAssistantId: string | null = null
  for (const msg of messages) {
    if (isAssistantTurnMessage(msg)) {
      currentAssistantId = msg.id
      continue
    }
    if (msg.role === 'user') {
      const keepOwner = isModelOnlyWakeMessage(msg)
        || isDismissedCodexAsyncAnswer(msg, messages)
        || (currentAssistantId !== null && msg.metadata?.transcriptBoundary?.messageId === currentAssistantId)
      if (!keepOwner) currentAssistantId = null
      continue
    }
    if (!isFooterAttachableNoticeMessage(msg)) continue
    if (currentAssistantId !== null && (!options?.mountedAssistantIds || options.mountedAssistantIds.has(currentAssistantId))) {
      const existing = attachedByAssistantId.get(currentAssistantId)
      if (existing) existing.push(msg)
      else attachedByAssistantId.set(currentAssistantId, [msg])
      foldedIds.add(msg.id)
    }
  }

  let compactErrorTargetId: string | null = null
  if (options?.compactError) {
    const candidate = findLastAssistantMessageId(messages) ?? null
    if (candidate !== null && (!options.mountedAssistantIds || options.mountedAssistantIds.has(candidate))) {
      compactErrorTargetId = candidate
    }
  }

  return { attachedByAssistantId, foldedIds, compactErrorTargetId }
}

export function formatSystemNoticeText(
  meta: SystemNoticeMeta,
  fallbackText: string,
  t: TFunction,
  language: string,
): string {
  if (meta.kind !== 'storage') return fallbackText
  const lost = Array.isArray(meta.details?.lost)
    ? meta.details.lost.filter((item): item is string => typeof item === 'string')
    : []
  const targets = lost.map((item) =>
    item === 'transcript'
      ? t('chat.systemNotice.transcript')
      : item === 'global_config'
        ? t('chat.systemNotice.config')
        : item)
  const reason = meta.code === 'ENOSPC'
    ? t('chat.systemNotice.diskFull')
    : meta.code === 'EDQUOT'
      ? t('chat.systemNotice.quotaFull')
      : t('chat.systemNotice.writeFailed')
  const targetLabel = targets.length
    ? new Intl.ListFormat(language, { type: 'conjunction' }).format(targets)
    : t('chat.systemNotice.data')
  return t('chat.systemNotice.storageFailure', { targets: targetLabel, reason })
    + (lost.includes('transcript') ? ` ${t('chat.systemNotice.resumeWarning')}` : '')
}

function formatDetailValue(value: unknown): string | null {
  if (value === undefined) return null
  if (Array.isArray(value)) {
    if (value.length === 0) return null
    return value.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join(', ')
  }
  return typeof value === 'string' ? value : JSON.stringify(value)
}

export function buildSystemNoticeFooterItem(
  id: string,
  meta: SystemNoticeMeta,
  fallbackText: string,
  t: TFunction,
  language: string,
): FooterNoticeItem {
  const tone = meta.level === 'warning' ? 'warning' : meta.level === 'suggestion' ? 'suggestion' : 'info'
  const body = formatSystemNoticeText(meta, fallbackText, t, language)
  const label = meta.kind === 'storage'
    ? t('chat.systemNotice.storageBadge')
    : meta.level === 'warning'
      ? t('chat.systemNotice.warningBadge', { source: meta.source })
      : meta.level === 'suggestion'
        ? t('chat.systemNotice.suggestionBadge', { source: meta.source })
        : t('chat.systemNotice.noticeBadge', { source: meta.source })
  const title = meta.kind === 'storage' ? `${meta.source} · ${label}` : label

  const detailsRows: FooterNoticeDetailRow[] = []
  if (meta.code) detailsRows.push({ label: 'code', value: meta.code })
  for (const [key, rawValue] of Object.entries(meta.details ?? {})) {
    const formatted = formatDetailValue(rawValue)
    if (formatted !== null) detailsRows.push({ label: key, value: formatted })
  }

  return {
    id,
    tone,
    label,
    title,
    body,
    ...(detailsRows.length > 0 ? { detailsRows } : {}),
    clipboardText: [title, body, ...detailsRows.map((row) => `${row.label}: ${row.value}`)].filter(Boolean).join('\n'),
    dataAttr: { 'data-system-notice': meta.level },
  }
}

export function buildPluginErrorFooterItem(
  id: string,
  meta: PluginNoticeMeta,
  text: string,
  t: TFunction,
): FooterNoticeItem {
  return {
    id,
    tone: 'error',
    label: t('chat.pluginNotice.errorBadge'),
    title: meta.plugin,
    body: text,
    detailsRows: [{ label: 'plugin', value: meta.plugin }],
    clipboardText: `${meta.plugin}: ${text}`,
    dataAttr: { 'data-plugin-notice': meta.plugin },
  }
}

export function buildInlineErrorFooterItem(
  block: Extract<ContentBlock, { type: 'notice' }>,
  index: number,
  t: TFunction,
): FooterNoticeItem {
  const label = t('chat.turnMarker.error')
  return {
    id: `inline-notice:${block.id || index}`,
    tone: 'error',
    label,
    title: label,
    body: block.text,
    clipboardText: block.text,
    dataAttr: { 'data-turn-notice': 'error' },
  }
}

export function buildCompactErrorFooterItem(
  error: string,
  t: TFunction,
  onDismiss?: () => void,
): FooterNoticeItem {
  const label = t('chat.compaction.failed')
  return {
    id: 'compact-error',
    tone: 'error',
    label,
    title: label,
    body: error,
    clipboardText: `${label}\n${error}`,
    ...(onDismiss ? { onDismiss } : {}),
    dataAttr: { 'data-compact-error': 'true' },
  }
}

export function buildMcpFailureFooterItem(
  failedMcp: readonly CodexMcpServerStartup[],
  t: TFunction,
  reauth?: { busy: boolean; onReauth: (names: string[]) => void },
): FooterNoticeItem {
  const reauthServers = failedMcp.filter((s) => s.failureReason === 'reauthenticationRequired')
  const needsReauth = reauthServers.length > 0
  const names = (needsReauth ? reauthServers : failedMcp).map((s) => s.name).join(', ')
  const label = t(needsReauth ? 'chat.codex.mcpReauthBadge' : 'chat.codex.mcpFailedBadge')
  const body = t(needsReauth ? 'chat.codex.mcpNeedsReauth' : 'chat.codex.mcpStartupFailed', { name: names })
  const detailsRows = failedMcp.map((s) => ({ label: s.name, value: s.failureReason ?? 'failed' }))
  return {
    id: 'mcp-failure',
    tone: 'warning',
    label,
    title: label,
    body,
    detailsRows,
    ...(needsReauth && reauth
      ? {
          action: {
            label: reauth.busy ? t('chat.codex.mcpReauthenticating') : t('chat.codex.mcpSignIn', { name: names }),
            busy: reauth.busy,
            onClick: () => reauth.onReauth(reauthServers.map((s) => s.name)),
          },
        }
      : {}),
    clipboardText: [body, ...failedMcp.map((s) => `${s.name}: ${s.failureReason ?? 'failed'}`)].join('\n'),
    dataAttr: { 'data-mcp-failure': 'true' },
  }
}

export function buildModelFallbackFooterItem(
  id: string,
  meta: ModelFallbackMeta,
  models: readonly ModelOption[] | undefined,
  t: TFunction,
): FooterNoticeItem {
  const from = resolveModelDisplayName(meta.fromModel, models)
  const to = resolveModelDisplayName(meta.toModel, models)
  const reason = resolveModelFallbackReason(meta.trigger, t)
  const detailsRows: FooterNoticeDetailRow[] = []

  if (meta.outcome === 'declined') {
    const label = from ? t('chat.modelFallback.declined', { model: from }) : t('chat.modelFallback.declinedNoModel')
    const title = label
    const body = meta.trigger === 'refusal'
      ? t('chat.modelFallback.declinedBody')
      : t('chat.modelFallback.declinedBodyWithReason', { reason })
    if (meta.fromModel) detailsRows.push({ label: 'model', value: meta.fromModel })
    detailsRows.push({ label: 'trigger', value: meta.trigger })
    if (meta.refusalCategory) detailsRows.push({ label: 'category', value: meta.refusalCategory })
    return {
      id,
      tone: 'warning',
      label,
      title,
      body,
      detailsRows,
      clipboardText: [title, body, ...detailsRows.map((row) => `${row.label}: ${row.value}`)].filter(Boolean).join('\n'),
      dataAttr: {
        'data-model-fallback': meta.trigger,
        'data-model-fallback-outcome': 'declined',
      },
    }
  }

  const label = to
    ? t('chat.modelFallback.localBadge', { model: to })
    : t('chat.modelFallback.localBadgeGeneric')
  const title = to ? t('chat.modelFallback.localOnly', { model: to }) : t('chat.modelFallback.switched')
  const body = t('chat.modelFallback.localBody', { reason })
  if (meta.fromModel) detailsRows.push({ label: 'from', value: meta.fromModel })
  if (meta.toModel) detailsRows.push({ label: 'to', value: meta.toModel })
  detailsRows.push({ label: 'trigger', value: meta.trigger }, { label: 'scope', value: 'local' })
  if (meta.refusalCategory) detailsRows.push({ label: 'category', value: meta.refusalCategory })
  return {
    id,
    tone: 'warning',
    label,
    title,
    body,
    detailsRows,
    clipboardText: [title, body, ...detailsRows.map((row) => `${row.label}: ${row.value}`)].filter(Boolean).join('\n'),
    dataAttr: {
      'data-model-fallback': meta.trigger,
      'data-model-fallback-outcome': 'swapped',
      'data-model-fallback-scope': 'local',
    },
  }
}

export function collectTurnFooterNotices(params: {
  message: ChatMessage
  sourceMessage?: ChatMessage
  isStreaming: boolean
  attachedMessages?: readonly ChatMessage[]
  models?: readonly ModelOption[]
  compactError?: string | null
  onDismissCompactError?: () => void
  mcpReauth?: { busy: boolean; onReauth: (names: string[]) => void }
  t: TFunction
  language: string
}): FooterNoticeItem[] {
  const items: FooterNoticeItem[] = []
  const skipInlineErrors = params.message.status === 'error' && Boolean(params.message.metadata?.errorInfo)
  if (!skipInlineErrors) {
    const content = readableContent(params.sourceMessage ?? params.message)
    content.forEach((block, index) => {
      if (block.type === 'notice' && block.level === 'error') {
        items.push(buildInlineErrorFooterItem(block, index, params.t))
      }
    })
  }

  const failedMcp = (params.message.metadata?.codex?.mcpStartup ?? []).filter((s) => s.status === 'failed')
  if (!params.isStreaming && failedMcp.length > 0) {
    items.push(buildMcpFailureFooterItem(failedMcp, params.t, params.mcpReauth))
  }

  for (const attached of params.attachedMessages ?? []) {
    const text = attached.content[0]?.type === 'text' ? attached.content[0].text : ''
    if (attached.metadata?.systemNotice && !attached.metadata?.botNotice) {
      items.push(buildSystemNoticeFooterItem(attached.id, attached.metadata.systemNotice, text, params.t, params.language))
    } else if (attached.metadata?.pluginNotice?.level === 'error') {
      items.push(buildPluginErrorFooterItem(attached.id, attached.metadata.pluginNotice, text, params.t))
    } else if (isFooterAttachableModelFallback(attached.metadata?.modelFallback)) {
      items.push(buildModelFallbackFooterItem(attached.id, attached.metadata!.modelFallback!, params.models, params.t))
    }
  }

  if (params.compactError) {
    items.push(buildCompactErrorFooterItem(params.compactError, params.t, params.onDismissCompactError))
  }

  return items
}
