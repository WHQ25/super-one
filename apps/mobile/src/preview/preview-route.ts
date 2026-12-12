import type { HarnessId, Locale } from '@superone/shared/agent-types'
import { isKnownEffortLevel } from '@superone/shared/effort-labels'
import { HARNESS_DEFAULT_BRAND_HUE } from '@superone/shared/harness-brand'
import { nativeScenarios } from './scenarios'

export const shellPreviewPages = ['New session', 'Chat', 'Drafts', 'Project', 'Add project', 'Worktree', 'Branch', 'Work directory', 'Started work directory', 'Worktree session', 'Detached worktree session', 'Additional folders', 'Browse folders', 'Collaboration request', 'File preview', 'Icons', 'Git indicators', 'Session status', 'Network ledger', 'Composer suggestions', 'Composer modes', 'Scheduled send', 'Chip editor', 'Comments', 'Loading states', 'Usage', 'Voice', 'Devices', 'Pairing', 'QR scanner', 'Workspace', 'Session search', 'Search results', 'Settings', 'Files', 'Computer files', 'File search', 'Go to folder', 'Empty folder', 'Folder error', 'Terminal', 'LAN browser', 'Tool catalog', 'Update'] as const
export type ShellPreviewPage = typeof shellPreviewPages[number]

/**
 * Both schemes, because the app has two identities.
 *
 * The dev variant answers `superone-dev://` so two installed builds do not
 * raise an Android disambiguation chooser on every preview link (see
 * `app-variant.js`). `superone:` stays accepted: the preview also runs inside
 * a release-identity build during a bisect, and rejecting it there would look
 * like the deep link is broken.
 */
const PREVIEW_PROTOCOLS = ['superone:', 'superone-dev:']

export function parsePreviewRoute(raw: string) {
  try {
    const url = new URL(raw)
    if (!PREVIEW_PROTOCOLS.includes(url.protocol) || url.hostname !== 'native-preview') return null
    const harness = url.searchParams.get('harness') ?? 'claude'
    if (!Object.hasOwn(HARNESS_DEFAULT_BRAND_HUE, harness)) return null
    const theme = url.searchParams.get('theme') ?? 'light'
    if (theme !== 'light' && theme !== 'dark') return null
    const locale = url.searchParams.get('locale')
    if (locale !== null && locale !== 'en' && locale !== 'zh') return null
    const language: { locale?: Locale } = locale ? { locale } : {}
    const scenarioId = url.searchParams.get('scenario')
    const pageName = url.searchParams.get('page')
    if (scenarioId && pageName) return null
    if (scenarioId) {
      const scenario = nativeScenarios.find((item) => item.id === scenarioId)
      return scenario ? { kind: 'scenario' as const, scenario, harness: harness as HarnessId, theme: theme as 'light' | 'dark', ...language } : null
    }
    if (pageName) {
      const page = shellPreviewPages.find((item) => item === pageName)
      if (!page) return null
      // `effort` reaches states that are otherwise three taps deep and reset on
      // every reload — the two Claude easter eggs above all.
      const effort = url.searchParams.get('effort')
      if (effort && !isKnownEffortLevel(effort)) return null
      return { kind: 'shell' as const, page, harness: harness as HarnessId, theme: theme as 'light' | 'dark', effort: effort ?? undefined, ...language }
    }
    return null
  } catch { return null }
}

export type PreviewRoute = NonNullable<ReturnType<typeof parsePreviewRoute>> & { revision: number }
