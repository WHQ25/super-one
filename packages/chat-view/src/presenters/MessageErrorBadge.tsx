import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentErrorInfo } from '@superone/shared/agent-types'
import {
  buildAgentErrorClipboardText,
  buildAgentErrorDetails,
  resolveAgentErrorKind,
} from './agent-error-presentation'
import { FooterNoticeBadge, type FooterNoticeItem } from './FooterNoticeBadge'

/**
 * Footer badge for a failed turn. Three levels of disclosure: the badge says
 * what went wrong in plain language, the popover says what to do about it, and
 * "error details" holds the identifiers worth pasting into a bug report.
 */
export function MessageErrorBadge({ info, onCopy }: {
  info: AgentErrorInfo
  onCopy: (text: string) => boolean | Promise<boolean>
}) {
  const { t } = useTranslation()
  const kind = resolveAgentErrorKind(info)
  const detailsRows = useMemo(() => buildAgentErrorDetails(info), [info])
  const title = t(`chat.error.title.${kind}`)
  const item = useMemo<FooterNoticeItem>(() => ({
    id: 'turn-error',
    tone: 'error',
    label: title,
    title,
    body: t(`chat.error.hint.${kind}`),
    detailsRows,
    detailsRaw: info.raw,
    detailsDefaultOpen: kind === 'unknown',
    detailsToggleLabel: t('chat.error.detailsToggle'),
    clipboardText: buildAgentErrorClipboardText(info),
  }), [detailsRows, info, kind, t, title])

  return <FooterNoticeBadge item={item} onCopy={onCopy} />
}
