import { useCallback, useEffect, useMemo, useState } from 'react'
import type { RelayClient } from '@superone/relay-client'
import type { ClonedProject } from '@superone/shared/environment/events'
import { prefetchEnvironmentHarnessOptions } from '../environment-harness-options'
import type {
  GlobalSearchBotInput,
  GlobalSearchFileItem,
  GlobalSearchInitialScope,
  GlobalSearchSettingId,
} from '../global-search-state'
import {
  canLoadBucketProjects,
  environmentProjectKey,
  findProjectByKey,
  parseEnvironmentProjectKey,
  type MobileEnvironmentBucket,
  type MobileEnvironmentProject,
} from '../multi-device-state'
import type { ProjectPickerSelection } from '../project-picker-state'
import type { Project } from '../project-types'
import type { WorkspaceActivity } from '../session-activity-state'
import type { SessionListRow } from '../session-list-state'
import { inputPathsFromActivity, type SidebarFocus } from '../sidebar-focus-state'
import { runUiAction } from '../ui-action'
import type { MenuAnchor, SessionMetaEnvironment } from '../ui/session-meta-row'
import { buildGitClonePayload } from '../workspace-device-state'
import {
  deriveActiveEnvironmentBucket,
  resolveEnvironmentProjectTarget,
} from './multi-device-action-helpers'
import type { MultiDeviceEnvironmentsState } from './use-multi-device-environments'
import { openBotHome, readBots } from './workspace-bots'

export type WorkspaceDevicePresentation = 'popover' | 'screen'

export function resolveWorkspaceDevicePresentation(sidebarVisible: boolean): WorkspaceDevicePresentation {
  return sidebarVisible ? 'popover' : 'screen'
}

export interface UseMobileMultiDeviceActionsOptions {
  client: RelayClient | null
  connected: boolean
  screen: string
  sidebarVisible?: boolean
  project: Project | null
  routedEnvironmentId: string | null
  multiDevice: MultiDeviceEnvironmentsState
  activitySessions: WorkspaceActivity
  setStatus: (message: string) => void
  onOpenSearchScreen: () => void
  onOpenSettings: () => void
  onOpenProjectPicker: () => void
  onOpenAddProject: () => void
  onOpenWorkspaceDeviceScreen: () => void
  onCloseWorkspaceDeviceScreen: () => void
  onChooseProject: (target: Project) => void
  onStartNewSession: (target: Project) => Promise<void>
  onOpenSession: (row: SessionListRow, target: Project) => Promise<void>
  onPinSession: (target: Project, row: SessionListRow, pinned: boolean) => Promise<boolean>
  onSettleSession: (target: Project, row: SessionListRow, settled: boolean) => Promise<boolean>
  onDeleteSession: (target: Project, row: SessionListRow) => Promise<boolean>
  onPreviewFile: (path: string, line?: number, projectPathOverride?: string) => void
  onOpenDirectory: (dirPath: string, targetProject: Project, isRemote: boolean) => void
  onLoadShellDetails: () => void
}

export function useMobileMultiDeviceActions({
  client,
  connected,
  screen,
  sidebarVisible: sidebarVisibleProp,
  project,
  routedEnvironmentId,
  multiDevice,
  activitySessions,
  setStatus,
  onOpenSearchScreen,
  onOpenSettings,
  onOpenProjectPicker,
  onOpenAddProject,
  onOpenWorkspaceDeviceScreen,
  onCloseWorkspaceDeviceScreen,
  onChooseProject,
  onStartNewSession,
  onOpenSession,
  onPinSession,
  onSettleSession,
  onDeleteSession,
  onPreviewFile,
  onOpenDirectory,
  onLoadShellDetails,
}: UseMobileMultiDeviceActionsOptions) {
  const [focusTarget, setFocusTarget] = useState<SidebarFocus | null>(null)
  const [searchInitialScope, setSearchInitialScope] = useState<GlobalSearchInitialScope | undefined>(undefined)
  const [workspaceDevicePopoverOpen, setWorkspaceDevicePopoverOpen] = useState(false)
  const [workspaceDeviceAnchor, setWorkspaceDeviceAnchor] = useState<MenuAnchor | null>(null)
  const [deviceMenuAnchor, setDeviceMenuAnchor] = useState<MenuAnchor | null>(null)
  const [projectPickerEnvFilter, setProjectPickerEnvFilter] = useState<string | null>(null)
  const [addProjectEnvId, setAddProjectEnvId] = useState<string | null>(null)
  const [searchBots, setSearchBots] = useState<GlobalSearchBotInput[]>([])

  const sidebarVisible = Boolean(sidebarVisibleProp)
  const [seenConnected, setSeenConnected] = useState(connected)
  if (seenConnected !== connected) {
    setSeenConnected(connected)
    if (!connected) {
      setFocusTarget(null)
      setWorkspaceDevicePopoverOpen(false)
      setWorkspaceDeviceAnchor(null)
      setDeviceMenuAnchor(null)
      setProjectPickerEnvFilter(null)
      setAddProjectEnvId(null)
      setSearchBots([])
    }
  }
  if (!sidebarVisible && workspaceDevicePopoverOpen) {
    setWorkspaceDevicePopoverOpen(false)
    setWorkspaceDeviceAnchor(null)
  }

  useEffect(() => {
    if (sidebarVisible && screen === 'workspace-device') onCloseWorkspaceDeviceScreen()
  }, [onCloseWorkspaceDeviceScreen, screen, sidebarVisible])

  useEffect(() => {
    if (screen !== 'session-search' || !client || !connected) return
    let active = true
    void readBots(client)
      .then((rows) => {
        if (!active) return
        setSearchBots(rows.map((bot) => ({
          id: bot.id,
          name: bot.name,
          emoji: bot.emoji,
          isMain: bot.isMain,
        })))
      })
      .catch(() => {
        if (active) setSearchBots([])
      })
    return () => { active = false }
  }, [screen, client, connected])

  const activeEnvironment = useMemo(
    () => deriveActiveEnvironmentBucket(
      multiDevice.buckets,
      project?.path,
      multiDevice.activeEnvironmentId,
      routedEnvironmentId,
    ),
    [
      multiDevice.buckets,
      project?.path,
      multiDevice.activeEnvironmentId,
      routedEnvironmentId,
    ],
  )

  const currentProjectKey = useMemo(() => {
    if (!project) return null
    if (!activeEnvironment) return project.path
    const parsed = parseEnvironmentProjectKey(project.path)
    return environmentProjectKey(activeEnvironment.connectionId, parsed.path, activeEnvironment.isLocalHost)
  }, [project, activeEnvironment])

  const currentEnvironmentProject = useMemo<MobileEnvironmentProject | null>(
    () => findProjectByKey(multiDevice.buckets, currentProjectKey) ?? null,
    [multiDevice.buckets, currentProjectKey],
  )

  const headerEnvironment: SessionMetaEnvironment | null = activeEnvironment

  const inputPathSet = useMemo(
    () => inputPathsFromActivity(activitySessions),
    [activitySessions],
  )

  const openSearchWithScope = useCallback((scope?: GlobalSearchInitialScope) => {
    setSearchInitialScope(scope)
    onOpenSearchScreen()
  }, [onOpenSearchScreen])

  const onSearchEnvironment = useCallback((environment: MobileEnvironmentBucket) => {
    openSearchWithScope({
      scope: 'all',
      environmentId: [environment.environmentId],
      projectPath: 'all',
    })
  }, [openSearchWithScope])

  const onSearchProject = useCallback((targetProject: Project, environmentId?: string | null) => {
    const resolved = resolveEnvironmentProjectTarget(multiDevice.buckets, targetProject, environmentId)
    openSearchWithScope({
      scope: 'all',
      environmentId: resolved.environmentId ? [resolved.environmentId] : 'all',
      projectPath: [resolved.project.path],
    })
  }, [multiDevice.buckets, openSearchWithScope])

  const onDismissWorkspaceDevicePopover = useCallback(() => {
    setWorkspaceDevicePopoverOpen(false)
    setWorkspaceDeviceAnchor(null)
  }, [])

  // Both device pickers switch devices. Their harnesses come from the
  // desktop's environment list, read again here so a harness a node gained
  // since connect is offered; a node the list does not describe is asked.
  const { refreshHarnessOptions } = multiDevice
  const prefetchDeviceHarnesses = useCallback(() => {
    void refreshHarnessOptions()
    if (client) prefetchEnvironmentHarnessOptions(client, multiDevice.buckets.filter((bucket) => !bucket.muted && canLoadBucketProjects(bucket)))
  }, [client, multiDevice.buckets, refreshHarnessOptions])

  const onOpenWorkspaceDevice = useCallback((anchor?: MenuAnchor | null) => {
    onLoadShellDetails()
    prefetchDeviceHarnesses()
    if (resolveWorkspaceDevicePresentation(sidebarVisible) === 'popover') {
      setWorkspaceDeviceAnchor(anchor ?? null)
      setWorkspaceDevicePopoverOpen(true)
      return
    }
    setWorkspaceDevicePopoverOpen(false)
    setWorkspaceDeviceAnchor(null)
    onOpenWorkspaceDeviceScreen()
  }, [onLoadShellDetails, onOpenWorkspaceDeviceScreen, prefetchDeviceHarnesses, sidebarVisible])

  /** The new-session device chip; an unmeasured chip still opens the menu, at the top. */
  const onOpenDeviceMenu = useCallback((anchor?: MenuAnchor | null) => {
    prefetchDeviceHarnesses()
    setDeviceMenuAnchor(anchor ?? { x: 0, y: 0, width: 0, height: 0 })
  }, [prefetchDeviceHarnesses])
  const onDismissDeviceMenu = useCallback(() => setDeviceMenuAnchor(null), [])

  const onSelectEnvironmentCheckout = useCallback((
    bucket: MobileEnvironmentBucket,
    matchedProject: MobileEnvironmentProject,
  ) => {
    multiDevice.setActiveEnvironmentId(bucket.environmentId)
    setWorkspaceDevicePopoverOpen(false)
    setWorkspaceDeviceAnchor(null)
    onChooseProject({ path: matchedProject.key, name: matchedProject.project.name })
  }, [multiDevice, onChooseProject])

  const onCloneToEnvironment = useCallback(async (
    bucket: MobileEnvironmentBucket,
    originUrl: string,
  ) => {
    if (!client) throw new Error('Not connected')
    const cloned = await client.rpc<ClonedProject>(
      'git.clone',
      buildGitClonePayload(originUrl, project?.name),
      { environmentId: bucket.environmentId, timeoutMs: 60_000 },
    )
    await multiDevice.refreshEnvironment(bucket.environmentId)
    const key = environmentProjectKey(bucket.connectionId, cloned.path, bucket.isLocalHost)
    multiDevice.setActiveEnvironmentId(bucket.environmentId)
    setWorkspaceDevicePopoverOpen(false)
    setWorkspaceDeviceAnchor(null)
    onChooseProject({ path: key, name: cloned.name || project?.name || cloned.path })
  }, [client, multiDevice, onChooseProject, project?.name])

  const onBrowseEnvironmentProjects = useCallback((bucket: MobileEnvironmentBucket) => {
    setWorkspaceDevicePopoverOpen(false)
    setWorkspaceDeviceAnchor(null)
    setProjectPickerEnvFilter(bucket.environmentId)
    onOpenProjectPicker()
  }, [onOpenProjectPicker])

  const onSelectEnvironmentProject = useCallback((selection: ProjectPickerSelection) => {
    setProjectPickerEnvFilter(null)
    multiDevice.setActiveEnvironmentId(selection.environmentId)
    onChooseProject({ path: selection.key, name: selection.project.name })
  }, [multiDevice, onChooseProject])

  const onNewSessionOnEnvironment = useCallback((environment: MobileEnvironmentBucket) => {
    multiDevice.setActiveEnvironmentId(environment.environmentId)
    const first = environment.projects[0]
    if (!first) {
      setProjectPickerEnvFilter(environment.environmentId)
      onOpenProjectPicker()
      return
    }
    runUiAction(
      () => onStartNewSession({ path: first.key, name: first.project.name }),
      setStatus,
      'failed to open project',
    )
  }, [multiDevice, onOpenProjectPicker, onStartNewSession, setStatus])

  const onNewSessionInEnvironment = useCallback((targetProject: Project, environmentId?: string | null) => {
    const resolved = resolveEnvironmentProjectTarget(multiDevice.buckets, targetProject, environmentId)
    if (resolved.environmentId) multiDevice.setActiveEnvironmentId(resolved.environmentId)
    runUiAction(
      () => onStartNewSession(resolved.project),
      setStatus,
      'failed to open project',
    )
  }, [multiDevice, onStartNewSession, setStatus])

  const onOpenSessionInEnvironment = useCallback((
    targetProject: Project,
    row: SessionListRow,
    environmentId?: string | null,
  ) => {
    const resolved = resolveEnvironmentProjectTarget(multiDevice.buckets, targetProject, environmentId)
    if (resolved.environmentId) multiDevice.setActiveEnvironmentId(resolved.environmentId)
    runUiAction(
      () => onOpenSession(row, resolved.project),
      setStatus,
      'failed to open session',
    )
  }, [multiDevice, onOpenSession, setStatus])

  const onPinSessionInEnvironment = useCallback((
    targetProject: Project,
    row: SessionListRow,
    pinned: boolean,
    environmentId?: string | null,
  ) => {
    const resolved = resolveEnvironmentProjectTarget(multiDevice.buckets, targetProject, environmentId)
    return onPinSession(resolved.project, row, pinned)
  }, [multiDevice.buckets, onPinSession])

  const onSettleSessionInEnvironment = useCallback((
    targetProject: Project,
    row: SessionListRow,
    settled: boolean,
    environmentId?: string | null,
  ) => {
    const resolved = resolveEnvironmentProjectTarget(multiDevice.buckets, targetProject, environmentId)
    return onSettleSession(resolved.project, row, settled)
  }, [multiDevice.buckets, onSettleSession])

  const onDeleteSessionInEnvironment = useCallback((
    targetProject: Project,
    row: SessionListRow,
    environmentId?: string | null,
  ) => {
    const resolved = resolveEnvironmentProjectTarget(multiDevice.buckets, targetProject, environmentId)
    return onDeleteSession(resolved.project, row)
  }, [multiDevice.buckets, onDeleteSession])

  const onAddProjectForEnvironment = useCallback((environmentId: string) => {
    setAddProjectEnvId(environmentId)
    onOpenAddProject()
  }, [onOpenAddProject])

  const onSearchSelectSession = useCallback((
    row: SessionListRow,
    environmentId: string,
  ) => {
    const projectPath = row.projectPath ?? project?.path ?? ''
    if (!projectPath) return
    const targetProject: Project = {
      path: projectPath,
      name: row.projectName || projectPath.split('/').pop() || projectPath,
    }
    onOpenSessionInEnvironment(targetProject, row, environmentId)
  }, [onOpenSessionInEnvironment, project?.path])

  const onSearchSelectFile = useCallback((
    file: GlobalSearchFileItem,
    environmentId: string,
  ) => {
    const parsed = parseEnvironmentProjectKey(file.projectKey)
    const target = resolveEnvironmentProjectTarget(
      multiDevice.buckets,
      { path: parsed.path, name: file.projectName },
      environmentId,
    )
    if (target.environmentId) multiDevice.setActiveEnvironmentId(target.environmentId)
    const fullPath = file.path.startsWith('/')
      ? file.path
      : `${file.projectPath.replace(/\/+$/, '')}/${file.path}`
    if (file.isDirectory) {
      onOpenDirectory(fullPath, target.project, target.isRemote)
      return
    }
    onPreviewFile(fullPath, file.line, target.project.path)
  }, [multiDevice, onOpenDirectory, onPreviewFile])

  const onSearchSelectSetting = useCallback((_settingId: GlobalSearchSettingId) => {
    onOpenSettings()
  }, [onOpenSettings])

  const onSearchSelectBot = useCallback((botId: string) => {
    if (!client) return
    const bot = searchBots.find((item) => item.id === botId)
    runUiAction(async () => {
      const home = await openBotHome(client, botId)
      await onOpenSession(
        { sessionId: home.sessionId, title: bot?.name ?? 'Bot' },
        { path: home.projectPath, name: bot?.name ?? home.projectPath },
      )
    }, setStatus, 'Could not open the bot')
  }, [client, onOpenSession, setStatus, searchBots])

  return {
    focusTarget,
    setFocusTarget,
    searchInitialScope,
    setSearchInitialScope,
    workspaceDevicePopoverOpen,
    workspaceDeviceAnchor,
    onDismissWorkspaceDevicePopover,
    projectPickerEnvFilter,
    setProjectPickerEnvFilter,
    addProjectEnvId,
    setAddProjectEnvId,
    searchBots,
    activeEnvironment,
    currentProjectKey,
    currentEnvironmentProject,
    headerEnvironment,
    inputPathSet,
    openSearchWithScope,
    onSearchEnvironment,
    onSearchProject,
    onOpenWorkspaceDevice,
    deviceMenuAnchor,
    onOpenDeviceMenu,
    onDismissDeviceMenu,
    onSelectEnvironmentCheckout,
    onCloneToEnvironment,
    onBrowseEnvironmentProjects,
    onSelectEnvironmentProject,
    onNewSessionOnEnvironment,
    onNewSessionInEnvironment,
    onOpenSessionInEnvironment,
    onPinSessionInEnvironment,
    onSettleSessionInEnvironment,
    onDeleteSessionInEnvironment,
    onAddProjectForEnvironment,
    onSearchSelectSession,
    onSearchSelectFile,
    onSearchSelectSetting,
    onSearchSelectBot,
  }
}
