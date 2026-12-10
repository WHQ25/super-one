import { describe, expect, it } from 'vitest'
import { agentMentionTargetsFromProfiles } from './agent-mention-tags'
import {
  agentEnvironmentNavigateValue,
  filterAgentMentionEnvironments,
  filterAgentMentionTargets,
  isAgentEnvironmentMentionQuery,
  parseAgentEnvironmentMentionQuery,
  remainingAgentEnvironmentArgumentHint,
  type AgentMentionEnvironment,
} from './agent-environment-mention'
import { mentionQueryAllowsSpaces } from './session-mention-query'

const agents = agentMentionTargetsFromProfiles([
  { id: 'claude-base', name: 'Claude (Base)', harnessId: 'claude' },
  { id: 'codex-base', name: 'Codex (Base)', harnessId: 'codex' },
])
const mbp: AgentMentionEnvironment = { environmentId: 'env-mbp', label: "25's MBP 16", agents }
const mbpPro: AgentMentionEnvironment = { environmentId: 'env-mbp-pro', label: "25's MBP 16 Pro", agents: agents.slice(0, 1) }
const lab: AgentMentionEnvironment = { environmentId: 'env-lab', label: 'lab', agents }
const environments = [mbp, mbpPro, lab]

describe('@agent portal query', () => {
  it('is the keyword alone or followed by a space, and keeps spaces in the mention', () => {
    expect(isAgentEnvironmentMentionQuery('agent')).toBe(true)
    expect(isAgentEnvironmentMentionQuery('Agent 25')).toBe(true)
    expect(isAgentEnvironmentMentionQuery('agents')).toBe(false)
    expect(mentionQueryAllowsSpaces("agent 25's MBP 16 cl")).toBe(true)
  })

  it('stays on the machine step until a full label and a space are typed', () => {
    expect(parseAgentEnvironmentMentionQuery('agent', environments)).toEqual({ phase: 'environment', environmentQuery: '' })
    expect(parseAgentEnvironmentMentionQuery("agent 25's MBP 16", environments)).toEqual({ phase: 'environment', environmentQuery: "25's MBP 16" })
    expect(parseAgentEnvironmentMentionQuery('agent nope cl', environments)).toEqual({ phase: 'environment', environmentQuery: 'nope cl' })
  })

  it('takes a spaced label, preferring the longest one the text starts with', () => {
    expect(parseAgentEnvironmentMentionQuery("agent 25's mbp 16 cl", environments)).toEqual({ phase: 'agent', environment: mbp, nameQuery: 'cl' })
    expect(parseAgentEnvironmentMentionQuery("agent 25's MBP 16 Pro ", environments)).toEqual({ phase: 'agent', environment: mbpPro, nameQuery: '' })
  })

  it('hints what is still missing', () => {
    expect(remainingAgentEnvironmentArgumentHint('agent ', environments)).toBe('<env> <name>')
    expect(remainingAgentEnvironmentArgumentHint('agent la', environments)).toBeNull()
    expect(remainingAgentEnvironmentArgumentHint(agentEnvironmentNavigateValue(lab), environments)).toBe('<name>')
    expect(remainingAgentEnvironmentArgumentHint('agent lab co', environments)).toBeNull()
    expect(remainingAgentEnvironmentArgumentHint('env ', environments)).toBeNull()
  })

  it('filters machines by label and a machine\'s agents by name or keyword', () => {
    expect(filterAgentMentionEnvironments(environments, 'lab').map((row) => row.environmentId)).toEqual(['env-lab'])
    expect(filterAgentMentionEnvironments(environments, '')).toHaveLength(3)
    expect(filterAgentMentionTargets(agents, 'gpt').map((row) => row.target.ref)).toEqual(['codex-base'])
    expect(filterAgentMentionTargets(agents, 'cla').map((row) => row.target.ref)).toEqual(['claude-base'])
    expect(filterAgentMentionTargets(agents, 'cod').map((row) => row.target.ref)).toEqual(['codex-base', 'claude-base'])
    expect(filterAgentMentionTargets(agents, '')).toHaveLength(2)
  })
})
