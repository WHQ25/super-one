import { View } from 'react-native'
import type { MobileEnvironmentBucket } from '../multi-device-state'
import type { WorkspaceActivity } from '../session-activity-state'
import { MobileThemeProvider } from '../theme/context'
import { WorkspaceListCache } from '../workspace-list-cache'
import { SessionActivityContext } from './use-session-activity'
import { WorkspaceEnvironmentSection } from './workspace-environment-section'
import { WorkspaceList } from './workspace-list'

function device(id: string, label: string, projects: number, extra: Partial<MobileEnvironmentBucket> = {}): MobileEnvironmentBucket {
  const isLocalHost = id === 'local'
  return {
    connectionId: id,
    environmentId: `env-${id}`,
    label,
    kind: isLocalHost ? 'local' : 'cli-node',
    connection: 'connected',
    activePath: isLocalHost ? null : 'lan',
    isLocalHost,
    projectsStatus: 'ready',
    projects: Array.from({ length: projects }, (_, index) => {
      const path = `/srv/${id}/project-${index + 1}`
      return {
        key: isLocalHost ? path : `remote:${id}:${path}`,
        environmentId: `env-${id}`,
        connectionId: id,
        isLocalHost,
        project: { path, name: index === 0 ? 'a-project-name-long-enough-to-truncate-on-a-narrow-phone' : `project-${index + 1}` },
      }
    }),
    ...extra,
  }
}

type FrameProps = {
  environments: MobileEnvironmentBucket[]
  colorScheme?: 'light' | 'dark'
  width?: number
  height?: number
  activity?: WorkspaceActivity
  collapsedEnvironmentIds?: string[]
}

function Frame({
  environments,
  colorScheme = 'light',
  width = 320,
  height = 640,
  activity = {},
  collapsedEnvironmentIds,
}: FrameProps) {
  const cache = new WorkspaceListCache()
  if (collapsedEnvironmentIds) cache.rememberFolds({ collapsedEnvironmentIds: new Set(collapsedEnvironmentIds) })
  return (
    <MobileThemeProvider colorScheme={colorScheme}>
      <SessionActivityContext.Provider value={activity}>
        <View style={{ width, height }}>
          <WorkspaceList client={null} projects={[]} activeProject={null} activeSessionId={null} sessions={[]}
            cache={cache} visible listRevision={0} environments={environments}
            onNewSession={() => {}} onOpenSession={() => {}} onPinSession={async () => true}
            onSettleSession={async () => true} onDeleteSession={async () => true} onSearch={() => {}} onAddProject={() => {}} />
        </View>
      </SessionActivityContext.Provider>
    </MobileThemeProvider>
  )
}

function dark<T extends { args: FrameProps }>(story: T) {
  return { ...story, args: { ...story.args, colorScheme: 'dark' as const } }
}

export default { title: 'Mobile/WorkspaceEnvironmentSection', component: WorkspaceEnvironmentSection, render: Frame }

/** Every device fits, so no list scrolls and the drawer owns the drag. */
export const DevicesFit = { args: { environments: [device('local', 'Studio', 3), device('build', 'Build server', 2)] } }
export const DevicesFitDark = dark(DevicesFit)
/** The long device takes the room the short one leaves and scrolls inside it. */
export const LongBesideShort = { args: { environments: [device('local', 'Studio', 2), device('build', 'Build server', 30)] } }
export const LongBesideShortDark = dark(LongBesideShort)
/** Both overflow, so they split the room evenly. */
export const EveryDeviceLong = { args: { environments: [device('local', 'Studio', 30), device('build', 'Build server', 30)] } }
/** Too many long devices for the pane: each keeps the 256pt cap and the drawer scrolls. */
export const MoreDevicesThanRoom = {
  args: { environments: [device('local', 'Studio', 30), device('build', 'Build server', 30), device('gpu', 'GPU box', 30), device('lab', 'Lab laptop', 30)] },
}
/** One device alone takes the whole pane. */
export const OnlyDeviceLong = { args: { environments: [device('build', 'Build server', 30)] } }
export const LoadingErrorAndEmpty = {
  args: {
    environments: [
      device('local', 'Studio', 0, { projectsStatus: 'loading' }),
      device('build', 'Build server', 0, { projectsStatus: 'error', projectsError: 'The project list could not be read.' }),
      device('gpu', 'GPU box', 0),
      device('lab', 'Lab laptop', 30),
    ],
  },
}
export const WithOfflineDevice = {
  args: { environments: [device('local', 'Studio', 30), device('gpu', 'GPU box', 0, { connection: 'offline', activePath: null, projectsStatus: 'idle' })] },
}
export const NarrowAndShort = { args: { environments: [device('local', 'Studio', 2), device('build', 'Build server', 30)], width: 260, height: 420 } }
export const CollapsedStatusDots = {
  args: {
    environments: [device('local', 'Studio', 2), device('build', 'Build server', 2), device('gpu', 'GPU box', 2)],
    collapsedEnvironmentIds: ['env-build', 'env-gpu'],
    activity: {
      'local-run': {
        sessionId: 'local-run',
        projectPath: '/srv/local/project-1',
        status: 'streaming',
        provider: 'claude' as const,
        pendingCount: 0,
        pendingReason: { en: null, zh: null },
      },
      'local-unread': {
        sessionId: 'local-unread',
        projectPath: '/srv/local/project-2',
        status: 'idle',
        provider: 'codex' as const,
        pendingCount: 0,
        isUnseen: true,
        pendingReason: { en: null, zh: null },
      },
      'build-run': {
        sessionId: 'build-run',
        projectPath: 'remote:build:/srv/build/project-1',
        status: 'streaming',
        provider: 'claude' as const,
        pendingCount: 0,
        pendingReason: { en: null, zh: null },
      },
      'gpu-unread': {
        sessionId: 'gpu-unread',
        projectPath: 'remote:gpu:/srv/gpu/project-1',
        status: 'idle',
        provider: 'codex' as const,
        pendingCount: 0,
        isUnseen: true,
        pendingReason: { en: null, zh: null },
      },
    },
  },
}
export const CollapsedStatusDotsDark = dark(CollapsedStatusDots)
