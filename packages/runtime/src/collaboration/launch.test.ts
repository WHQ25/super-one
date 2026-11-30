import { describe, expect, it } from 'vitest'
import { SESSION_AGENT_LAUNCHES_FIELD, type SessionAgentLaunchProposal } from '@superone/shared/agent-types'
import { CollaborationError } from './errors'
import {
  deriveCollaborationName,
  mergeConfirmedLaunches,
  normalizeLaunchLabels,
  normalizeStartTask,
  patchEditableLaunchConfig,
} from './launch'
import { collaborationSystemPrompt } from './text'

describe('collaboration labels', () => {
  it('deriveCollaborationName prefers explicit title then name then launchId', () => {
    expect(deriveCollaborationName({ title: 'Fix CI', name: 'Alice' })).toBe('Fix CI')
    expect(deriveCollaborationName({ name: 'Alice' })).toBe('Alice')
    expect(deriveCollaborationName({ launchId: 'bot-1' })).toBe('bot-1')
  })

  it('collaborationSystemPrompt names the parent and carries no secret', () => {
    const prompt = collaborationSystemPrompt('parent-1')
    expect(prompt).toContain('parent-1')
    expect(prompt).toContain('session_collab_send')
    expect(prompt).not.toMatch(/credential|s1sc_/)
  })

  it('collaborationSystemPrompt asks the child to report and ask through the mailbox', () => {
    const prompt = collaborationSystemPrompt('parent-1')
    expect(prompt).toMatch(/When you finish, report with session_collab_send/)
    // After session_collab_detach the child answers to the user, not the parent.
    expect(prompt).toMatch(/parent detached from you, stop messaging it/)
    expect(prompt).toMatch(/instead of using AskUserQuestion/)
  })
})

describe('normalizeLaunchLabels', () => {
  it('requires a summary and, for spawn and handoff, a title', () => {
    expect(() => normalizeLaunchLabels('spawn', { summary: 'Do it' })).toThrow(/non-empty title/)
    expect(() => normalizeLaunchLabels('handoff', { summary: 'Do it', title: '   ' })).toThrow(/non-empty title/)
    expect(() => normalizeLaunchLabels('spawn', { title: 'Ada' })).toThrow(CollaborationError)
    expect(() => normalizeLaunchLabels('link', {}, 'Peer title')).toThrow(/non-empty summary/)
    expect(() => normalizeLaunchLabels('spawn', { summary: 'Do it', title: 'x'.repeat(65) })).toThrow(/at most 64 characters/)
  })

  it('accepts title without role and falls back to legacy name', () => {
    expect(normalizeLaunchLabels('spawn', { summary: 'Do it', title: 'Fix CI' })).toEqual({
      summary: 'Do it',
      title: 'Fix CI',
    })
    expect(normalizeLaunchLabels('handoff', { summary: 'Do it', name: 'Ada' })).toEqual({
      summary: 'Do it',
      title: 'Ada',
    })
  })

  it('defaults link labels from the existing peer', () => {
    expect(normalizeLaunchLabels('link', { summary: 'Sync' }, 'Peer title')).toEqual({
      summary: 'Sync',
      title: 'Peer title',
    })
  })
})

describe('normalizeStartTask', () => {
  it('requires a brief for spawn and handoff but not for link', () => {
    expect(() => normalizeStartTask('spawn', '  ')).toThrow(/requires a non-empty task/)
    expect(() => normalizeStartTask('handoff', undefined)).toThrow(/requires a non-empty task/)
    expect(normalizeStartTask('link', undefined)).toBe('')
    expect(normalizeStartTask('spawn', ' Do it ')).toBe('Do it')
  })
})

describe('confirmed launch merge', () => {
  it('keeps native read-only consent until the user selects a different shared permission mode', () => {
    const config = { permissionMode: 'default' as const, codexPermissionPreset: 'read-only' as const }
    expect(patchEditableLaunchConfig(config, { permissionMode: 'bypassPermissions' }).codexPermissionPreset).toBe('full-access')
    expect(patchEditableLaunchConfig(config, { permissionMode: 'default', codexPermissionPreset: 'full-access' }).codexPermissionPreset).toBe('read-only')
  })

  const proposed: SessionAgentLaunchProposal[] = [{
    launchId: 'a',
    mode: 'spawn',
    agentId: 'claude-base',
    summary: 's',
    title: 'Ada - Dev',
    config: { permissionMode: 'default', sandboxMode: 'off', cwd: '/repo', title: 'Ada - Dev' },
  }]

  it('applies only editable fields and rejects unknown modes', () => {
    const merged = mergeConfirmedLaunches(proposed, {
      [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify([{
        launchId: 'a',
        mode: 'handoff',
        agentId: 'other',
        config: { permissionMode: 'bypassPermissions', sandboxMode: 'bogus', cwd: '/elsewhere', model: 'm2' },
      }]),
    })
    expect(merged[0]).toMatchObject({ mode: 'spawn', agentId: 'claude-base' })
    expect(merged[0].config).toMatchObject({
      permissionMode: 'bypassPermissions',
      sandboxMode: 'off',
      cwd: '/repo',
      model: 'm2',
    })
  })

  it('rejects a confirm that changes the launch set', () => {
    expect(() => mergeConfirmedLaunches(proposed, {
      [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify([{ launchId: 'b' }]),
    })).toThrow(/Unknown launchId/)
  })

  it('patchEditableLaunchConfig keeps an explicit null provider', () => {
    expect(patchEditableLaunchConfig({ apiProviderId: 'api-1' }, { apiProviderId: null }).apiProviderId).toBeNull()
  })
})
