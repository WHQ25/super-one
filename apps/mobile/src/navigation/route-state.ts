export type MobileRoute =
  | 'pair'
  | 'chat'
  /** Global session search, opened from the workspace drawer. */
  | 'session-search'
  /** Pick which project the next session runs in. */
  | 'project-picker'
  /** Add a project to the host — the desktop Add Project flow. */
  | 'add-project'
  | 'terminal'
  | 'worktree'
  | 'branch'
  | 'workspace-device'
  /** The folders a session gets beyond its project root. */
  | 'add-dir'
  | 'settings'
  | 'files'
  /** A pending agents-collaboration request; leaving the page rejects it. */
  | 'collab-request'

/** Where the Files browser was entered from; it is reachable from both. */
export type FilesOrigin = 'settings' | 'session'

/**
 * Where the Add Project flow was opened from. The workspace drawer owns the
 * project list the way the desktop sidebar does, so opening Add Project from it
 * must not conjure the picker underneath — back closes the flow and returns to
 * the workspace, not to a list the user never asked for.
 */
export type AddProjectOrigin = 'workspace' | 'picker'

/**
 * Where Settings was opened from. App settings are device-local, so the device
 * list offers them before any connection; back must return there, not to a
 * chat that does not exist yet.
 */
export type SettingsOrigin = 'pair' | 'chat'

/** Preserve mounted scenes in the shared stack prefix when changing pages. */
export function reconcileRoutes(
  names: MobileRoute[],
  current: readonly { name: string; key: string }[],
): { name: MobileRoute; key?: string }[] {
  let sharedPrefix = true
  return names.map((name, index) => {
    const previous = current[index]
    sharedPrefix = sharedPrefix && previous?.name === name
    return sharedPrefix ? { name, key: previous.key } : { name }
  })
}

/**
 * The stack under a route. Projects and sessions are not screens: the workspace
 * drawer owns both lists, the way the desktop sidebar does, so chat sits
 * directly on the device list.
 */
export function routeHierarchy(
  route: MobileRoute,
  filesOrigin: FilesOrigin = 'settings',
  addProjectOrigin: AddProjectOrigin = 'workspace',
  settingsOrigin: SettingsOrigin = 'chat',
): MobileRoute[] {
  const root: MobileRoute[] = ['pair']
  if (route === 'pair') return root
  if (route === 'settings' && settingsOrigin === 'pair') return [...root, 'settings']
  root.push('chat')
  if (route === 'chat') return root
  if (route === 'session-search') return [...root, 'session-search']
  if (route === 'terminal') return [...root, 'terminal']
  if (route === 'worktree') return [...root, 'worktree']
  if (route === 'branch') return [...root, 'branch']
  if (route === 'workspace-device') return [...root, 'workspace-device']
  // Opened from the composer — the chip row or `/add-dir` — so back lands on
  // the chat that asked for it, never on a screen the user skipped past.
  if (route === 'add-dir') return [...root, 'add-dir']
  // Opened by the request itself, over the chat that received it.
  if (route === 'collab-request') return [...root, 'collab-request']
  if (route === 'project-picker') return [...root, 'project-picker']
  // Only the picker stacks Add Project on itself; from the workspace there is
  // nothing in between, so back leaves the flow outright.
  if (route === 'add-project') {
    return addProjectOrigin === 'picker'
      ? [...root, 'project-picker', 'add-project']
      : [...root, 'add-project']
  }
  // Opened from the session menu, Files is a peer of settings, not a child of it —
  // back has to land on the chat the user was reading, not on a screen they skipped.
  if (route === 'files' && filesOrigin === 'session') return [...root, 'files']
  root.push('settings')
  if (route === 'settings') return root
  return [...root, 'files']
}
