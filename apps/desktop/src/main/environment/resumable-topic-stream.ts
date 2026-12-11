import type { TopicSubscribeInput } from '@superone/shared/environment'
import type { RpcStreamHandlers } from '@superone/shared/environment/rpc-connection'
import type { TopicRef } from '@superone/shared/environment/topics'
import type { RemoteTopicStream } from './remote-topic-followers'

type SubscribeInput = Omit<TopicSubscribeInput, 'subscriptionId'>
type Open = (input: SubscribeInput, handlers: RpcStreamHandlers) => Promise<RemoteTopicStream>

/** A reader waiting for its node's feed: `resume` once it is back, `end` when the node is gone for good. */
export interface ParkedTopicReader {
  resume(): void
  end(error: Error): void
}

const WORKSPACE_KINDS = new Set<TopicRef['kind']>(['sessionList', 'projects', 'drafts', 'environment', 'terminalList'])

/**
 * Whether a reader follows workspace topics only. Those resume from their own
 * versions; a session or terminal reader recovers by reading its snapshot again.
 */
export function followsWorkspaceOnly(topics: readonly TopicRef[]): boolean {
  return topics.length > 0 && topics.every(topic => WORKSPACE_KINDS.has(topic.kind))
}

/**
 * A routed reader of a node's workspace topics that outlives the node's shared
 * feed. When the feed ends, the reader parks until the host follows the node
 * again, then rejoins from the position it last delivered: the node replays the
 * list changes it missed, or sends a snapshot. The reader downstream sees one
 * stream; its `onEnd` runs only when the node is gone for good.
 */
export async function openResumableTopicStream(
  open: Open,
  input: SubscribeInput,
  handlers: RpcStreamHandlers,
  park: (reader: ParkedTopicReader) => () => void,
): Promise<RemoteTopicStream> {
  let topics = input.topics
  let position = input
  let current: RemoteTopicStream | null = null
  let closed = false
  let unpark: (() => void) | null = null
  let attempt = 0

  const wait = () => {
    if (closed) return
    unpark = park({
      resume: () => { unpark = null; void join().catch(wait) },
      end: (error) => { unpark = null; if (!closed) { closed = true; handlers.onEnd(error) } },
    })
  }
  const join = async (): Promise<RemoteTopicStream> => {
    const mine = ++attempt
    let joined: RemoteTopicStream | null = null
    const stream = await open({ ...position, topics }, {
      ...handlers,
      onEnd: () => {
        // An end while joining rejects the join; only an established stream parks here.
        if (mine !== attempt || !joined || current !== joined) return
        position = { ...position, ...joined.position() }
        current = null
        wait()
      },
    })
    if (closed) { stream.close(); throw new Error('topic stream closed') }
    joined = current = stream
    return stream
  }

  await join()
  return {
    close: () => {
      closed = true
      unpark?.()
      unpark = null
      current?.close()
      current = null
    },
    // A parked reader takes its new topics when it rejoins.
    update: async next => { topics = next; await current?.update(next) },
    position: () => current?.position() ?? {
      afterSequence: position.afterSequence, epoch: position.epoch,
      versions: { ...position.versions }, topicCursors: { ...position.topicCursors },
    },
  }
}
