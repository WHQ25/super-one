import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  DEFAULT_NODE_AGENT_SETTINGS,
  loadNodeAgentSettings,
  mergeNodeAgentSettings,
  patchNodeAgentSettings,
  resolveAgentTurnDefaults,
  saveNodeAgentSettings,
} from './node-agent-settings'

describe('node-agent-settings', () => {
  it('loads defaults when config is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nas-'))
    const path = join(dir, 'config.json')
    try {
      expect(loadNodeAgentSettings(path)).toEqual({
        ...DEFAULT_NODE_AGENT_SETTINGS,
        claude: { ...DEFAULT_NODE_AGENT_SETTINGS.claude, disabledSkills: [] },
        codex: { ...DEFAULT_NODE_AGENT_SETTINGS.codex },
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('patches claude.defaultModel and persists under agent key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nas-'))
    const path = join(dir, 'config.json')
    try {
      const settings = patchNodeAgentSettings(path, {
        claude: { defaultModel: 'claude-sonnet-4-5' },
      })
      expect(settings.claude.defaultModel).toBe('claude-sonnet-4-5')
      const file = JSON.parse(readFileSync(path, 'utf8')) as {
        agent: { claude: { defaultModel: string } }
      }
      expect(file.agent.claude.defaultModel).toBe('claude-sonnet-4-5')
      expect(loadNodeAgentSettings(path).claude.defaultModel).toBe('claude-sonnet-4-5')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('takes default launch pre-approval from the retired Agent Profiles flag until it is set', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nas-'))
    const path = join(dir, 'config.json')
    try {
      writeFileSync(path, JSON.stringify({ agent: { experimentalAgentProfilesEnabled: true } }))
      expect(loadNodeAgentSettings(path).defaultLaunchPreapprovalEnabled).toBe(true)
      expect(patchNodeAgentSettings(path, { defaultLaunchPreapprovalEnabled: false }).defaultLaunchPreapprovalEnabled).toBe(false)
      expect(loadNodeAgentSettings(path).defaultLaunchPreapprovalEnabled).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('merges patch without clobbering sibling fields', () => {
    const base = mergeNodeAgentSettings(DEFAULT_NODE_AGENT_SETTINGS, {
      claude: { defaultModel: 'm1', permissionMode: 'plan' },
      experimentalClaudeOpenAiChatEnabled: true,
    })
    const next = mergeNodeAgentSettings(base, {
      claude: { defaultEffort: 'high' },
    })
    expect(next.claude.defaultModel).toBe('m1')
    expect(next.claude.permissionMode).toBe('plan')
    expect(next.claude.defaultEffort).toBe('high')
    expect(next.experimentalClaudeOpenAiChatEnabled).toBe(true)
  })

  it('keeps askUserQuestionPreviewFormat node-local and rejects unknown values', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'nas-')), 'c.json')
    expect(loadNodeAgentSettings(path).claude.askUserQuestionPreviewFormat).toBe('')
    expect(
      patchNodeAgentSettings(path, { claude: { askUserQuestionPreviewFormat: 'html' } })
        .claude.askUserQuestionPreviewFormat,
    ).toBe('html')
    // Unknown value must not clobber the stored one.
    expect(
      patchNodeAgentSettings(path, { claude: { askUserQuestionPreviewFormat: 'pdf' } })
        .claude.askUserQuestionPreviewFormat,
    ).toBe('html')
  })

  it('resolveAgentTurnDefaults maps claude defaults for send fallback', () => {
    const settings = saveNodeAgentSettings(join(mkdtempSync(join(tmpdir(), 'nas-')), 'c.json'), {
      ...DEFAULT_NODE_AGENT_SETTINGS,
      claude: {
        defaultModel: 'claude-opus-4',
        defaultEffort: 'high',
        permissionMode: 'acceptEdits',
        sandboxMode: 'auto',
        disabledSkills: ['x'],
        askUserQuestionPreviewFormat: '',
      },
      codex: { ...DEFAULT_NODE_AGENT_SETTINGS.codex },
    })
    expect(resolveAgentTurnDefaults(settings, 'claude')).toEqual({
      model: 'claude-opus-4',
      effort: 'high',
      permissionMode: 'acceptEdits',
      sandboxMode: 'auto',
      disabledSkills: ['x'],
    })
  })

  it.each(['opencode', 'cursor', 'acp-grok', 'acp-antigravity', 'deepseek'])(
    'resolveAgentTurnDefaults leaves %s on its own defaults', (harnessId) => {
      const settings = saveNodeAgentSettings(join(mkdtempSync(join(tmpdir(), 'nas-')), 'c.json'), {
        ...DEFAULT_NODE_AGENT_SETTINGS,
        claude: {
          defaultModel: 'claude-opus-4',
          defaultEffort: 'high',
          permissionMode: 'acceptEdits',
          sandboxMode: 'auto',
          disabledSkills: ['x'],
          askUserQuestionPreviewFormat: 'html',
        },
        codex: { defaultModel: 'gpt-5', defaultEffort: 'high', permissionPreset: 'full-access' },
      })
      expect(resolveAgentTurnDefaults(settings, harnessId)).toEqual({})
    })
})
