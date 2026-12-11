import { describe, expect, it } from 'vitest'
import { serializeComposerDocument } from './serializeComposerDocument'

const sessionChip = (attrs: Record<string, unknown>) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'see' }, { type: 'mention', attrs: { kind: 'session', value: 's-1', displayName: 'Prior', ...attrs } }] }],
})
const environmentIdOf = (connectionId: string) => ({ local: 'env-desk', 'c-node': 'env-node' } as Record<string, string>)[connectionId]

describe('serializeComposerDocument session chips', () => {
  it('names the machine a session chip was taken from, whatever machine the draft runs on', () => {
    const { segments, mentions } = serializeComposerDocument(sessionChip({ hostConnectionId: 'c-node' }), '', [], environmentIdOf)
    expect(segments).toEqual([{ text: 'see <superone-session><title>Prior</title><sessionId>s-1</sessionId><environmentId>env-node</environmentId></superone-session>', isPaste: false }])
    expect(mentions).toEqual([expect.objectContaining({ hostConnectionId: 'c-node', environmentId: 'env-node' })])
  })

  it('leaves the host out while it is unknown, and for chips that never recorded one', () => {
    const tag = 'see <superone-session><title>Prior</title><sessionId>s-1</sessionId></superone-session>'
    expect(serializeComposerDocument(sessionChip({ hostConnectionId: 'c-gone' }), '', [], environmentIdOf).segments[0]).toEqual({ text: tag, isPaste: false })
    expect(serializeComposerDocument(sessionChip({}), '', [], environmentIdOf).segments[0]).toEqual({ text: tag, isPaste: false })
  })
})
