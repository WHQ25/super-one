import type { BuiltinCapabilityId } from './capability-prompt-tags'
import type { EnvironmentMentionCandidate } from './environment-mention'

/** Host-owned composer resources. Missing support never means controller resources. */
export interface MentionCatalog {
  capabilityIds: BuiltinCapabilityId[]
  /**
   * Capabilities whose tools this host forwards to its controlling desktop as Host Actions.
   * That desktop enables them from its own settings; other controllers ignore the field.
   */
  controllerCapabilityIds?: BuiltinCapabilityId[]
  apps: Array<{
    kind: 'miniapp' | 'desktop-app'
    path: string
    label: string
    aliases?: string[]
    iconDataUri?: string
  }>
  environments?: EnvironmentMentionCandidate[]
  /** True when this host's browser extension is connected. Older hosts omit it. */
  chromeBridgeConnected?: boolean
  /** Extension browser ids currently connected. Older hosts omit it and mean every Chromium bundle. */
  connectedBrowsers?: string[]
}
