import { describe, expect, it } from 'vitest'
import { collectGeneratedImages, collectGeneratedMedia, coordinationToolBody, getToolDisplay, getToolVerb, isHiddenToolBlock } from './tool-display'
import type { ContentBlock } from '@superone/shared/agent-types'

describe('getToolVerb', () => {
  it('uses the same live Bash label as the desktop terminal row', () => {
    expect(getToolVerb('Bash')).toBe('Running')
  })

  it('treats Grok qualified MCP names as Running, same as mcp__ rows', () => {
    expect(getToolVerb('mcp__GitHub__list_issues')).toBe('Running')
    expect(getToolVerb('GitHub__list_issues')).toBe('Running')
  })

  it('resolves SuperOne variant server names to SuperOne glyphs', () => {
    expect(getToolDisplay('mcp__superone-dev__widget_show', {})).toEqual(
      getToolDisplay('mcp__superone__widget_show', {}),
    )
    expect(getToolDisplay('mcp__superone-alpha__browser_snapshot', {})).toEqual(
      getToolDisplay('mcp__superone__browser_snapshot', {}),
    )
  })
})

describe('native widget_show results — hide/collect contract', () => {
  const tool = 'mcp__superone__widget_show'
  const gallery = JSON.stringify({
    kind: 'native', nativeType: 'image-gallery', title: 'g',
    images: [{ id: 'g-0', type: 'image_generation', status: 'completed', savedPath: '/tmp/a.png' }],
  })
  const previewer = JSON.stringify({
    kind: 'native', nativeType: 'files-previewer', title: 'p', root: '/repo',
    files: [{ path: 'a.png', absolutePath: '/repo/a.png', name: 'a.png', kind: 'image' }],
  })
  const call = (id: string): ContentBlock => ({ type: 'tool_use', toolUseId: id, toolName: tool, input: '{}' })

  it('hides a gallery result (the turn-end gallery shows it) but keeps a previewer row (it renders in place)', () => {
    expect(isHiddenToolBlock(tool, gallery)).toBe(true)
    expect(isHiddenToolBlock(tool, previewer)).toBe(false)
  })

  it('collects gallery items at turn end and ignores a previewer, so the block is never drawn twice', () => {
    const results = new Map([['g', gallery], ['p', previewer]])
    const items = collectGeneratedImages([call('g'), call('p')], results)
    expect(items.map((i) => i.savedPath)).toEqual(['/tmp/a.png'])
  })

  it('hides and collects both images and videos from add-to-gallery', () => {
    const mixed = JSON.stringify({
      kind: 'native', nativeType: 'add-to-gallery', title: 'm',
      images: [{ id: 'm-img', type: 'image_generation', status: 'completed', savedPath: '/tmp/m.png' }],
      videos: [{ id: 'm-vid', type: 'video_generation', status: 'completed', savedPath: '/tmp/m.mp4' }],
    })
    expect(isHiddenToolBlock(tool, mixed)).toBe(true)
    const items = collectGeneratedMedia([call('m')], new Map([['m', mixed]]))
    expect(items.map((i) => i.savedPath)).toEqual(['/tmp/m.png', '/tmp/m.mp4'])
  })

  it('keeps media-gallery visible in place and excludes it from turn-end collection', () => {
    const mediaGallery = JSON.stringify({
      kind: 'native',
      nativeType: 'media-gallery',
      title: 'showcase',
      media: [
        { id: 'mg-0', type: 'image_generation', status: 'completed', savedPath: '/tmp/mg.png', note: 'shot' },
        { id: 'mg-1', type: 'audio_generation', status: 'completed', savedPath: '/tmp/mg.mp3', note: 'voice' },
      ],
    })
    expect(isHiddenToolBlock(tool, mediaGallery)).toBe(false)
    expect(collectGeneratedMedia([call('mg')], new Map([['mg', mediaGallery]]))).toEqual([])
  })

  it('keeps before-after visible in place and excludes it from turn-end collection', () => {
    const beforeAfter = JSON.stringify({
      kind: 'native',
      nativeType: 'before-after',
      title: 'ui diff',
      beforeAfter: {
        before: { savedPath: '/tmp/old.png', label: 'Before' },
        after: { savedPath: '/tmp/new.png', label: 'After' },
      },
    })
    expect(isHiddenToolBlock(tool, beforeAfter)).toBe(false)
    expect(collectGeneratedMedia([call('ba')], new Map([['ba', beforeAfter]]))).toEqual([])
  })

  it('collects generated images from an Agent subagent block without hiding the SubagentBlock', () => {
    const subagentBlock: ContentBlock = {
      type: 'tool_use',
      toolUseId: 'sub-img-1',
      toolName: 'Agent',
      input: JSON.stringify({
        subagent_type: 'image-generator',
        description: 'Test Image Generator',
        prompt: 'Minimalist neon cat icon',
      }),
    }
    const subagentResult = JSON.stringify({
      subagent_id: '4852c4a5',
      output_file: '/tmp/transcript.jsonl',
      status: 'generated',
      savedPaths: ['/tmp/neon_cat.jpg'],
      provider: 'antigravity',
    })
    expect(collectGeneratedImages([subagentBlock], new Map([['sub-img-1', 'done']]))).toEqual([
      {
        id: 'sub-img-1',
        type: 'image_generation',
        status: 'in_progress',
        revisedPrompt: 'Minimalist neon cat icon',
      },
    ])
    expect(isHiddenToolBlock('Agent', subagentResult)).toBe(false)
    const items = collectGeneratedImages([subagentBlock], new Map([['sub-img-1', subagentResult]]))
    expect(items).toEqual([
      {
        id: 'sub-img-1-0',
        type: 'image_generation',
        status: 'completed',
        savedPath: '/tmp/neon_cat.jpg',
        revisedPrompt: 'Minimalist neon cat icon',
        params: [{ key: 'provider', value: 'antigravity' }],
      },
    ])
  })

  it('collects the images a SendMessage call woke a subagent to save, in that turn', () => {
    const call: ContentBlock = {
      type: 'tool_use',
      toolUseId: 'send-1',
      toolName: 'SendMessage',
      input: JSON.stringify({ to: 'sub-1', message: 'Move the headset left' }),
    }
    const receipt = 'Message sent to "sub-1".'
    const result = (extra: object): ContentBlock => ({ type: 'tool_result', toolUseId: 'send-1', summary: receipt, ...extra })
    const results = new Map([['send-1', receipt]])

    expect(collectGeneratedMedia([call, result({})], results)).toEqual([])
    expect(collectGeneratedMedia([call, result({ savedImagePaths: ['/tmp/desk_edited.jpg'] })], results)).toEqual([
      { id: 'send-1-0', type: 'image_generation', status: 'completed', savedPath: '/tmp/desk_edited.jpg' },
    ])
  })
})

describe('coordination tool rows', () => {
  const receipt = '{"success":true,"message":"Message queued for delivery to worker at its next tool round."}'

  it('opens a sent message on the words that were sent, not the delivery receipt', () => {
    expect(coordinationToolBody('SendMessage', { to: 'worker', message: 'Run the suite.' }, receipt)).toBe('Run the suite.')
    expect(coordinationToolBody('SendMessage', {}, receipt)).toBe('Message queued for delivery to worker at its next tool round.')
    expect(coordinationToolBody('SendMessage', {}, 'not json')).toBeNull()
    expect(coordinationToolBody('Bash', { message: 'x' }, receipt)).toBeNull()
  })

  it('draws worktree moves with the branch glyph and a path relative to the session', () => {
    expect(getToolDisplay('EnterWorktree', { path: '/repo/.claude/worktrees/probe' }, '/repo')).toEqual({ icon: 'git-branch', summary: '.claude/worktrees/probe' })
    expect(getToolDisplay('ExitWorktree', { action: 'keep' })).toEqual({ icon: 'git-branch', summary: 'keep' })
  })
})

describe('session timer tool rows', () => {
  it('summarizes Claude cron and wakeup calls from their input', () => {
    expect(getToolDisplay('CronCreate', { cron: '*/30 * * * *', prompt: 'check CI', recurring: true })).toEqual({ icon: 'clock', summary: '*/30 * * * * · check CI' })
    expect(getToolDisplay('CronCreate', { cron: '0 9 17 10 *', prompt: 'remind me', recurring: false }).summary).toBe('0 9 17 10 * · once · remind me')
    expect(getToolDisplay('ScheduleWakeup', { delaySeconds: 1200, reason: 'watching CI', prompt: '<<autonomous-loop-dynamic>>' }).summary).toBe('in 20m 0s · watching CI')
    expect(getToolDisplay('ScheduleWakeup', { stop: true }).summary).toBe('stop loop')
    expect(getToolDisplay('CronDelete', { id: '8e709dd2' })).toEqual({ icon: 'clock', summary: '8e709dd2' })
    expect(getToolDisplay('CronList', {})).toEqual({ icon: 'clock', summary: '' })
  })

  it('summarizes Grok scheduler calls with the same row shape', () => {
    expect(getToolDisplay('SchedulerCreate', { interval: '10m', prompt: 'poll deploy' }).summary).toBe('every 10m · poll deploy')
    expect(getToolDisplay('SchedulerCreate', { task_id: 'job-1', interval: '1h' }).summary).toBe('job-1 · every 1h')
    expect(getToolDisplay('SchedulerDelete', { id: 'job-1' }).summary).toBe('job-1')
  })

  it('shows a progress verb while the call streams', () => {
    expect(getToolVerb('CronCreate')).toBe('Scheduling')
    expect(getToolVerb('ScheduleWakeup')).toBe('Scheduling wakeup')
  })
})
