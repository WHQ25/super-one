import { describe, expect, it, vi } from 'vitest'
import { createChatWebViewChannel } from './chat-webview-channel'

const planApproval = { type: 'requestNative', requestId: 'native-1', action: 'codexPlanApproval', payload: { approved: true } }

function open() {
  const deliver = vi.fn()
  const channel = createChatWebViewChannel()
  const receive = (raw: string) => channel.receive(raw, deliver)
  const ready = JSON.stringify({ type: 'ready' })
  expect(receive(ready)).toBe(ready)
  const token = deliver.mock.calls[0]![0].token as string
  return { channel, receive, deliver, token }
}

describe('chat WebView channel', () => {
  it('issues a secret on ready and passes only messages that carry it', () => {
    const { receive, deliver, token } = open()
    expect(deliver).toHaveBeenCalledWith({ type: 'channelToken', token })
    expect(token).toMatch(/^[0-9a-f]{32}$/)
    const signed = JSON.stringify({ ...planApproval, channel: token })
    expect(receive(signed)).toBe(signed)
  })

  it('drops a plan approval forged by a frame inside the chat document', () => {
    const { receive } = open()
    // Before the gate, a widget calling webkit.messageHandlers / ReactNativeWebView reached RN.
    expect(receive(JSON.stringify(planApproval))).toBeNull()
    expect(receive(JSON.stringify({ ...planApproval, channel: 'guess' }))).toBeNull()
  })

  it('does not reissue the secret to a forged ready or accept a late boot error', () => {
    const { receive, deliver } = open()
    expect(receive(JSON.stringify({ type: 'ready' }))).toBeNull()
    expect(receive(JSON.stringify({ type: 'error', fatal: true, message: 'x' }))).toBeNull()
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('accepts boot messages again after the main frame loads a new document', () => {
    const { channel, receive, deliver, token } = open()
    const error = JSON.stringify({ type: 'error', fatal: true, message: 'boot failed' })
    channel.reset()
    expect(receive(JSON.stringify({ ...planApproval, channel: token }))).toBeNull()
    expect(receive(error)).toBe(error)
    expect(receive(JSON.stringify({ type: 'ready' }))).not.toBeNull()
    expect(deliver.mock.calls[1]![0].token).not.toBe(token)
  })

  it('drops messages that are not JSON objects', () => {
    const { receive } = open()
    expect(receive('not json')).toBeNull()
    expect(receive('null')).toBeNull()
  })
})
