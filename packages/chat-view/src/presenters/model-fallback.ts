import { stripOneM, type ModelFallbackMeta, type ModelOption } from '@superone/shared/agent-types'
import type { TFunction } from 'i18next'

const KNOWN_TRIGGERS = new Set([
  'overloaded',
  'server_error',
  'model_not_found',
  'permission_denied',
  'model_blocked',
  'last_resort',
  'refusal',
])

export function shortModelName(model?: string): string | null {
  if (!model) return null
  return model.replace(/^(claude|anthropic|us\.anthropic)[./-]/, '').replace(/\[1m\]$/, '')
}

export function resolveModelDisplayName(
  model: string | undefined,
  models: readonly ModelOption[] = [],
): string | null {
  if (!model) return null
  const base = stripOneM(model)
  const found = models.find((m) => m.id === model) ?? models.find((m) => stripOneM(m.id) === base)
  return found?.name?.trim() || shortModelName(model)
}

export function resolveModelFallbackReason(trigger: string, t: TFunction): string {
  return KNOWN_TRIGGERS.has(trigger) ? t(`chat.modelFallback.reason.${trigger}`) : trigger
}

export function isFooterAttachableModelFallback(meta?: ModelFallbackMeta): boolean {
  return Boolean(meta && (meta.scope === 'local' || meta.outcome === 'declined'))
}

export function formatModelFallbackTransition(
  meta: ModelFallbackMeta,
  models: readonly ModelOption[] = [],
): string | null {
  const from = resolveModelDisplayName(meta.fromModel, models)
  const to = resolveModelDisplayName(meta.toModel, models)
  if (from && to && from !== to) return `${from} → ${to}`
  return to ?? from
}
