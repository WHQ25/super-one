/**
 * A bot's managed sandbox (docs/features/bots.md §In a sandbox): a container
 * or microVM this desktop starts, running a SuperOne node it pairs with. The
 * bot's sessions run there as on any paired node, with credentials signed in
 * inside the sandbox and nothing taken from this machine but the bot's home.
 */

/** Docker Sandboxes (`sbx`, a microVM per sandbox) where installed, else a plain container. */
export type BotSandboxBackendId = 'sbx' | 'docker' | 'podman'

export type BotSandboxState =
  /** No sandbox backend is installed on this machine. */
  | 'backend-missing'
  | 'stopped'
  | 'starting'
  | 'running'
  | 'error'

export interface BotSandboxView {
  state: BotSandboxState
  backend?: BotSandboxBackendId
  /** The node's port on this machine's loopback. */
  port?: number
  /** The paired node's environment id, once it has paired. */
  environmentId?: string
  /** The display's noVNC page, for a running sandbox with a GUI. */
  guiUrl?: string
  error?: string
}

/** The node's port inside the sandbox. */
export const SANDBOX_NODE_PORT = 7788
/** noVNC inside a GUI sandbox. */
export const SANDBOX_GUI_PORT = 6080

/** A new sandbox name for `computer.environmentId` (see `parseBotSpec`). */
export function newSandboxName(random: string): string {
  return `superone-bot-${random.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 12)}`
}
