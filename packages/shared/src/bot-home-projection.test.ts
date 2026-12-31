import { describe, expect, it } from 'vitest'
import { botHomeIdFor, type BotHomeEntry, type BotHomeSuggestionRecord } from './bot-home'
import {
  markLiveRevealingEntries,
  projectBotHomeEntryToChatMessage,
  projectBotHomeInteractions,
} from './bot-home-projection'
import { parseNativeWidgetResult } from './generative-ui/native-widgets'

function baseEntry(overrides: Partial<BotHomeEntry> = {}): BotHomeEntry {
  return {
    entryId: 'e1',
    homeId: botHomeIdFor('bot-1'),
    botId: 'bot-1',
    position: 1,
    revision: 1,
    changeSeq: 1,
    authorKind: 'bot',
    authorId: 'bot-1',
    requestId: 'req-1',
    status: 'completed',
    text: 'Hello',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('bot-home-projection shared entry projection', () => {
  it('enables liveReveal only for newly arrived live revision-1 bot posts with text', () => {
    const e1 = baseEntry({ entryId: 'e1', text: 'History post' })
    const e2 = baseEntry({ entryId: 'e2', text: 'Live post' })
    const e3 = baseEntry({ entryId: 'e3', text: 'Edited post', revision: 2 })
    const e4 = baseEntry({ entryId: 'e4', text: '', widgets: [{ id: 'w1', code: '<div/>', data: {} }] })
    const e5 = baseEntry({ entryId: 'e5', authorKind: 'user', text: 'User msg' })

    expect([...markLiveRevealingEntries(new Set(), [e1, e2], true)]).toEqual([])
    expect([...markLiveRevealingEntries(new Set(['e1']), [e1, e2, e3, e4, e5], false)]).toEqual(['e2'])
    expect([...markLiveRevealingEntries(new Set(['e1', 'e2']), [e1, e2], false)]).toEqual([])
  })

  it('projects @native/ui/task-suggestion with host-owned cross-device state, inline widgets, artifacts, and appView', () => {
    const suggestionRecord: BotHomeSuggestionRecord = {
      suggestionId: 'sug-1',
      homeId: botHomeIdFor('bot-1'),
      botId: 'bot-1',
      entryId: 'e-sug',
      sourceEnvironmentId: 'local',
      sourceSessionId: 'sess-1',
      title: 'Fix CI cache',
      tldr: 'Cache bun lockfile',
      prompt: 'Update workflow YAML',
      state: 'launched',
      launchedRequestId: 'req-launch-1',
      createdAt: '2026-01-01T00:00:00.000Z',
    }
    const sugEntry = baseEntry({
      entryId: 'e-sug',
      text: '',
      widgets: [{
        id: 'w-sug',
        template: '@native/ui/task-suggestion',
        title: 'Fix CI cache',
        data: {
          suggestionId: 'sug-1',
          title: 'Fix CI cache',
          tldr: 'Cache bun lockfile',
          prompt: 'Update workflow YAML',
        },
      }],
    })
    const sugMsg = projectBotHomeEntryToChatMessage(sugEntry, {
      providerId: 'claude',
      suggestionsById: new Map([[suggestionRecord.suggestionId, suggestionRecord]]),
    })
    expect(sugMsg.metadata?.botHome?.entryId).toBe('e-sug')
    const toolResult = sugMsg.content.find((b) => b.type === 'tool_result')
    expect(toolResult?.type).toBe('tool_result')
    const parsed = parseNativeWidgetResult(toolResult?.type === 'tool_result' ? toolResult.summary : undefined)
    expect(parsed?.nativeType).toBe('task-suggestion')
    expect(parsed?.taskSuggestion).toMatchObject({
      suggestionId: 'sug-1',
      botId: 'bot-1',
      homeBound: true,
      state: 'launched',
      launchedRequestId: 'req-launch-1',
    })

    const appViewEntry = baseEntry({
      entryId: 'e-app',
      text: 'Live dashboard',
      sourceRef: { environmentId: 'env-mac', sessionId: 's-remote', messageId: 'm1', role: 'home' },
      appView: {
        viewId: 'view-1',
        appId: 'metrics',
        resourceUri: 'ui://metrics/dashboard',
        title: 'Cluster Metrics',
        environmentId: 'env-mac',
        sessionId: 's-remote',
        configGeneration: 2,
        configFingerprint: 'fp-1',
      },
      artifacts: [
        { artifactId: 'a1', kind: 'report', label: 'audit.md', path: '/tmp/audit.md' },
        { artifactId: 'a2', kind: 'file', label: 'missing.bin', summary: 'source offline' },
      ],
    })
    const appMsg = projectBotHomeEntryToChatMessage(appViewEntry, { providerId: 'claude', liveReveal: true })
    expect(appMsg.metadata?.botHome?.liveReveal).toBe(true)
    const appToolUse = appMsg.content.find((b) => b.type === 'tool_use')
    expect(appToolUse?.type === 'tool_use' ? appToolUse.app?.binding.node : null).toBe('env-mac')
    expect(appToolUse?.type === 'tool_use' ? appToolUse.app?.binding.session : null).toBe('s-remote')
    expect(appToolUse?.type === 'tool_use' ? appToolUse.app?.binding.configGeneration : null).toBe(2)
    expect(appToolUse?.type === 'tool_use' ? appToolUse.app?.binding.configFingerprint : null).toBe('fp-1')
    const textBlocks = appMsg.content.filter((b) => b.type === 'text').map((b) => (b.type === 'text' ? b.text : ''))
    expect(textBlocks.join('\n')).toContain('[audit.md](/tmp/audit.md)')
    expect(textBlocks.join('\n')).toContain('[Artifact unavailable: missing.bin: source offline]')

    const unavailableAppMsg = projectBotHomeEntryToChatMessage(
      baseEntry({
        entryId: 'e-app-gone',
        text: '',
        appView: {
          viewId: 'view-2',
          appId: 'metrics',
          resourceUri: 'ui://metrics/dashboard',
          title: 'Cluster Metrics',
          environmentId: 'env-mac',
          state: 'unavailable',
          unavailableReason: 'Remote host disconnected',
        },
      }),
      { providerId: 'claude' },
    )
    expect(unavailableAppMsg.content[0]).toEqual({
      type: 'text',
      text: '[App View unavailable: Cluster Metrics — Remote host disconnected]',
    })
  })

  it('previews an image-only upload without substituting the thumbnail for the original', () => {
    const image = projectBotHomeEntryToChatMessage(baseEntry({
      authorKind: 'user', text: '', attachments: [{
        id: 'a', name: 'photo.png', mimeType: 'image/png', previewUrl: 'data:image/jpeg;base64,AQID',
      }],
    }), { providerId: 'claude' })
    expect(image.content).toEqual([{ type: 'image', id: 'a', name: 'photo.png' }])
    expect(image.attachments?.[0]).toMatchObject({ id: 'a', preview: true, mimeType: 'image/jpeg', base64: 'AQID' })
  })

  it('projects user failed/unavailable attachments, quotes, and pending interactions cleanly', () => {
    const userMsg = projectBotHomeEntryToChatMessage(
      baseEntry({
        entryId: 'u1',
        authorKind: 'user',
        authorId: 'u',
        text: 'See error log',
        replyToEntryId: 'e-prev',
        quoteText: 'Option B',
        attachments: [
          { id: 'att-1', refId: 'ref-1', name: 'crash.log', mimeType: 'text/plain', status: 'unavailable', unavailableReason: 'Storage purged' },
        ],
      }),
      { providerId: 'claude' },
    )
    expect(userMsg.replyToEntryId).toBe('e-prev')
    expect(userMsg.quoteText).toBe('Option B')
    expect(userMsg.content[1]?.type === 'text' ? userMsg.content[1].text : '').toContain('Attachment unavailable: crash.log — Storage purged')

    const interactions = projectBotHomeInteractions([
      {
        questionId: 'perm-1',
        homeId: botHomeIdFor('bot-1'),
        botId: 'bot-1',
        ownerKind: 'session',
        ownerId: 's1',
        ownerRevision: 1,
        replyTarget: 's1',
        interactionKind: 'permission',
        toolName: 'Bash',
        prompt: 'Allow test run?',
        options: ['allow', 'allow_always', 'deny'],
        state: 'pending',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ])
    expect(interactions.pendingPermissions).toHaveLength(1)
    expect(interactions.pendingPermissions[0]?.allowAlwaysAllow).toBe(true)
  })
})
