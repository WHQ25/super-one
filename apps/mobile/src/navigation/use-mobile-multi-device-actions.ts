import { useCallback, useEffect, useMemo, useState } from 'react'
import type { RelayClient } from '@superone/relay-client'
import type { ClonedProject } from '@superone/shared/environment/events'
import type {
  GlobalSearchBotInput,
  GlobalSearchFileItem,
  GlobalSearchInitialScope,
  GlobalSearchSettingId,
} from '../global-search-state'
import {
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

export function useMobileMultiDeviceActions(opts: UseMobileMultiDeviceActionsOptions) {
  const [focusTarget, setFocusTarget] = useState<SidebarFocus | null>(null)
  const [searchInitialScope, setSearchInitialScope] = useState<GlobalSearchInitialScope | undefined>(undefined)
  const [workspaceDevicePopoverOpen, setWorkspaceDevicePopoverOpen] = useState(false)
  const [workspaceDeviceAnchor, setWorkspaceDeviceAnchor] = useState<MenuAnchor | null>(null)
  const [projectPickerEnvFilter, setProjectPickerEnvFilter] = useState<string | null>(null)
  const [addProjectEnvId, setAddProjectEnvId] = useState<string | null>(null)
  const [searchBots, setSearchBots] = useState<GlobalSearchBotInput[]>([])

  const sidebarVisible = Boolean(opts.sidebarVisible)

  useEffect(() => {
    if (opts.connected) return
    setFocusTarget(null)
    setWorkspaceDevicePopoverOpen(false)
    setWorkspaceDeviceAnchor(null)
    setProjectPickerEnvFilter(null)
    setAddProjectEnvId(null)
    setSearchBots([])
  }, [opts.connected])

  useEffect(() => {
    if (!sidebarVisible && workspaceDevicePopoverOpen) {
      setWorkspaceDevicePopoverOpen(false)
      setWorkspaceDeviceAnchor(null)
    }
    if (sidebarVisible && opts.screen === 'workspace-device') {
      opts.onCloseWorkspaceDeviceScreen()
    }
  }, [opts.onCloseWorkspaceDeviceScreen, opts.screen, sidebarVisible, workspaceDevicePopoverOpen])

  useEffect(() => {
    if (opts.screen !== 'session-search' || !opts.client || !opts.connected) return
    let active = true
    void readBots(opts.client)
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
  }, [opts.screen, opts.client, opts.connected])

  const activeEnvironment = useMemo(
    () => deriveActiveEnvironmentBucket(
      opts.multiDevice.buckets,
      opts.project?.path,
      opts.multiDevice.activeEnvironmentId,
      opts.routedEnvironmentId,
    ),
    [
      opts.multiDevice.buckets,
      opts.project?.path,
      opts.multiDevice.activeEnvironmentId,
      opts.routedEnvironmentId,
    ],
  )

  const currentProjectKey = useMemo(() => {
    if (!opts.project) return null
    if (!activeEnvironment) return opts.project.path
    const parsed = parseEnvironmentProjectKey(opts.project.path)
    return environmentProjectKey(activeEnvironment.connectionId, parsed.path, activeEnvironment.isLocalHost)
  }, [opts.project, activeEnvironment])

  const currentEnvironmentProject = useMemo<MobileEnvironmentProject | null>(
    () => findProjectByKey(opts.multiDevice.buckets, currentProjectKey) ?? null,
    [opts.multiDevice.buckets, currentProjectKey],
  )

  const headerEnvironment: SessionMetaEnvironment | null = activeEnvironment

  const inputPathSet = useMemo(
    () => inputPathsFromActivity(opts.activitySessions),
    [opts.activitySessions],
  )

  const openSearchWithScope = useCallback((scope?: GlobalSearchInitialScope) => {
    setSearchInitialScope(scope)
    opts.onOpenSearchScreen()
  }, [opts.onOpenSearchScreen])

  const onSearchEnvironment = useCallback((environment: MobileEnvironmentBucket) => {
    openSearchWithScope({
      scope: 'all',
      environmentId: [environment.environmentId],
      projectPath: 'all',
    })
  }, [openSearchWithScope])

  const onSearchProject = useCallback((targetProject: Project, environmentId?: string | null) => {
    const resolved = resolveEnvironmentProjectTarget(opts.multiDevice.buckets, targetProject, environmentId)
    openSearchWithScope({
      scope: 'all',
      environmentId: resolved.environmentId ? [resolved.environmentId] : 'all',
      projectPath: [resolved.project.path],
    })
  }, [opts.multiDevice.buckets, openSearchWithScope])

  const onDismissWorkspaceDevicePopover = useCallback(() => {
    setWorkspaceDevicePopoverOpen(false)
    setWorkspaceDeviceAnchor(null)
  }, [])

  const onOpenWorkspaceDevice = useCallback((anchor?: MenuAnchor | null) => {
    opts.onLoadShellDetails()
    if (resolveWorkspaceDevicePresentation(sidebarVisible) === 'popover') {
      setWorkspaceDeviceAnchor(anchor ?? null)
      setWorkspaceDevicePopoverOpen(true)
      return
    }
    setWorkspaceDevicePopoverOpen(false)
    setWorkspaceDeviceAnchor(null)
    opts.onOpenWorkspaceDeviceScreen()
  }, [opts.onLoadShellDetails, opts.onOpenWorkspaceDeviceScreen, sidebarVisible])

  const onSelectEnvironmentCheckout = useCallback((
    bucket: MobileEnvironmentBucket,
    matchedProject: MobileEnvironmentProject,
  ) => {
    opts.multiDevice.setActiveEnvironmentId(bucket.environmentId)
    setWorkspaceDevicePopoverOpen(false)
    setWorkspaceDeviceAnchor(null)
    opts.onChooseProject({ path: matchedProject.key, name: matchedProject.project.name })
  }, [opts.multiDevice, opts.onChooseProject])

  const onCloneToEnvironment = useCallback(async (
    bucket: MobileEnvironmentBucket,
    originUrl: string,
  ) => {
    const client = opts.client
    if (!client) throw new Error('Not connected')
    const cloned = await client.rpc<ClonedProject>(
      'git.clone',
      buildGitClonePayload(originUrl, opts.project?.name),
      { environmentId: bucket.environmentId, timeoutMs: 60_000 },
    )
    await opts.multiDevice.refreshEnvironment(bucket.environmentId)
    const key = environmentProjectKey(bucket.connectionId, cloned.path, bucket.isLocalHost)
    opts.multiDevice.setActiveEnvironmentId(bucket.environmentId)
    setWorkspaceDevicePopoverOpen(false)
    setWorkspaceDeviceAnchor(null)
    opts.onChooseProject({ path: key, name: cloned.name || opts.project?.name || cloned.path })
  }, [opts.client, opts.multiDevice, opts.onChooseProject, opts.project?.name])

  const onBrowseEnvironmentProjects = useCallback((bucket: MobileEnvironmentBucket) => {
    setWorkspaceDevicePopoverOpen(false)
    setWorkspaceDeviceAnchor(null)
    setProjectPickerEnvFilter(bucket.environmentId)
    opts.onOpenProjectPicker()
  }, [opts.onOpenProjectPicker])

  const onSelectEnvironmentProject = useCallback((selection: ProjectPickerSelection) => {
    setProjectPickerEnvFilter(null)
    opts.multiDevice.setActiveEnvironmentId(selection.environmentId)
    opts.onChooseProject({ path: selection.key, name: selection.project.name })
  }, [opts.multiDevice, opts.onChooseProject])

  const onNewSessionOnEnvironment = useCallback((environment: MobileEnvironmentBucket) => {
    opts.multiDevice.setActiveEnvironmentId(environment.environmentId)
    const first = environment.projects[0]
    if (!first) {
      setProjectPickerEnvFilter(environment.environmentId)
      opts.onOpenProjectPicker()
      return
    }
    runUiAction(
      () => opts.onStartNewSession({ path: first.key, name: first.project.name }),
      opts.setStatus,
      'failed to open project',
    )
  }, [opts.multiDevice, opts.onOpenProjectPicker, opts.onStartNewSession, opts.setStatus])

  const onNewSessionInEnvironment = useCallback((targetProject: Project, environmentId?: string | null) => {
    const resolved = resolveEnvironmentProjectTarget(opts.multiDevice.buckets, targetProject, environmentId)
    if (resolved.environmentId) opts.multiDevice.setActiveEnvironmentId(resolved.environmentId)
    runUiAction(
      () => opts.onStartNewSession(resolved.project),
      opts.setStatus,
      'failed to open project',
    )
  }, [opts.multiDevice, opts.onStartNewSession, opts.setStatus])

  const onOpenSessionInEnvironment = useCallback((
    targetProject: Project,
    row: SessionListRow,
    environmentId?: string | null,
  ) => {
    const resolved = resolveEnvironmentProjectTarget(opts.multiDevice.buckets, targetProject, environmentId)
    if (resolved.environmentId) opts.multiDevice.setActiveEnvironmentId(resolved.environmentId)
    runUiAction(
      () => opts.onOpenSession(row, resolved.project),
      opts.setStatus,
      'failed to open session',
    )
  }, [opts.multiDevice, opts.onOpenSession, opts.setStatus])

  const onPinSessionInEnvironment = useCallback((
    targetProject: Project,
    row: SessionListRow,
    pinned: boolean,
    environmentId?: string | null,
  ) => {
    const resolved = resolveEnvironmentProjectTarget(opts.multiDevice.buckets, targetProject, environmentId)
    return opts.onPinSession(resolved.project, row, pinned)
  }, [opts.multiDevice.buckets, opts.onPinSession])

  const onSettleSessionInEnvironment = useCallback((
    targetProject: Project,
    row: SessionListRow,
    settled: boolean,
    environmentId?: string | null,
  ) => {
    const resolved = resolveEnvironmentProjectTarget(opts.multiDevice.buckets, targetProject, environmentId)
    return opts.onSettleSession(resolved.project, row, settled)
  }, [opts.multiDevice.buckets, opts.onSettleSession])

  const onDeleteSessionInEnvironment = useCallback((
    targetProject: Project,
    row: SessionListRow,
    environmentId?: string | null,
  ) => {
    const resolved = resolveEnvironmentProjectTarget(opts.multiDevice.buckets, targetProject, environmentId)
    return opts.onDeleteSession(resolved.project, row)
  }, [opts.multiDevice.buckets, opts.onDeleteSession])

  const onAddProjectForEnvironment = useCallback((environmentId: string) => {
    setAddProjectEnvId(environmentId)
    opts.onOpenAddProject()
  }, [opts.onOpenAddProject])

  const onSearchSelectSession = useCallback((
    row: SessionListRow,
    environmentId: string,
  ) => {
    const projectPath = row.projectPath ?? opts.project?.path ?? ''
    if (!projectPath) return
    const targetProject: Project = {
      path: projectPath,
      name: row.projectName || projectPath.split('/').pop() || projectPath,
    }
    onOpenSessionInEnvironment(targetProject, row, environmentId)
  }, [onOpenSessionInEnvironment, opts.project?.path])

  const onSearchSelectFile = useCallback((
    file: GlobalSearchFileItem,
    environmentId: string,
  ) => {
    const parsed = parseEnvironmentProjectKey(file.projectKey)
    const target = resolveEnvironmentProjectTarget(
      opts.multiDevice.buckets,
      { path: parsed.path, name: file.projectName },
      environmentId,
    )
    if (target.environmentId) opts.multiDevice.setActiveEnvironmentId(target.environmentId)
    const fullPath = file.path.startsWith('/')
      ? file.path
      : `${file.projectPath.replace(/\/+$/, '')}/${file.path}`
    if (file.isDirectory) {
      opts.onOpenDirectory(fullPath, target.project, target.isRemote)
      return
    }
    opts.onPreviewFile(fullPath, file.line, target.project.path)
  }, [opts.multiDevice, opts.onOpenDirectory, opts.onPreviewFile])

  const onSearchSelectSetting = useCallback((_settingId: GlobalSearchSettingId) => {
    opts.onOpenSettings()
  }, [opts.onOpenSettings])

  const onSearchSelectBot = useCallback((botId: string) => {
    const client = opts.client
    if (!client) return
    const bot = searchBots.find((item) => item.id === botId)
    runUiAction(async () => {
      const home = await openBotHome(client, botId)
      await opts.onOpenSession(
        { sessionId: home.sessionId, title: bot?.name ?? 'Bot' },
        { path: home.projectPath, name: bot?.name ?? home.projectPath },
      )
    }, opts.setStatus, 'Could not open the bot')
  }, [opts.client, opts.onOpenSession, opts.setStatus, searchBots])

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
