import { useTranslation } from 'react-i18next'
import type { SystemNoticeMeta } from '@superone/shared/agent-types'
import { OrphanFooterNoticeRow } from './FooterNoticeBadge'
import { buildSystemNoticeFooterItem } from './footer-notices'

/** Provider text stays literal; notices never borrow the running reply's state. */
export function SystemNoticeRow({ meta, text, onCopy }: {
  meta: SystemNoticeMeta
  text: string
  onCopy?: (text: string) => boolean | Promise<boolean>
}) {
  const { t, i18n } = useTranslation()
  const item = buildSystemNoticeFooterItem('system-notice', meta, text, t, i18n.language)
  return <OrphanFooterNoticeRow items={[item]} onCopy={onCopy} dataAttr={{ 'data-system-notice': meta.level }} />
}
