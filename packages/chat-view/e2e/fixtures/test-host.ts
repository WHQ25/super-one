import type { HostOutbound, TranscriptWindowPage } from '../../src/protocol'

/** A native request the chat view posts through `ReactNativeWebView`. */
export type NativeRequest = Extract<HostOutbound, { type: 'requestNative' }>

/**
 * The globals specs install on the chat view's window to stand in for the
 * native host. Type-only: use as `window as unknown as TestHost` inside
 * `page.evaluate` / `addInitScript` callbacks, which run in the browser.
 */
export interface TestHost<Call = string> {
  __applyHost(value: unknown): void
  ReactNativeWebView: { postMessage(raw: string): void }
  /** The native actions requested, or the whole requests when a spec needs their payloads. */
  calls: Call[]
  requests: NativeRequest[]
  /** Held native results, applied when the spec releases them. */
  responses: unknown[]
  copied: string[]
  finishEarlier(): void
  finishPage(error?: string): void
  lastResult: TranscriptWindowPage | undefined
  rows: { id: string }[]
  index: unknown
  holdWindow: boolean | undefined
  failWindow: boolean | undefined
  holdIndex: boolean | undefined
  failIndex: boolean | undefined
}
