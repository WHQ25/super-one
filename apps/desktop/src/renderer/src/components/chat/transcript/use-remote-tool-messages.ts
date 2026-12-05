import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { readableContent } from '@superone/shared/codex-content'
import type { ChatMessage, ContentBlock } from '@superone/shared/agent-types'
import { inlineBodyAddress, withToolBody, type ToolBodyAddress, type ToolBodyRef } from '@superone/shared/transcript-window/tool-body'
import { remoteToolBodies, windowToolBody } from '@/lib/tool-body-cache'

interface PendingBody { key: string; messageId: string; ref: ToolBodyRef }
/** `keys`: every body version the row refers to; `pending`: those not restored yet. */
interface Presented { row: ChatMessage; keys: string[]; pending: PendingBody[] }

/**
 * Restore before segmenting or grouping the turn: native galleries consume a widget result at turn level.
 * Restored blocks are held by body version, not by row object: a live turn arrives as a new row on
 * every delta, and must not paint its earlier large tool calls as omission notices again.
 */
function createHeld() {
  return {
    rows: new WeakMap<ChatMessage, Presented>(),
    seen: new WeakSet<ChatMessage>(),
    observed: new WeakSet<ContentBlock>(),
    bodies: new Map<string, ContentBlock>(),
    loading: new Set<string>(),
    failed: new Set<string>(),
  }
}

export function useRemoteToolMessages(messages: ChatMessage[], connectionId?: string, sessionId?: string | null) {
  // One cache per session: switching sessions starts from an empty one.
  const sessionKey = `${connectionId ?? ''}\0${sessionId ?? ''}`
  const [cache, setCache] = useState(() => ({ sessionKey, held: createHeld() }))
  if (cache.sessionKey !== sessionKey) setCache({ sessionKey, held: createHeld() })
  const { held } = cache
  const [revision, refresh] = useReducer(n => n + 1, 0)
  // The cache whose loads may still re-render this hook; a replaced or unmounted one may not.
  const liveHeld = useRef<object | null>(null)
  useEffect(() => {
    liveHeld.current = held
    return () => { if (liveHeld.current === held) liveHeld.current = null }
  }, [held])

  const presented = useMemo(() => {
    if (!connectionId || !sessionId) return null
    const used = new Set<string>()
    const list = messages.map((message) => {
      const cached = held.rows.get(message)
      const next = cached && !cached.pending.some(({ key }) => held.bodies.has(key) || held.failed.has(key))
        ? cached
        : present(message, connectionId, sessionId, held)
      held.rows.set(message, next)
      for (const key of next.keys) used.add(key)
      return next
    })
    // Only rows still in the window keep their bodies; the shared cache can restore the rest.
    for (const key of held.bodies.keys()) if (!used.has(key)) held.bodies.delete(key)
    return list
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `revision` re-runs this after an async load fills `held`, which the memo reads but cannot depend on
  }, [messages, connectionId, sessionId, held, revision])

  useEffect(() => {
    if (!connectionId || !sessionId || !presented) return
    for (const message of messages) {
      if (held.seen.has(message)) continue
      held.seen.add(message)
      for (const block of readableContent(message)) {
        if (windowToolBody(block) || !('toolUseId' in block) || held.observed.has(block)) continue
        held.observed.add(block)
        remoteToolBodies.rememberBlock(connectionId, sessionId, message.id, block)
      }
    }
    for (const { pending } of presented) {
      for (const { key, messageId, ref } of pending) {
        if (held.loading.has(key)) continue
        held.loading.add(key)
        void loadBlock(connectionId, sessionId, messageId, ref).then(
          (block) => { held.bodies.set(key, block) },
          () => { held.failed.add(key) }, // Keep the omission notice; reopening retries the read.
        ).finally(() => {
          held.loading.delete(key)
          if (liveHeld.current === held) refresh()
        })
      }
    }
  }, [messages, presented, connectionId, sessionId, held])

  return useMemo(() => presented ? presented.map(({ row }) => row) : messages, [presented, messages])
}

type Held = { bodies: Map<string, ContentBlock>; failed: Set<string> }

function present(message: ChatMessage, connectionId: string, sessionId: string, held: Held): Presented {
  const content = readableContent(message)
  const keys: string[] = []
  const pending: PendingBody[] = []
  let restored: ContentBlock[] | undefined
  for (const [index, block] of content.entries()) {
    const ref = windowToolBody(block)
    if (!ref) continue
    const key = JSON.stringify(inlineBodyAddress(message.id, ref))
    keys.push(key)
    let shown = held.bodies.get(key)
    if (!shown && !held.failed.has(key)) {
      const ready = peekBlock(connectionId, sessionId, message.id, ref)
      if (ready) held.bodies.set(key, shown = ready)
      else {
        pending.push({ key, messageId: message.id, ref })
        if (block.type === 'notice') shown = { ...block, loading: true }
      }
    }
    if (shown && shown !== block) (restored ??= [...content])[index] = shown
  }
  return { row: restored ? { ...message, content: restored } : message, keys, pending }
}

/** The block a body restores, and the separately addressed result it may still point to. */
function bodyBlock(messageId: string, ref: ToolBodyRef, text: string): { block: ContentBlock; result?: ToolBodyAddress } {
  const block: ContentBlock = ref.wholeBlock ? JSON.parse(text) : withToolBody(ref.head, text)
  if (block.type !== 'tool_result' || !block.remoteBody) return { block }
  const { remoteBody, ...head } = block
  return { block: head, result: inlineBodyAddress(messageId, { head, ...remoteBody }) }
}

function withSummary(block: ContentBlock, summary: string): ContentBlock {
  return block.type === 'tool_result' ? { ...block, summary } : block
}

function peekBlock(connectionId: string, sessionId: string, messageId: string, ref: ToolBodyRef): ContentBlock | undefined {
  const text = remoteToolBodies.peek(connectionId, sessionId, inlineBodyAddress(messageId, ref))
  if (text === undefined) return undefined
  const { block, result } = bodyBlock(messageId, ref, text)
  if (!result) return block
  const summary = remoteToolBodies.peek(connectionId, sessionId, result)
  return summary === undefined ? undefined : withSummary(block, summary)
}

async function loadBlock(connectionId: string, sessionId: string, messageId: string, ref: ToolBodyRef): Promise<ContentBlock> {
  const { block, result } = bodyBlock(messageId, ref, await remoteToolBodies.load(connectionId, sessionId, inlineBodyAddress(messageId, ref)))
  return result ? withSummary(block, await remoteToolBodies.load(connectionId, sessionId, result)) : block
}
