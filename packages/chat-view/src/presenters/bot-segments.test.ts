import { describe, expect, it } from 'vitest'
import type { ContentBlock } from '@superone/shared/agent-types'
import type { GroupContentResult } from './groupContent'
import { buildBotDmSegments, buildRoomBotSegments } from './bot-segments'

function emptyGrouped(): Pick<GroupContentResult, 'toolAppMap' | 'toolResultMap' | 'resultTitleMap'> {
  return {
    toolAppMap: new Map(),
    toolResultMap: new Map(),
    resultTitleMap: new Map(),
  }
}

describe('bot-segments', () => {
  it('uses message.id directly for single-segment messages without legacyMessageId', () => {
    const dm = buildBotDmSegments({
      messageId: 'm-1',
      content: [{ type: 'text', text: 'Only one bubble.' }],
      grouped: emptyGrouped(),
    })
    expect(dm).toHaveLength(1)
    expect(dm[0]?.segmentId).toBe('m-1')
    expect(dm[0]?.legacyMessageId).toBeUndefined()
    expect(dm[0]?.speakText).toBe('Only one bubble.')

    const room = buildRoomBotSegments('r-1', 'Single room reply.')
    expect(room).toHaveLength(1)
    expect(room[0]?.segmentId).toBe('r-1')
    expect(room[0]?.legacyMessageId).toBeUndefined()
    expect(room[0]?.speakText).toBe('Single room reply.')
  })

  it('assigns deterministic segmentIds and legacyMessageId fallback for multi-segment messages', () => {
    const grouped = emptyGrouped()
    grouped.toolResultMap.set(
      't-fp',
      JSON.stringify({
        kind: 'native',
        nativeType: 'files-previewer',
        title: 'Deliverables',
        root: '/tmp',
        files: [{ path: 'shot.png', absolutePath: '/tmp/shot.png', name: 'shot.png', kind: 'image', note: 'Main shot' }],
      }),
    )
    grouped.toolResultMap.set(
      't-mg',
      JSON.stringify({
        kind: 'native',
        nativeType: 'media-gallery',
        title: 'Renders',
        media: [
          { id: 'img-1', type: 'image_generation', status: 'completed', savedPath: '/tmp/render.png', note: 'Hero' },
          { id: 'vid-1', type: 'video_generation', status: 'completed', savedPath: '/tmp/clip.mp4' },
        ],
      }),
    )
    grouped.toolResultMap.set(
      't-ba',
      JSON.stringify({
        kind: 'native',
        nativeType: 'before-after',
        title: 'Header Diff',
        beforeAfter: {
          before: { savedPath: '/tmp/old.png', label: 'Old' },
          after: { savedPath: '/tmp/new.png', label: 'New' },
          note: 'Aligned buttons',
        },
      }),
    )

    const content: ContentBlock[] = [
      { type: 'text', text: 'Intro text\n\n| A | B |\n| --- | --- |\n| 1 | 2 |' },
      { type: 'tool_use', toolUseId: 't-fp', toolName: 'mcp__superone__widget_show', input: '{}' },
      { type: 'tool_use', toolUseId: 't-mg', toolName: 'mcp__superone__widget_show', input: '{}' },
      { type: 'tool_use', toolUseId: 't-ba', toolName: 'mcp__superone__widget_show', input: '{}' },
      { type: 'tool_use', toolName: 'mcp__superone__widget_show', input: JSON.stringify({ title: 'Status Chart' }) } as unknown as ContentBlock,
      { type: 'text', text: 'Closing summary' },
    ]

    const segments = buildBotDmSegments({
      messageId: 'm-multi',
      content,
      grouped,
    })

    expect(segments.map((s) => s.segmentId)).toEqual([
      'm-multi::seg:0:0',
      'm-multi::seg:0:1',
      'm-multi::tool:t-fp',
      'm-multi::tool:t-mg',
      'm-multi::tool:t-ba',
      'm-multi::tool:idx-3',
      'm-multi::seg:1:0',
    ])

    expect(segments.map((s) => s.legacyMessageId)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'm-multi',
    ])

    expect(segments[0]?.speakText).toBe('Intro text')
    expect(segments[1]?.speakText).toBeUndefined()
    expect(segments[2]?.speakText).toBeUndefined()
    expect(segments[2]?.forwardContent).toBe('Deliverables\n[shot.png](/tmp/shot.png) - Main shot')
    expect(segments[3]?.forwardContent).toBe('Renders\n![render.png](/tmp/render.png) - Hero\n[clip.mp4](/tmp/clip.mp4)')
    expect(segments[4]?.forwardContent).toBe('Header Diff\n![Old](/tmp/old.png)\n![New](/tmp/new.png)\nAligned buttons')
    expect(segments[5]?.forwardContent).toBe('[Widget: Status Chart]')
    expect(segments[6]?.speakText).toBe('Closing summary')
  })

  it('falls back legacyMessageId to the last segment when there is no prose segment', () => {
    const room = buildRoomBotSegments('r-media', '![one](/tmp/1.png)\n\n![two](/tmp/2.png)')
    expect(room.map((s) => s.segmentId)).toEqual(['r-media::seg:0:0', 'r-media::seg:0:1'])
    expect(room.map((s) => s.legacyMessageId)).toEqual([undefined, 'r-media'])
    expect(room.every((s) => s.speakText === undefined)).toBe(true)
  })
})
