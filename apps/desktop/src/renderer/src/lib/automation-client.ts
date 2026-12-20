import type { Automation, CreateAutomationRequest, UpdateAutomationRequest } from '@superone/shared/agent-types'
import { parseRemoteProjectKey, remoteProjectKey } from '@superone/shared/remote-resource-key'
import { useAutomationComposerStore } from '@/stores/automation-composer'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'

const changedEvent = 'superone:project-automations-changed'
export function onProjectAutomationsChanged(listener: (projectPath: string) => void): () => void {
  const handler = (event: Event) => listener((event as CustomEvent<string>).detail)
  window.addEventListener(changedEvent, handler)
  return () => window.removeEventListener(changedEvent, handler)
}

async function targetFor(projectPath: string) {
  const remote = parseRemoteProjectKey(projectPath)
  const listed = useMultiHostSidebarStore.getState().environments.flatMap((bucket) => bucket.checkouts)
    .find((checkout) => checkout.pathKey === projectPath)
  if (listed) return { connectionId: remote?.connectionId ?? 'local', projectId: listed.projectId }
  if (!remote) return { connectionId: 'local', projectId: projectPath }
  const project = (await window.environment.listProjects(remote.connectionId)).find((entry) => entry.path === remote.path)
  if (!project) throw new Error('Project not found')
  return { connectionId: remote.connectionId, projectId: project.projectId }
}

function changed(projectPath: string) { window.dispatchEvent(new CustomEvent(changedEvent, { detail: projectPath })) }

export async function listAutomationsForConnection(connectionId: string): Promise<Automation[]> {
  if (connectionId === 'local') {
    const list = await window.app?.listAllAutomations?.().catch(() => [])
    return Array.isArray(list) ? list : []
  }

  const envApi = window.environment
  if (!envApi?.callAutomation) return []

  const listedRaw = envApi.listProjects
    ? await envApi.listProjects(connectionId).catch(() => [])
    : []
  const listedProjects = Array.isArray(listedRaw) ? listedRaw : []
  const fallbackCheckouts = useMultiHostSidebarStore.getState().environments
    .find((bucket) => bucket.connectionId === connectionId)?.checkouts ?? []

  const rawProjects = listedProjects.length > 0
    ? listedProjects.map((p) => ({ projectId: p.projectId, path: p.path }))
    : fallbackCheckouts.map((c) => ({ projectId: c.projectId, path: parseRemoteProjectKey(c.pathKey)?.path ?? c.pathKey }))

  const seenProjectIds = new Set<string>()
  const projects = rawProjects.filter((p) => {
    if (!p.projectId || seenProjectIds.has(p.projectId)) return false
    seenProjectIds.add(p.projectId)
    return true
  })

  const results = await Promise.all(
    projects.map(async (project) => {
      const res = await envApi.callAutomation(connectionId, 'automation.list', { projectId: project.projectId }).catch(() => null)
      if (!res?.automations) return []
      const projectPath = remoteProjectKey(connectionId, project.path)
      return res.automations.map((automation) => ({ ...automation, projectPath }))
    }),
  )
  return results.flat()
}

export async function listProjectAutomations(projectPath: string): Promise<Automation[]> {
  const { connectionId, projectId } = await targetFor(projectPath)
  const result = await window.environment.callAutomation(connectionId, 'automation.list', { projectId })
  return result.automations.map((automation) => ({ ...automation, projectPath }))
}

export async function createProjectAutomation(projectPath: string, data: CreateAutomationRequest): Promise<Automation> {
  const { connectionId, projectId } = await targetFor(projectPath)
  const { automation } = await window.environment.callAutomation(connectionId, 'automation.create', { projectId, ...data })
  changed(projectPath)
  return { ...automation, projectPath }
}

export async function updateProjectAutomation(projectPath: string, automationId: string, data: UpdateAutomationRequest): Promise<void> {
  const { connectionId, projectId } = await targetFor(projectPath)
  await window.environment.callAutomation(connectionId, 'automation.update', { projectId, automationId, ...data })
  changed(projectPath)
}

export async function deleteProjectAutomation(projectPath: string, automationId: string): Promise<void> {
  const { connectionId, projectId } = await targetFor(projectPath)
  await window.environment.callAutomation(connectionId, 'automation.delete', { projectId, automationId })
  const active = useAutomationComposerStore.getState().active
  if (active?.editAutomation?.id === automationId) {
    useAutomationComposerStore.getState().close()
  }
  changed(projectPath)
}

export async function runProjectAutomation(projectPath: string, automationId: string): Promise<void> {
  const { connectionId, projectId } = await targetFor(projectPath)
  await window.environment.callAutomation(connectionId, 'automation.runNow', { projectId, automationId })
  changed(projectPath)
}
