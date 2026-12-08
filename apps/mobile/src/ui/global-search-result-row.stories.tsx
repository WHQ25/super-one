import { View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type {
  GlobalSearchFileItem, GlobalSearchResultGroup, GlobalSearchResultItem, GlobalSearchSessionContentItem, GlobalSearchSessionTitleItem,
} from '../global-search-state'
import { MobileThemeProvider } from '../theme/context'
import { GlobalSearchResultRow } from './global-search-result-row'

type PreviewKind = 'session-title' | 'session-content' | 'file'
type PreviewProps = { kind?: PreviewKind; query?: string; tags?: string[]; showEnvironment?: boolean; light?: boolean; width?: number; longNames?: boolean }

function environmentFields(longNames: boolean) {
  return {
    environmentId: 'env-node', connectionId: 'conn-node', environmentLabel: longNames ? 'Linux build node in the lab' : 'Linux Node',
    environmentKind: 'cli-node' as const, environmentActivePath: 'relay',
  }
}

function projectName(longNames: boolean) {
  return longNames ? 'a-very-long-project-name-that-needs-to-truncate' : 'super-one'
}

function sessionTitle(longNames: boolean) {
  return longNames ? 'Refactor the relay pairing flow so reconnects keep the same device identity' : 'Refactor relay pairing'
}

export function sessionItem({ tags = [], longNames = false }: Pick<PreviewProps, 'tags' | 'longNames'>): GlobalSearchSessionTitleItem {
  const title = sessionTitle(longNames)
  const folderName = projectName(longNames)
  return {
    kind: 'session-title', key: 'st-1', sessionId: 's1', title, folderPath: '/work/super-one', folderName,
    ...environmentFields(longNames),
    row: { sessionId: 's1', title, projectPath: '/work/super-one', projectName: folderName, tags },
  }
}

function contentItem(longNames: boolean): GlobalSearchSessionContentItem {
  const title = sessionTitle(longNames)
  const folderName = projectName(longNames)
  return {
    kind: 'session-content', key: 'sc-1', sessionId: 's1', title, folderPath: '/work/super-one', folderName,
    ...environmentFields(longNames),
    messageId: 'm1', role: 'assistant', createdAt: '2026-12-05T10:00:00Z',
    snippet: 'The node keeps listening and verifies the whole chain with the owner roster key, then reconnects through the relay so the device keeps its identity.',
    row: { sessionId: 's1', title, projectPath: '/work/super-one', projectName: folderName },
  }
}

function fileItem(longNames: boolean): GlobalSearchFileItem {
  const parentDir = longNames ? 'apps/desktop/src/main/browser/downloads/chrome' : 'apps/mobile/src/navigation'
  const name = 'relay-pairing.ts'
  return {
    kind: 'file', key: 'f-1', path: `${parentDir}/${name}`, name, parentDir, isDirectory: false, matchIndices: [0, 1, 2, 3, 4],
    projectKey: 'conn-node:/work/super-one', projectPath: '/work/super-one', projectName: projectName(longNames),
    ...environmentFields(longNames),
  }
}

function previewItem({ kind = 'session-title', tags, longNames = false }: PreviewProps): GlobalSearchResultItem {
  if (kind === 'session-content') return contentItem(longNames)
  if (kind === 'file') return fileItem(longNames)
  return sessionItem({ tags, longNames })
}

/** Result groups for the native preview's search page: wrapping tags, message and file rows, long names. */
export function previewSearchGroups(): GlobalSearchResultGroup[] {
  return [
    { id: 'sessions', labelKey: 'Sessions', items: [
      sessionItem({ tags: ['mobile', 'search', 'ui'] }),
      { ...sessionItem({ tags: ['mesh', 'relay', 'mobile', 'pairing', 'issue-12', 'transport', 'bug-fix'] }), key: 'st-2' },
      { ...sessionItem({ longNames: true, tags: ['mobile', 'a-rather-long-tag-name-that-cannot-fit-on-one-narrow-row', 'ui'] }), key: 'st-3' },
    ] },
    { id: 'session-content', labelKey: 'Session Messages', items: [
      contentItem(false),
      { ...contentItem(true), key: 'sc-2' },
    ] },
    { id: 'files', labelKey: 'Files & Folders', items: [
      fileItem(false),
      { ...fileItem(true), key: 'f-2' },
    ] },
  ]
}

export function GlobalSearchResultRowPreview(props: PreviewProps) {
  const { query = 'relay', showEnvironment = true, width = 360 } = props
  return <View style={{ width, maxWidth: '100%' }}>
    <GlobalSearchResultRow item={previewItem(props)} highlightQuery={query} showEnvironment={showEnvironment} onSelect={() => {}} />
  </View>
}

function Preview(props: PreviewProps) {
  return <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
    <MobileThemeProvider colorScheme={props.light ? 'light' : 'dark'} locale={props.light ? 'en' : 'zh'}>
      <GlobalSearchResultRowPreview {...props} />
    </MobileThemeProvider>
  </SafeAreaProvider>
}

export default { title: 'Mobile/GlobalSearchResultRow', component: GlobalSearchResultRow, render: Preview, excludeStories: ['GlobalSearchResultRowPreview', 'sessionItem', 'previewSearchGroups'] }
export const TitleMatch = {}
export const WithTags = { args: { tags: ['mobile', 'search', 'ui'] } }
export const TagPrefixHit = { args: { query: 'mob', tags: ['search', 'mobile', 'ui'] } }
export const ExactRefTag = { args: { query: '#426', tags: ['mobile', 'search', 'pr-426'] } }
export const ManyTagsWrap = { args: { query: 'pairing', tags: ['mesh', 'relay', 'mobile', 'pairing', 'issue-12', 'transport', 'bug-fix'] } }
export const SingleEnvironment = { args: { showEnvironment: false, tags: ['mobile'] } }
export const NarrowLongNames = { args: { width: 280, longNames: true, query: 'mob', tags: ['mobile', 'a-rather-long-tag-name-that-cannot-fit-on-one-narrow-row', 'ui'] } }
export const Light = { args: { light: true, query: 'mob', tags: ['mobile', 'search'] } }
export const SessionMessage = { args: { kind: 'session-content' as const } }
export const SessionMessageNarrowLongNames = { args: { kind: 'session-content' as const, width: 280, longNames: true } }
export const FileResult = { args: { kind: 'file' as const } }
export const FileNarrowLongNames = { args: { kind: 'file' as const, width: 280, longNames: true } }
export const FileSingleEnvironment = { args: { kind: 'file' as const, showEnvironment: false } }
