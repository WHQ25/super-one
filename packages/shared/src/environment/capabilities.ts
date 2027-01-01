import type { AdvertisedHarnessId } from './harness-installation'
import type { OfferedCapability } from './capability-registry'

/**
 * What an environment can do, as it reports it — never inferred from version
 * strings. A client gates a feature on the RPC methods the environment
 * serves; absence means unsupported.
 */
export interface EnvironmentCapabilities {
  /** Every RPC method this environment serves. */
  methods: string[]
  /** A transcript window can return the desktop session header in the same read. */
  transcriptWindowHeader?: true
  /**
   * Harnesses this environment can host. Concrete ids only on the way out.
   * Incoming payloads may still list legacy `acp` (Grok unless an agent id says otherwise).
   */
  harnessIds: AdvertisedHarnessId[]
  /**
   * After cold node restart, Sessions remain usable and later turns may resume
   * from durable provider metadata when the Harness supports it.
   */
  coldSessionResume: boolean
  /** In-flight turn reattach across graceful node restart (provider-specific). */
  turnReattach: boolean
  /**
   * Host Action channel v1: durable poll/claim/respond for controller-side tools
   * (browser automation, computer use). Session-scoped grants (e.g. browser.read)
   * are stamped on session.create separately.
   */
  hostActionV1: boolean
  /**
   * Loopback tunnel v1: the controller's built-in browser can open TCP streams
   * to this environment's own loopback ports over the node connection
   * (`loopback-tunnel.ts`). Absent when the host does not offer it or has it
   * switched off.
   */
  loopbackTunnelV1?: true
  /**
   * The loopback tunnel also serves an HTTP/2 proxy stream (`{ proxy: 'h2c' }`):
   * the controller's browser multiplexes every loopback request on it, so a
   * plain-HTTP dev server is not held to HTTP/1.1's few connections. Only
   * alongside `loopbackTunnelV1`.
   */
  loopbackH2ProxyV1?: true
  /**
   * A paired mesh member may report the steps by which it passes this host's
   * capabilities on (`mesh.offers` `passedOn`), and this host admits their
   * receivers over mesh channels of their own. Absent on hosts that predate
   * it: a receiver's calls then go through that member one by one.
   */
  passedOnGrantsV1?: true
  /**
   * A bot's own sessions here get `room_send` and `room_read`, answered by the
   * desktop the bot lives on (docs/features/bots.md §On a paired node). Absent
   * on hosts that predate them: a seat there reads only what its turn carries.
   */
  botRoomTools?: true
  /**
   * This node takes `bot.setPaused` from the desktop a bot lives on: a paused
   * bot's sessions take no turn of their own here and its running work
   * sessions are stopped (docs/features/bots.md §Pausing a bot). Absent on
   * hosts that predate it: a pause there only switches the bot's routines off.
   */
  botPause?: true
  botExplicitHome?: true
  /**
   * Capabilities this environment offers, with availability. Absent on peers
   * that predate the field; clients treat absence as unknown, not as none.
   */
  offered?: OfferedCapability[]
}

/**
 * Whether the environment serves `method`; false while its capabilities are
 * unknown, and for a descriptor a release before method lists cached.
 */
export function servesMethod(capabilities: Partial<Pick<EnvironmentCapabilities, 'methods'>> | undefined, method: string): boolean {
  return capabilities?.methods?.includes(method) ?? false
}

/** This desktop's own environment: the window calls its host in-process, not by method. */
export const LOCAL_ENVIRONMENT_CAPABILITIES: EnvironmentCapabilities = {
  methods: [],
  harnessIds: ['claude', 'codex', 'acp-grok', 'acp-antigravity', 'opencode'],
  coldSessionResume: true,
  turnReattach: false,
  hostActionV1: true,
}
