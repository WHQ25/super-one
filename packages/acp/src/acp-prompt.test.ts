import { PNG_ATTACHMENT } from '@superone/shared/test-fixtures/attachments'
import { describe, expect, it } from 'vitest'
import { buildAcpPromptContent, buildAcpPromptContentAsync, extractFileMentions } from './acp-prompt'

describe('ACP prompt content', () => {
  it('buildAcpPromptContent includes text and images', async () => {
    const blocks = buildAcpPromptContent('hi', [PNG_ATTACHMENT])
    expect(blocks[0]).toEqual({ type: 'image', mimeType: 'image/png', data: PNG_ATTACHMENT.base64, uri: expect.stringMatching(/^file:\/\//) })
    expect(blocks[1]).toEqual({ type: 'text', text: expect.stringContaining('hi') })
    expect(blocks[1]!.text).toContain('shot.png')
  })

  it('extractFileMentions finds path-like mentions', () => {
    expect(extractFileMentions('see @src/main.ts and @agent')).toEqual(['src/main.ts'])
  })

  it('buildAcpPromptContentAsync embeds file resources', async () => {
    const blocks = await buildAcpPromptContentAsync('please read @foo.ts', {
      cwd: '/proj',
      readFile: async (abs) => abs.endsWith('foo.ts') ? 'export const x = 1' : null,
    })
    expect(blocks[0]).toMatchObject({ type: 'text', text: 'please read @foo.ts' })
    expect(blocks.some((b) => b.type === 'resource')).toBe(true)
    const res = blocks.find((b) => b.type === 'resource') as unknown as { resource: { text: string } }
    expect(res.resource.text).toBe('export const x = 1')
  })
})
