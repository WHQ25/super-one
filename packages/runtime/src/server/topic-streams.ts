import type { TerminalEvent } from '@superone/shared/agent-types'
import type { DraftChangedEvent } from '@superone/shared/environment/draft-rpc'
import { withoutDraftAttachmentBytes } from '@superone/shared/environment/draft-content'
import { TERMINAL_LIST_EVENT_TYPES, TOPIC_WILDCARD, type TopicRef } from '@superone/shared/environment/topics'
import type { MiniAppHostsTopicPayload } from '@superone/shared/environment/miniapp-rpc'
import type { MiniAppHostInfo, MiniAppHostLogEvent } from '@superone/shared/miniapp-types'
import { miniAppInstanceId } from '@superone/shared/miniapp-url'
import type { MiniAppEventDelivery } from '../miniapp/runtime'
import type { EventStreamHandle } from './event-stream'
import { DRAFT_SAVE_INTERVAL_MS } from '../stream/delivery-policy'
export { DRAFT_SAVE_INTERVAL_MS } from '../stream/delivery-policy'

/**
 * Topics a host publishes from its own ports rather than its event log:
 * terminals and drafts. Each stream part follows its kinds of a stream's
 * topics and changes with them.
 */

/** A host's terminal events as a stream follows them (`TerminalsPort.onEvent`). */
export interface TerminalEventSource {
  onEvent(listener: (event: TerminalEvent) => void): () => void
}

/**
 * The terminal topics of one stream: each event of a followed terminal, and
 * list changes while it follows `terminalList`. Output is ordered by its
 * sequence; a reader resumes from `terminal.attach` (snapshot plus the
 * sequence it covers) and applies output above that sequence.
 */
export function openTerminalStream(opts: {
  source: TerminalEventSource
  environmentId: string
  topics: readonly TopicRef[]
  push: (event: TerminalEvent) => void
}): EventStreamHandle {
  let terminals = new Set<string>()
  let list = false
  const setTopics = (topics: readonly TopicRef[]) => {
    terminals = new Set()
    list = false
    for (const topic of topics) {
      if (topic.environmentId !== opts.environmentId) continue
      if (topic.kind === 'terminal') terminals.add(topic.terminalId)
      if (topic.kind === 'terminalList') list = true
    }
  }
  setTopics(opts.topics)
  const off = opts.source.onEvent((event) => {
    const terminalId = 'terminalId' in event ? event.terminalId : undefined
    if (!terminalId) return
    const followed = terminals.has(terminalId) || terminals.has(TOPIC_WILDCARD)
    if (followed || (list && TERMINAL_LIST_EVENT_TYPES.has(event.type))) opts.push(event)
  })
  return { setTopics, close: off }
}

/** A host's draft changes (`DraftControl.watch`). */
export interface DraftEventSource {
  watch(listener: (event: DraftChangedEvent) => void): () => void
}

/**
 * The `drafts` topic of one stream, without attachment bytes (a composer reads
 * them with `draft.open`). With `throttleSaves` a draft's autosaves go out at
 * most once per {@link DRAFT_SAVE_INTERVAL_MS}, latest first: rows only need to
 * catch up, and lease or delete changes go out at once, replacing a save still
 * waiting.
 */
export function openDraftStream(opts: {
  source: DraftEventSource
  environmentId: string
  topics: readonly TopicRef[]
  throttleSaves: boolean
  push: (event: DraftChangedEvent) => void
}): EventStreamHandle {
  let following = false
  const pending = new Map<string, { event: DraftChangedEvent; timer: ReturnType<typeof setTimeout> }>()
  const cancel = (draftId: string) => {
    clearTimeout(pending.get(draftId)?.timer)
    pending.delete(draftId)
  }
  const send = (event: DraftChangedEvent) => opts.push(event.draft ? { ...event, draft: withoutDraftAttachmentBytes(event.draft) } : event)
  const setTopics = (topics: readonly TopicRef[]) => {
    following = topics.some((topic) => topic.kind === 'drafts' && topic.environmentId === opts.environmentId)
    if (!following) for (const draftId of [...pending.keys()]) cancel(draftId)
  }
  setTopics(opts.topics)
  const off = opts.source.watch((event) => {
    if (!following) return
    if (!opts.throttleSaves || event.reason !== 'saved') {
      cancel(event.draftId)
      send(event)
      return
    }
    const queued = pending.get(event.draftId)
    if (queued) {
      queued.event = event
      return
    }
    const timer = setTimeout(() => {
      const latest = pending.get(event.draftId)
      pending.delete(event.draftId)
      if (latest) send(latest.event)
    }, DRAFT_SAVE_INTERVAL_MS)
    pending.set(event.draftId, { event, timer })
  })
  return {
    setTopics,
    close: () => {
      off()
      for (const draftId of [...pending.keys()]) cancel(draftId)
    },
  }
}

export function openMiniAppHostsStream(opts: {
  source: {
    onHostsChanged?(listener: (hosts: MiniAppHostInfo[]) => void): () => void
    onHostLog?(listener: (log: MiniAppHostLogEvent) => void): () => void
  }
  environmentId: string
  topics: readonly TopicRef[]
  push: (event: MiniAppHostsTopicPayload) => void
}): EventStreamHandle {
  let following = false
  const setTopics = (topics: readonly TopicRef[]) => {
    following = topics.some((topic) => topic.kind === 'miniappHosts' && topic.environmentId === opts.environmentId)
  }
  setTopics(opts.topics)
  const offHosts = opts.source.onHostsChanged?.((hosts) => {
    if (following) opts.push({ type: 'miniapp_hosts_changed', hosts })
  })
  const offLog = opts.source.onHostLog?.((log) => {
    if (following) opts.push({ type: 'miniapp_host_log', log })
  })
  return {
    setTopics,
    close: () => {
      offHosts?.()
      offLog?.()
    },
  }
}

export function openMiniAppEventsStream(opts: {
  source: { onEvent(listener: (delivery: MiniAppEventDelivery) => void): () => void }
  environmentId: string
  topics: readonly TopicRef[]
  push: (instanceId: string, event: MiniAppEventDelivery['event']) => void
}): EventStreamHandle {
  let instances = new Set<string>()
  const setTopics = (topics: readonly TopicRef[]) => {
    instances = new Set()
    for (const topic of topics) {
      if (topic.kind === 'miniapp' && topic.environmentId === opts.environmentId) {
        instances.add(topic.instanceId)
      }
    }
  }
  setTopics(opts.topics)
  const off = opts.source.onEvent((delivery) => {
    const instanceId = miniAppInstanceId(delivery.projectId, delivery.appId)
    if (!instances.has(instanceId)) return
    opts.push(instanceId, delivery.event)
  })
  return { setTopics, close: off }
}

/** One handle over a stream's parts: topic changes and close reach each. */
export function combineStreams(...parts: Array<EventStreamHandle | null>): EventStreamHandle {
  const live = parts.filter((part): part is EventStreamHandle => part !== null)
  return {
    setTopics: (topics) => { for (const part of live) part.setTopics(topics) },
    close: () => { for (const part of live) part.close() },
  }
}
