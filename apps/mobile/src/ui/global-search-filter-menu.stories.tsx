import { useState } from 'react'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { EnvironmentFilterValue, ProjectFilterValue } from '../global-search-state'
import type { MobileEnvironmentBucket } from '../multi-device-state'
import { MobileThemeProvider } from '../theme/context'
import { GlobalSearchFilterMenu } from './global-search-filter-menu'

type PreviewProps = { light?: boolean; empty?: boolean; longNames?: boolean; environments?: string[]; projects?: string[] }

function bucket(id: string, label: string, kind: MobileEnvironmentBucket['kind'], connection: MobileEnvironmentBucket['connection'], projects: string[]): MobileEnvironmentBucket {
  return {
    connectionId: id, environmentId: id, label, kind, connection, activePath: connection === 'connected' ? 'relay' : null,
    isLocalHost: kind === 'local', projectsStatus: 'ready',
    projects: projects.map((name) => ({
      project: { path: `/work/${name}`, name, projectId: `p-${name}` },
      key: `${id}:/work/${name}`, environmentId: id, connectionId: id, isLocalHost: kind === 'local',
    })),
  }
}

function toggle(list: readonly string[], item: string): string[] {
  return list.includes(item) ? list.filter((value) => value !== item) : [...list, item]
}

function sampleBuckets(longNames: boolean): MobileEnvironmentBucket[] {
  const long = 'a-very-long-project-name-that-needs-to-truncate-cleanly'
  return [
    bucket('env-local', longNames ? 'MacBook Pro of the design team (studio)' : 'Mac Studio', 'local', 'connected', longNames ? [long, 'app'] : ['app', 'web']),
    bucket('env-node', 'Linux Node', 'cli-node', 'connected', ['api']),
    bucket('env-off', 'Offline Box', 'cli-node', 'offline', []),
  ]
}

export function GlobalSearchFilterMenuPreview({ empty = false, longNames = false, environments = [], projects = [] }: PreviewProps) {
  const [environmentFilter, setEnvironmentFilter] = useState<EnvironmentFilterValue>(environments.length ? environments : 'all')
  const [projectFilter, setProjectFilter] = useState<ProjectFilterValue>(projects.length ? projects : 'default')
  return <GlobalSearchFilterMenu
    anchor={{ x: 320, y: 48, width: 40, height: 40 }}
    onDismiss={() => {}}
    buckets={empty ? [] : sampleBuckets(longNames)}
    environmentFilter={environmentFilter}
    projectFilter={projectFilter}
    currentProjectKey="env-local:/work/app"
    onToggleEnvironment={(id) => setEnvironmentFilter((value) => {
      const next = toggle(value === 'all' ? [] : value, id)
      return next.length ? next : 'all'
    })}
    onToggleProject={(key) => setProjectFilter((value) => {
      const next = toggle(Array.isArray(value) ? value : [], key)
      return next.length ? next : 'default'
    })}
    onClearEnvironment={() => setEnvironmentFilter('all')}
    onClearProject={() => setProjectFilter('default')}
  />
}

function Preview(props: PreviewProps) {
  return <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
    <MobileThemeProvider colorScheme={props.light ? 'light' : 'dark'} locale={props.light ? 'en' : 'zh'}>
      <GlobalSearchFilterMenuPreview {...props} />
    </MobileThemeProvider>
  </SafeAreaProvider>
}

export default { title: 'Mobile/GlobalSearchFilterMenu', component: GlobalSearchFilterMenu, render: Preview, excludeStories: ['GlobalSearchFilterMenuPreview'] }
export const Unfiltered = {}
export const EnvironmentSelected = { args: { environments: ['env-node'] } }
export const ProjectSelected = { args: { projects: ['env-local:/work/app'] } }
export const Empty = { args: { empty: true } }
export const LongNames = { args: { longNames: true, environments: ['env-local'] } }
export const Light = { args: { light: true, environments: ['env-local'] } }
