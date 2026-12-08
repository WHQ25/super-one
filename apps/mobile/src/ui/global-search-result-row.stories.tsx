import { View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { GlobalSearchSessionTitleItem } from '../global-search-state'
import { MobileThemeProvider } from '../theme/context'
import { GlobalSearchResultRow } from './global-search-result-row'

type PreviewProps = { query?: string; tags?: string[]; showEnvironment?: boolean; light?: boolean; width?: number; longNames?: boolean }

export function sessionItem({ tags = [], longNames = false }: Pick<PreviewProps, 'tags' | 'longNames'>): GlobalSearchSessionTitleItem {
  const title = longNames ? 'Refactor the relay pairing flow so reconnects keep the same device identity' : 'Refactor relay pairing'
  const folderName = longNames ? 'a-very-long-project-name-that-needs-to-truncate' : 'super-one'
  return {
    kind: 'session-title', key: 'st-1', sessionId: 's1', title, folderPath: '/work/super-one', folderName,
    environmentId: 'env-node', connectionId: 'conn-node', environmentLabel: longNames ? 'Linux build node in the lab' : 'Linux Node',
    environmentKind: 'cli-node', environmentActivePath: 'relay',
    row: { sessionId: 's1', title, projectPath: '/work/super-one', projectName: folderName, tags },
  }
}

export function GlobalSearchResultRowPreview({ query = 'relay', tags = [], showEnvironment = true, width = 360, longNames = false }: PreviewProps) {
  return <View style={{ width, maxWidth: '100%' }}>
    <GlobalSearchResultRow item={sessionItem({ tags, longNames })} highlightQuery={query} showEnvironment={showEnvironment} onSelect={() => {}} />
  </View>
}

function Preview(props: PreviewProps) {
  return <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
    <MobileThemeProvider colorScheme={props.light ? 'light' : 'dark'} locale={props.light ? 'en' : 'zh'}>
      <GlobalSearchResultRowPreview {...props} />
    </MobileThemeProvider>
  </SafeAreaProvider>
}

export default { title: 'Mobile/GlobalSearchResultRow', component: GlobalSearchResultRow, render: Preview, excludeStories: ['GlobalSearchResultRowPreview', 'sessionItem'] }
export const TitleMatch = {}
export const WithTags = { args: { tags: ['mobile', 'search', 'ui'] } }
export const TagPrefixHit = { args: { query: 'mob', tags: ['search', 'mobile', 'ui'] } }
export const ExactRefTag = { args: { query: '#426', tags: ['mobile', 'search', 'pr-426'] } }
export const TagOverflow = { args: { query: 'pairing', tags: ['mesh', 'relay', 'mobile', 'pairing', 'issue-12'] } }
export const SingleEnvironment = { args: { showEnvironment: false, tags: ['mobile'] } }
export const NarrowLongNames = { args: { width: 280, longNames: true, query: 'mob', tags: ['mobile', 'a-rather-long-tag-name', 'ui'] } }
export const Light = { args: { light: true, query: 'mob', tags: ['mobile', 'search'] } }
