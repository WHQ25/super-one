import { describe, expect, it, vi } from 'vitest'
import type { RelayClient } from '@superone/relay-client'
import { agentMentionTargetsFromProfiles } from '@superone/shared/agent-mention-tags'
import { parseAgentEnvironmentMentionQuery } from '@superone/shared/agent-environment-mention'
import {
  agentEnvironmentMentionEmptyLabel,
  agentEnvironmentMentionItems,
  parseAgentMentionEnvironments,
  requestAgentMentionEnvironments,
} from './agent-environment-mention'
import { buildMentionRows, groupMentionRows } from './mention-rows'
import { mentionTokenFromItem, selectNativeMention } from './mention-selection'
import { composerMessageContent, composerDraftFromMessage } from './composer-message-content'
import { localUserMessage } from './runtime-user-message'
import { serializeMentionDocument } from './mention-document'

const agents = agentMentionTargetsFromProfiles([
  { id: 'claude-base', name: 'Claude (Base)', harnessId: 'claude' },
  { id: 'codex-base', name: 'Codex (Base)', harnessId: 'codex' },
])
const environments = parseAgentMentionEnvironments([
  { environmentId: 'env-mbp', label: "25's MBP 16", agents },
  { environmentId: 'env-lab', label: 'lab', agents: agents.slice(1) },
  { environmentId: 'env-empty', label: 'empty', agents: [] },
  { label: 'no id', agents },
])

function client(answer: unknown, environmentId = 'env-node') {
  return {
    rpc: vi.fn(async () => answer),
    resolveProject: vi.fn(async () => ({ projectId: 'p', environmentId })),
  } as unknown as RelayClient & { rpc: ReturnType<typeof vi.fn>; resolveProject: ReturnType<typeof vi.fn> }
}

describe('@agent <env> <name> on the phone', () => {
  it('keeps only machines that can run someone', () => {
    expect(environments.map((env) => env.environmentId)).toEqual(['env-mbp', 'env-lab'])
  })

  it('asks the desktop for the node a remote project runs on, and nothing for a desktop project', async () => {
    const remote = client({ environments })
    await requestAgentMentionEnvironments(remote, 'remote:conn-1:/srv/repo')
    expect(remote.rpc).toHaveBeenCalledWith('environment.agentMentionTargets', { hostEnvironmentId: 'env-node' })
    // A second keystroke inside the portal reuses the answer.
    await requestAgentMentionEnvironments(remote, 'remote:conn-1:/srv/repo')
    expect(remote.rpc).toHaveBeenCalledTimes(1)
    const local = client({ environments })
    await requestAgentMentionEnvironments(local, '/Users/me/repo')
    expect(local.resolveProject).not.toHaveBeenCalled()
    expect(local.rpc).toHaveBeenCalledWith('environment.agentMentionTargets', {})
    await expect(requestAgentMentionEnvironments(client({ error: 'offline' }), '/x')).rejects.toThrow('offline')
  })

  it('lists machines as waypoints, then a machine\'s collaborators as chips carrying that machine', () => {
    const machines = agentEnvironmentMentionItems(parseAgentEnvironmentMentionQuery('agent ', environments)!, environments)
    expect(machines.map((item) => [item.kind, item.label, item.description, item.navigateTo])).toEqual([
      ['agent-environment', "25's MBP 16", '2 collaborators', "agent 25's MBP 16 "],
      ['agent-environment', 'lab', '1 collaborator', 'agent lab '],
    ])
    const rows = groupMentionRows(buildMentionRows('', { remote: machines, agentProfiles: [], capabilityIds: [], scoped: true }))
    expect(rows.map((group) => group.key)).toEqual(['agent-environment'])

    const parsed = parseAgentEnvironmentMentionQuery("agent 25's MBP 16 codex", environments)!
    const [codex] = agentEnvironmentMentionItems(parsed, environments)
    expect(codex).toMatchObject({ kind: 'agent-profile', path: 'codex-base@env-mbp', label: "Codex · 25's MBP 16", description: '@codex' })
    const token = mentionTokenFromItem(codex!)
    expect(token).toEqual({ kind: 'agent-profile', value: 'codex-base@env-mbp', displayName: "Codex · 25's MBP 16" })
    expect(serializeMentionDocument([{ mention: token! }])).toContain('<environment>env-mbp</environment>')
  })

  it('selecting a machine keeps the spaced query open as text', () => {
    const [machine] = agentEnvironmentMentionItems(parseAgentEnvironmentMentionQuery('agent 25', environments)!, environments)
    const command = selectNativeMention({ text: 'ask @agent 25', start: 13, end: 13, eventCount: 1, composing: false, tokens: [] } as never, machine!, 1)
    expect(command).toMatchObject({ start: 4, text: "@agent 25's MBP 16 " })
  })

  it('names each empty case', () => {
    expect(agentEnvironmentMentionEmptyLabel(parseAgentEnvironmentMentionQuery('agent ', [])!, 0)).toBe('No other machine can run a collaborator for this session')
    expect(agentEnvironmentMentionEmptyLabel(parseAgentEnvironmentMentionQuery('agent zz', environments)!, 2)).toBe('No matching machines')
    expect(agentEnvironmentMentionEmptyLabel(parseAgentEnvironmentMentionQuery('agent lab zz', environments)!, 2)).toBe('No matching collaborators on this machine')
  })

  it('pins the machine in the reminder it sends, and restores the chip from the bubble', () => {
    const chip = { kind: 'agent-profile' as const, value: 'codex-base@env-mbp', displayName: "Codex · 25's MBP 16" }
    const content = composerMessageContent([{ text: 'review with ' }, { mention: chip }])
    const text = (content.at(-1) as { text: string }).text
    expect(text).toContain('<superone-agent-reminder>')
    expect(text).toContain('agentId "codex-base", environment "env-mbp"')
    const restored = composerDraftFromMessage(localUserMessage('m', '', undefined, content))
    expect(restored.document).toContainEqual({ mention: chip })
    expect(restored.text).not.toContain('agent-reminder')
  })
})
