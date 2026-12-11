import { describe, expect, it } from 'vitest'
import { serializeComposerDocument } from './serializeComposerDocument'

const sessionChip = (attrs: Record<string, unknown>) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'see' }, { type: 'mention', attrs: { kind: 'session', value: 's-1', displayName: 'Prior', ...attrs } }] }],
})

describe('serializeComposerDocument session chips', () => {
  it('names the host of a session on another machine', () => {
    const { segments } = serializeComposerDocument(sessionChip({ environmentId: 'env-mbp' }), '', [])
    expect(segments).toEqual([{ text: 'see <superone-session><title>Prior</title><sessionId>s-1</sessionId><environmentId>env-mbp</environmentId></superone-session>', isPaste: false }])
  })

  it('keeps a same-host chip as before', () => {
    const { segments } = serializeComposerDocument(sessionChip({}), '', [])
    expect(segments).toEqual([{ text: 'see <superone-session><title>Prior</title><sessionId>s-1</sessionId></superone-session>', isPaste: false }])
  })
})
