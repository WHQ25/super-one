import { describe, expect, it } from 'vitest'
import { inboundApiKeys, inboundKeyMatches, isAuthorizedInboundRequest } from './inbound-auth'

const KEY = 'proxy-key-0123456789'

describe('isAuthorizedInboundRequest', () => {
  it('accepts a matching Bearer token', () => {
    expect(isAuthorizedInboundRequest({ authorization: `Bearer ${KEY}` }, KEY)).toBe(true)
  })

  it('accepts a matching x-api-key or api-key header', () => {
    expect(isAuthorizedInboundRequest({ 'x-api-key': KEY }, KEY)).toBe(true)
    expect(isAuthorizedInboundRequest({ 'api-key': KEY }, KEY)).toBe(true)
  })

  it('rejects a request without a key', () => {
    expect(isAuthorizedInboundRequest({}, KEY)).toBe(false)
    expect(isAuthorizedInboundRequest({ authorization: 'Bearer ' }, KEY)).toBe(false)
  })

  it('rejects a key of the same length that differs', () => {
    const wrong = `${KEY.slice(0, -1)}x`
    expect(isAuthorizedInboundRequest({ authorization: `Bearer ${wrong}` }, KEY)).toBe(false)
    expect(isAuthorizedInboundRequest({ 'x-api-key': wrong }, KEY)).toBe(false)
  })

  it('rejects a key of a different length without throwing', () => {
    expect(() => isAuthorizedInboundRequest({ 'x-api-key': `${KEY}-longer` }, KEY)).not.toThrow()
    expect(isAuthorizedInboundRequest({ 'x-api-key': `${KEY}-longer` }, KEY)).toBe(false)
    expect(isAuthorizedInboundRequest({ 'x-api-key': 'short' }, KEY)).toBe(false)
  })

  it('accepts the request when any presented header carries the key', () => {
    expect(isAuthorizedInboundRequest({ authorization: 'Bearer other-token', 'x-api-key': KEY }, KEY)).toBe(true)
  })

  it('never matches an empty expected key', () => {
    expect(inboundKeyMatches('', '')).toBe(false)
    expect(isAuthorizedInboundRequest({ authorization: 'Bearer x' }, '')).toBe(false)
  })
})

describe('inboundApiKeys', () => {
  it('reads Bearer, x-api-key and api-key in that order', () => {
    expect(inboundApiKeys({ authorization: 'bearer a', 'x-api-key': ' b ', 'api-key': 'c' })).toEqual(['a', 'b', 'c'])
  })

  it('ignores non-Bearer authorization schemes', () => {
    expect(inboundApiKeys({ authorization: 'Basic abc' })).toEqual([])
  })
})
