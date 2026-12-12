/**
 * Contract: environment IPC channel strings used by Main handlers match
 * AgentIpcChannels and preload environmentAPI invoke targets.
 */
import { describe, expect, it } from 'vitest'
import { AgentIpcChannels } from '@superone/shared/agent-types'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// apps/desktop/src/main/environment → apps/desktop
const ROOT = join(import.meta.dirname, '../../..')

describe('environment preload ↔ Main IPC contract', () => {
  it('defines stable environment channel constants', () => {
    expect(AgentIpcChannels.ENVIRONMENT_LIST).toBe('environment:list')
    expect(AgentIpcChannels.ENVIRONMENT_GET_LOCAL_ID).toBe('environment:getLocalId')
    expect(AgentIpcChannels.ENVIRONMENT_WORKSPACE_LIST_DIR).toBe('environment:workspaceListDir')
    expect(AgentIpcChannels.ENVIRONMENT_WORKSPACE_READ_FILE).toBe('environment:workspaceReadFile')
    expect(AgentIpcChannels.ENVIRONMENT_PAIR_REMOTE).toBe('environment:pairRemote')
    expect(AgentIpcChannels.ENVIRONMENT_CONNECT_FAILOVER).toBe('environment:connectWithFailover')
    expect(AgentIpcChannels.ENVIRONMENT_LOCAL_LAB_STATUS).toBe('environment:localLabStatus')
    expect(AgentIpcChannels.ENVIRONMENT_PAIR_LOCAL_LAB).toBe('environment:pairLocalLab')
  })

  it('defines the environment management channels used by the Settings page', () => {
    expect(AgentIpcChannels.ENVIRONMENT_LIST_ITEMS).toBe('environment:listItems')
    expect(AgentIpcChannels.ENVIRONMENT_ADD_OVER_SSH).toBe('environment:addOverSsh')
    expect(AgentIpcChannels.ENVIRONMENT_LIST_SSH_CONFIG_HOSTS).toBe(
      'environment:listSshConfigHosts',
    )
    expect(AgentIpcChannels.ENVIRONMENT_LIST_PROJECTS).toBe('environment:listProjects')
    expect(AgentIpcChannels.ENVIRONMENT_OPEN_PROJECT).toBe('environment:openProject')
    expect(AgentIpcChannels.ENVIRONMENT_REMOVE_PROJECT).toBe('environment:removeProject')
    expect(AgentIpcChannels.ENVIRONMENT_LIST_SESSIONS).toBe('environment:listSessions')
    expect(AgentIpcChannels.ENVIRONMENT_LIST_PINNED_SESSIONS).toBe(
      'environment:listPinnedSessions',
    )
    expect(AgentIpcChannels.ENVIRONMENT_LIST_SETTLED_SESSIONS).toBe(
      'environment:listSettledSessions',
    )
    expect(AgentIpcChannels.ENVIRONMENT_SEARCH_SESSIONS).toBe(
      'environment:searchSessionsByTitle',
    )
    expect(AgentIpcChannels.ENVIRONMENT_SEARCH_SESSION_CONTENT).toBe(
      'environment:searchSessionContent',
    )
    expect(AgentIpcChannels.ENVIRONMENT_CREATE_SESSION).toBe('environment:createSession')
    expect(AgentIpcChannels.ENVIRONMENT_GET_SESSION).toBe('environment:getSession')
    expect(AgentIpcChannels.ENVIRONMENT_SEND_SESSION_MESSAGE).toBe('environment:sendSessionMessage')
    expect(AgentIpcChannels.ENVIRONMENT_INTERRUPT_SESSION).toBe('environment:interruptSession')
    expect(AgentIpcChannels.ENVIRONMENT_RENAME_SESSION).toBe('environment:renameSession')
    expect(AgentIpcChannels.ENVIRONMENT_REMOVE_SESSION).toBe('environment:removeSession')
    expect(AgentIpcChannels.ENVIRONMENT_SET_SESSION_UI_FLAGS).toBe('environment:setSessionUiFlags')
    expect(AgentIpcChannels.ENVIRONMENT_FORK_SESSION).toBe('environment:forkSession')
    expect(AgentIpcChannels.ENVIRONMENT_RESPOND_SESSION_PERMISSION).toBe(
      'environment:respondSessionPermission',
    )
    expect(AgentIpcChannels.ENVIRONMENT_RESPOND_SESSION_QUESTION).toBe(
      'environment:respondSessionQuestion',
    )
    expect(AgentIpcChannels.ENVIRONMENT_RESPOND_SESSION_PLAN).toBe(
      'environment:respondSessionPlan',
    )
    expect(AgentIpcChannels.ENVIRONMENT_RESUME_REMOTE_SESSION_EVENTS).toBe(
      'environment:resumeRemoteSessionEvents',
    )
    expect(AgentIpcChannels.ENVIRONMENT_BROWSE_PATH).toBe('environment:browsePath')
    expect(AgentIpcChannels.ENVIRONMENT_CLONE_REPOSITORY).toBe('environment:cloneRepository')
    expect(AgentIpcChannels.ENVIRONMENT_CLONE_PROGRESS).toBe('environment:cloneProgress')
    expect(AgentIpcChannels.ENVIRONMENT_CONNECT).toBe('environment:connect')
    expect(AgentIpcChannels.ENVIRONMENT_DISCONNECT).toBe('environment:disconnect')
    expect(AgentIpcChannels.ENVIRONMENT_FORGET).toBe('environment:forget')
    expect(AgentIpcChannels.ENVIRONMENT_RENAME).toBe('environment:rename')
    expect(AgentIpcChannels.ENVIRONMENT_REORDER).toBe('environment:reorder')
    expect(AgentIpcChannels.ENVIRONMENT_MEMORY).toBe('environment:memory')
    expect(AgentIpcChannels.ENVIRONMENT_RETRY_NOW).toBe('environment:retryNow')
    expect(AgentIpcChannels.ENVIRONMENT_REPAIR_PAIRING).toBe('environment:repairPairing')
    expect(AgentIpcChannels.ENVIRONMENT_REPAIR_PAIRING_SSH).toBe(
      'environment:repairPairingOverSsh',
    )
    expect(AgentIpcChannels.ENVIRONMENT_STATUS_EVENT).toBe('environment:statusEvent')
    expect(AgentIpcChannels.ENVIRONMENT_INSTALL_PROGRESS).toBe('environment:installProgress')
    // Correlated progress fields live on the shared type (operation/connectionId).
    const clientView = readFileSync(
      join(ROOT, '../../packages/shared/src/environment/client-view.ts'),
      'utf8',
    )
    expect(clientView).toContain('EnvironmentInstallOperation')
    expect(clientView).toContain('connectionId?:')
    expect(clientView).toContain("operation?: EnvironmentInstallOperation")
  })

  it('wires every management channel through Main and preload', () => {
    const main = readFileSync(join(ROOT, 'src/main/index.ts'), 'utf8')
    const preload = readFileSync(join(ROOT, 'src/preload/index.ts'), 'utf8')
    const managed = [
      'ENVIRONMENT_LIST_ITEMS',
      'ENVIRONMENT_ADD_OVER_SSH',
      'ENVIRONMENT_LIST_SSH_CONFIG_HOSTS',
      'ENVIRONMENT_LIST_PROJECTS',
      'ENVIRONMENT_OPEN_PROJECT',
      'ENVIRONMENT_REMOVE_PROJECT',
      'ENVIRONMENT_LIST_SESSIONS',
      'ENVIRONMENT_LIST_PINNED_SESSIONS',
      'ENVIRONMENT_LIST_SETTLED_SESSIONS',
      'ENVIRONMENT_SEARCH_SESSIONS',
      'ENVIRONMENT_SEARCH_SESSION_CONTENT',
      'ENVIRONMENT_CREATE_SESSION',
      'ENVIRONMENT_GET_SESSION',
      'ENVIRONMENT_SEND_SESSION_MESSAGE',
      'ENVIRONMENT_INTERRUPT_SESSION',
      'ENVIRONMENT_RENAME_SESSION',
      'ENVIRONMENT_REMOVE_SESSION',
      'ENVIRONMENT_SET_SESSION_READ',
      'ENVIRONMENT_SET_SESSION_UI_FLAGS',
      'ENVIRONMENT_FORK_SESSION',
      'ENVIRONMENT_RESPOND_SESSION_PERMISSION',
      'ENVIRONMENT_RESPOND_SESSION_QUESTION',
      'ENVIRONMENT_RESPOND_SESSION_PLAN',
      'ENVIRONMENT_RESUME_REMOTE_SESSION_EVENTS',
      'ENVIRONMENT_BROWSE_PATH',
      'ENVIRONMENT_CLONE_REPOSITORY',
      'ENVIRONMENT_CLONE_PROGRESS',
      'ENVIRONMENT_CONNECT',
      'ENVIRONMENT_DISCONNECT',
      'ENVIRONMENT_FORGET',
      'ENVIRONMENT_RENAME',
      'ENVIRONMENT_REORDER',
      'ENVIRONMENT_MEMORY',
      'ENVIRONMENT_RETRY_NOW',
      'ENVIRONMENT_REPAIR_PAIRING',
      'ENVIRONMENT_REPAIR_PAIRING_SSH',
      'ENVIRONMENT_STATUS_EVENT',
      'ENVIRONMENT_INSTALL_PROGRESS',
      'ENVIRONMENT_LOCAL_LAB_STATUS',
      'ENVIRONMENT_PAIR_LOCAL_LAB',
    ]
    for (const channel of managed) {
      expect(preload, `preload missing ${channel}`).toContain(`AgentIpcChannels.${channel}`)
      expect(main, `main missing ${channel}`).toContain(`AgentIpcChannels.${channel}`)
    }
  })

  it('Main registerIpcHandlers wires AgentIpcChannels.ENVIRONMENT_*', () => {
    const main = readFileSync(join(ROOT, 'src/main/index.ts'), 'utf8')
    expect(main).toContain('AgentIpcChannels.ENVIRONMENT_LIST')
    expect(main).toContain('AgentIpcChannels.ENVIRONMENT_PAIR_REMOTE')
    expect(main).toContain('getEnvironmentHost()')
    expect(main).toContain('AgentIpcChannels.ENVIRONMENT_OPEN_REMOTE_SESSION')
  })

  it('preload exposes environmentAPI with matching channel constants', () => {
    const preload = readFileSync(join(ROOT, 'src/preload/index.ts'), 'utf8')
    expect(preload).toContain('environmentAPI')
    expect(preload).toContain("exposeInMainWorld('environment'")
    expect(preload).toContain('AgentIpcChannels.ENVIRONMENT_LIST')
    expect(preload).toContain('AgentIpcChannels.ENVIRONMENT_WORKSPACE_LIST_DIR')
    expect(preload).toContain('AgentIpcChannels.ENVIRONMENT_CONNECT_FAILOVER')
    expect(preload).toContain('AgentIpcChannels.ENVIRONMENT_OPEN_REMOTE_SESSION')
    expect(preload).toContain('openRemoteSession:')
  })

  it('defines remote Skills/MCP resource channels for node skills.*/mcp.*', () => {
    expect(AgentIpcChannels.ENVIRONMENT_LIST_REMOTE_SKILLS).toBe('environment:listRemoteSkills')
    expect(AgentIpcChannels.ENVIRONMENT_GET_REMOTE_SKILL).toBe('environment:getRemoteSkill')
    expect(AgentIpcChannels.ENVIRONMENT_READ_REMOTE_SKILL_FILE).toBe(
      'environment:readRemoteSkillFile',
    )
    expect(AgentIpcChannels.ENVIRONMENT_DELETE_REMOTE_SKILL).toBe('environment:deleteRemoteSkill')
    expect(AgentIpcChannels.ENVIRONMENT_INSTALL_REMOTE_SKILL).toBe(
      'environment:installRemoteSkill',
    )
    expect(AgentIpcChannels.ENVIRONMENT_LIST_REMOTE_MCP_CONFIGS).toBe(
      'environment:listRemoteMcpConfigs',
    )
    expect(AgentIpcChannels.ENVIRONMENT_SAVE_REMOTE_MCP_CONFIG).toBe(
      'environment:saveRemoteMcpConfig',
    )
    expect(AgentIpcChannels.ENVIRONMENT_TOGGLE_REMOTE_MCP_CONFIG).toBe(
      'environment:toggleRemoteMcpConfig',
    )
    expect(AgentIpcChannels.ENVIRONMENT_DELETE_REMOTE_MCP_CONFIG).toBe(
      'environment:deleteRemoteMcpConfig',
    )
  })

  it('environment package registers resource IPC (renderer may use electron.ipcRenderer)', () => {
    const resourceIpc = readFileSync(
      join(ROOT, 'src/main/environment/environment-resource-ipc.ts'),
      'utf8',
    )
    const index = readFileSync(join(ROOT, 'src/main/environment/index.ts'), 'utf8')
    for (const channel of [
      'ENVIRONMENT_LIST_REMOTE_SKILLS',
      'ENVIRONMENT_LIST_REMOTE_MCP_CONFIGS',
      'ENVIRONMENT_SAVE_REMOTE_MCP_CONFIG',
      'ENVIRONMENT_TOGGLE_REMOTE_MCP_CONFIG',
      'ENVIRONMENT_DELETE_REMOTE_MCP_CONFIG',
      'ENVIRONMENT_DELETE_REMOTE_SKILL',
      'ENVIRONMENT_INSTALL_REMOTE_SKILL',
      'ENVIRONMENT_HARNESS_RESOURCES',
      'ENVIRONMENT_USAGE',
      'ENVIRONMENT_SESSION_PROVIDERS_LIST',
      'ENVIRONMENT_SESSION_PROVIDERS_CREATE',
    ]) {
      expect(resourceIpc, `resource ipc missing ${channel}`).toContain(
        `AgentIpcChannels.${channel}`,
      )
    }
    expect(index).toContain('ensureEnvironmentResourceIpcRegistered')
  })

  it('preload exposes getRemoteHarnessResources + remote sessionProviders', () => {
    const preload = readFileSync(join(ROOT, 'src/preload/index.ts'), 'utf8')
    expect(preload).toContain('getRemoteHarnessResources')
    expect(preload).toContain('AgentIpcChannels.ENVIRONMENT_HARNESS_RESOURCES')
    expect(preload).toContain('getUsage:')
    expect(preload).toContain('AgentIpcChannels.ENVIRONMENT_USAGE')
    expect(AgentIpcChannels.ENVIRONMENT_USAGE).toBe('environment:usage')
    expect(preload).toContain('listRemoteSessionProviders')
    expect(preload).toContain('createRemoteSessionProvider')
    expect(preload).toContain('AgentIpcChannels.ENVIRONMENT_SESSION_PROVIDERS_LIST')
    expect(preload).toContain('AgentIpcChannels.ENVIRONMENT_SESSION_PROVIDERS_CREATE')
    expect(AgentIpcChannels.ENVIRONMENT_HARNESS_RESOURCES).toBe('environment:harnessResources')
    expect(AgentIpcChannels.ENVIRONMENT_SESSION_PROVIDERS_LIST).toBe(
      'environment:sessionProvidersList',
    )
  })
})
