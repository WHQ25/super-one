/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { projectRef } from '@superone/shared/environment'
import type { Automation } from '@superone/shared/agent-types'
import { useAppStore } from '@/stores/app'
import { useAutomationComposerStore } from '@/stores/automation-composer'
import { useChatStore } from '@/stores/chat'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import type { EnvironmentBucket, HostCheckout } from '@/lib/multi-host/types'
import { HARNESS_STRATEGIES } from '@/harness-ui/strategies'

function makeCheckout(environmentId: string, connectionId: string, projectId: string, path: string, repoIdentity: string): HostCheckout {
  return {
    ref: projectRef(environmentId, projectId),
    environmentId,
    connectionId,
    projectId,
    name: 'super-one',
    hostPath: path,
    pathKey: connectionId === 'local' ? path : `remote:${connectionId}:${path}`,
    repoIdentity,
    addedAt: 1,
    lastOpened: 2,
  }
}

const focusLocal = makeCheckout('desktop', 'local', 'local-project', '/src/super-one', 'git:git@github.com:WHQ25/super-one.git')
const focusRemote = makeCheckout('server', 'node-1', 'remote-project', '/srv/super-one', 'git:https://github.com/whq25/super-one')
const focusEnvironments: EnvironmentBucket[] = [
  { environmentId: 'desktop', connectionId: 'local', label: 'This computer', kind: 'local', connection: 'connected', projectsStatus: 'ready', projectsError: null, checkouts: [focusLocal] },
  { environmentId: 'server', connectionId: 'node-1', label: 'Build server', kind: 'cli-node', connection: 'connected', projectsStatus: 'ready', projectsError: null, checkouts: [focusRemote] },
]
import {
  cancelAutomationEdit,
  closeAutomationComposer,
  deleteActiveAutomation,
  deriveDefaultAutomationName,
  openCreateAutomation,
  openEditAutomation,
  registerAutomationPromptReader,
  runActiveAutomationNow,
  selectAutomationHarness,
  submitActiveAutomation,
  submitAutomationComposer,
  toggleActiveAutomationEnabled,
  updateActiveAutomationAgent,
  updateActiveAutomationSchedule,
} from './automation-composer-actions'

const callAutomation = vi.fn(async (_connection: string, _method: string, input: unknown) => ({
  automation: { ...(input as object), id: 'created-id' },
}))

beforeEach(() => {
  useMultiHostSidebarStore.setState({ environments: focusEnvironments })
  useAppStore.setState({ harnessCatalog: null, openRoomId: null })
  useChatStore.setState({ initializeHarness: async () => {} })
  useAutomationComposerStore.getState().close()
  callAutomation.mockReset().mockImplementation(async (_connection, _method, input) => ({
    automation: { ...(input as object), id: 'created-id' },
  }))
  Object.assign(window.environment, { callAutomation })
})

afterEach(() => {
  useAutomationComposerStore.getState().close()
  useMultiHostSidebarStore.setState({ environments: [] })
})

describe('automation-composer-actions', () => {
  it('derives default automation name from first non-empty prompt line', () => {
    expect(deriveDefaultAutomationName('\n  Check nightly builds  \nMore details', 'Automation')).toBe('Check nightly builds')
    expect(deriveDefaultAutomationName('   ', 'Automation')).toBe('Automation')
  })

  it('preselects remote environment and creates automation without mutating chat sessions', async () => {
    const prevChatProjects = useChatStore.getState().projectSessions
    const onSaved = vi.fn()

    openCreateAutomation({
      projectPath: focusLocal.pathKey,
      initialEnvironmentId: focusRemote.environmentId,
      onSaved,
    })

    const active = useAutomationComposerStore.getState().active
    expect(active).not.toBeNull()
    expect(active?.projectPath).toBe(focusRemote.pathKey)
    expect(useChatStore.getState().projectSessions).toBe(prevChatProjects)

    useAutomationComposerStore.getState().setName('Review changes')
    useAutomationComposerStore.getState().patchAgent({
      model: 'claude-sonnet-4-6',
      effort: 'high',
      permissionMode: 'acceptEdits',
      sandboxMode: 'auto',
    })

    const unregister = registerAutomationPromptReader(active!.id, () => 'Review recent commits')
    const ok = await submitActiveAutomation()
    unregister()

    expect(ok).toBe(true)
    expect(callAutomation).toHaveBeenCalledWith('node-1', 'automation.create', expect.objectContaining({
      projectId: focusRemote.projectId,
      name: 'Review changes',
      prompt: 'Review recent commits',
      agentConfig: expect.objectContaining({
        type: 'claude',
        model: 'claude-sonnet-4-6',
        effort: 'high',
        permissionMode: 'acceptEdits',
        sandboxMode: 'auto',
      }),
    }))
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(useAutomationComposerStore.getState().active).toBeNull()
  })

  it('opens existing automation in view mode, supports live toggle/run/edit/cancel/save back to view', async () => {
    const existing: Automation = {
      id: 'auto-9',
      name: 'Codex audit',
      prompt: 'Audit dependencies',
      agentConfig: {
        type: 'codex',
        model: 'gpt-5.3-codex',
        effort: 'high',
        permissionPreset: 'full-access',
        permissionMode: 'bypassPermissions',
      },
      schedule: { type: 'recurring', preset: 'weekly', cron: '0 9 * * 1', timeOfDay: '09:00', dayOfWeek: [1] },
      projectPath: focusLocal.pathKey,
      enabled: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }

    openEditAutomation({ automation: existing })
    const active = useAutomationComposerStore.getState().active!
    expect(active.mode).toBe('view')
    expect(active.name).toBe('Codex audit')
    expect(active.enabled).toBe(false)
    expect(active.prompt).toBe('Audit dependencies')
    expect(active.agent).toMatchObject({
      harnessId: 'codex',
      model: 'gpt-5.3-codex',
      effort: 'high',
      permissionMode: 'bypassPermissions',
    })

    expect(await toggleActiveAutomationEnabled(true)).toBe(true)
    expect(callAutomation).toHaveBeenCalledWith('local', 'automation.update', expect.objectContaining({
      automationId: 'auto-9',
      enabled: true,
    }))
    expect(useAutomationComposerStore.getState().active?.enabled).toBe(true)

    expect(await runActiveAutomationNow()).toBe(true)
    expect(callAutomation).toHaveBeenCalledWith('local', 'automation.runNow', expect.objectContaining({
      automationId: 'auto-9',
    }))

    const updatedSchedule = {
      type: 'recurring' as const,
      preset: 'daily' as const,
      cron: '0 10 * * *',
      timeOfDay: '10:00',
    }
    updateActiveAutomationSchedule(updatedSchedule)
    expect(useAutomationComposerStore.getState().active?.mode).toBe('edit')
    expect(useAutomationComposerStore.getState().active?.schedule).toEqual(updatedSchedule)
    expect(callAutomation).not.toHaveBeenCalledWith('local', 'automation.update', expect.objectContaining({ schedule: updatedSchedule }))

    updateActiveAutomationSchedule({ type: 'manual' })
    expect(useAutomationComposerStore.getState().active?.mode).toBe('edit')
    expect(useAutomationComposerStore.getState().active?.schedule).toEqual({ type: 'manual' })

    cancelAutomationEdit()
    expect(useAutomationComposerStore.getState().active?.mode).toBe('view')

    expect(await updateActiveAutomationAgent({ effort: 'medium' })).toBe(true)
    expect(useAutomationComposerStore.getState().active?.mode).toBe('edit')
    expect(useAutomationComposerStore.getState().active?.agent.effort).toBe('medium')

    cancelAutomationEdit()
    expect(useAutomationComposerStore.getState().active?.mode).toBe('view')

    expect(await updateActiveAutomationAgent({ effort: 'medium' })).toBe(true)
    expect(useAutomationComposerStore.getState().active?.mode).toBe('edit')
    useAutomationComposerStore.getState().setName('Unsaved rename')
    cancelAutomationEdit()
    expect(useAutomationComposerStore.getState().active?.mode).toBe('view')
    expect(useAutomationComposerStore.getState().active?.name).toBe('Codex audit')

    expect(await updateActiveAutomationAgent({ effort: 'medium' })).toBe(true)
    const saved = await submitAutomationComposer('Audit dependencies thoroughly')
    expect(saved).toBe(true)
    expect(callAutomation).toHaveBeenCalledWith('local', 'automation.update', expect.objectContaining({
      automationId: 'auto-9',
      name: 'Codex audit',
      prompt: 'Audit dependencies thoroughly',
      enabled: true,
      agentConfig: expect.objectContaining({
        type: 'codex',
        model: 'gpt-5.3-codex',
        effort: 'medium',
        permissionPreset: 'full-access',
      }),
    }))
    expect(useAutomationComposerStore.getState().active?.mode).toBe('view')
    expect(useAutomationComposerStore.getState().active?.prompt).toBe('Audit dependencies thoroughly')

    const deleted = await deleteActiveAutomation()
    expect(deleted).toBe(true)
    expect(callAutomation).toHaveBeenCalledWith('local', 'automation.delete', expect.objectContaining({
      automationId: 'auto-9',
    }))
    expect(useAutomationComposerStore.getState().active).toBeNull()
  })

  it('keeps state and records error on failure, allows retry, blocks offline host, and closes cleanly', async () => {
    openCreateAutomation({ projectPath: focusLocal.pathKey, initialEnvironmentId: focusRemote.environmentId })
    useAutomationComposerStore.getState().setName('Nightly')

    callAutomation.mockRejectedValueOnce(new Error('Node disconnected'))
    expect(await submitAutomationComposer('Run checks')).toBe(false)
    expect(useAutomationComposerStore.getState().active?.error).toBe('Node disconnected')
    expect(useAutomationComposerStore.getState().active?.name).toBe('Nightly')

    expect(await submitAutomationComposer('Run checks')).toBe(true)
    expect(useAutomationComposerStore.getState().active).toBeNull()

    openCreateAutomation({ projectPath: focusLocal.pathKey, initialEnvironmentId: focusRemote.environmentId })
    useMultiHostSidebarStore.setState({
      environments: focusEnvironments.map((bucket) => (bucket.kind === 'local' ? bucket : { ...bucket, connection: 'offline' })),
    })
    callAutomation.mockClear()
    expect(await submitAutomationComposer('Run checks')).toBe(false)
    expect(callAutomation).not.toHaveBeenCalled()

    closeAutomationComposer()
    expect(useAutomationComposerStore.getState().active).toBeNull()
  })

  it('switches harness independently and round-trips acp and opencode run configs', () => {
    openCreateAutomation({ projectPath: focusLocal.pathKey })
    selectAutomationHarness('codex')
    expect(useAutomationComposerStore.getState().active?.agent.harnessId).toBe('codex')

    const acpDraft = HARNESS_STRATEGIES['acp-grok'].automationConfig!.fromRunConfig({
      type: 'acp',
      acpAgentId: 'grok-build',
      model: 'grok-4',
      effort: 'high',
      permissionMode: 'acceptEdits',
    })
    expect(HARNESS_STRATEGIES['acp-grok'].automationConfig!.toRunConfig(acpDraft)).toMatchObject({
      type: 'acp',
      acpAgentId: 'grok-build',
      model: 'grok-4',
      effort: 'high',
      permissionMode: 'acceptEdits',
    })

    const ocDraft = HARNESS_STRATEGIES.opencode.automationConfig!.fromRunConfig({
      type: 'opencode',
      model: 'openai/gpt-5',
      effort: 'medium',
      permissionMode: 'plan',
    })
    expect(HARNESS_STRATEGIES.opencode.automationConfig!.toRunConfig(ocDraft)).toMatchObject({
      type: 'opencode',
      model: 'openai/gpt-5',
      effort: 'medium',
      permissionMode: 'plan',
    })
  })

  it('round-trips worktree config, preserves it on harness switch, and resets it on project switch', async () => {
    openCreateAutomation({ projectPath: focusLocal.pathKey })
    const wtCreate = {
      kind: 'create' as const,
      baseBranch: 'main',
      mode: 'branch' as const,
      branchName: 'nightly-review',
      carryLocalChanges: true,
    }
    useAutomationComposerStore.getState().patchAgent({ worktree: wtCreate })

    selectAutomationHarness('codex')
    expect(useAutomationComposerStore.getState().active?.agent.worktree).toEqual(wtCreate)

    expect(await submitAutomationComposer('Review PRs in worktree')).toBe(true)
    expect(callAutomation).toHaveBeenCalledWith('local', 'automation.create', expect.objectContaining({
      agentConfig: expect.objectContaining({
        type: 'codex',
        worktree: wtCreate,
      }),
    }))

    openCreateAutomation({ projectPath: focusLocal.pathKey })
    useAutomationComposerStore.getState().patchAgent({ worktree: wtCreate })
    useAutomationComposerStore.getState().setProjectPath(focusRemote.pathKey)
    expect(useAutomationComposerStore.getState().active?.agent.worktree).toBeUndefined()

    const localDraft = HARNESS_STRATEGIES.claude.automationConfig!.toRunConfig({
      harnessId: 'claude',
      worktree: { kind: 'local' },
    })
    expect('worktree' in localDraft).toBe(false)
  })
})
