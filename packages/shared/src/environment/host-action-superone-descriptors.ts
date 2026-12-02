/** Remote Host Action catalog. Family modules preserve the desktop tool order.
 * Shared description constants prevent prompt drift; parity tests guard schemas. */
import { INTERACTION_MEMORY_TOOL_DEFS } from '../interaction-memory'
import { HOST_ACTION_COLLABORATION_DESCRIPTORS } from './host-action-collaboration-descriptors'
import { HOST_ACTION_SETUP_DESCRIPTORS } from './host-action-setup-descriptors'
import { HOST_ACTION_ARCHIVE_DESCRIPTORS } from './host-action-archive-descriptors'
import { HOST_ACTION_MEDIA_DESCRIPTORS } from './host-action-media-descriptors'
import { HOST_ACTION_SPEECH_DESCRIPTORS } from './host-action-speech-descriptors'
import { HOST_ACTION_BROWSER_DESCRIPTORS } from './host-action-browser-descriptors'
import { HOST_ACTION_MINIAPP_DESCRIPTORS } from './host-action-miniapp-descriptors'
import { HOST_ACTION_COMPUTER_DESCRIPTORS } from './host-action-computer-descriptors'
import { HOST_ACTION_WIDGET_DESCRIPTORS } from './host-action-widget-descriptors'
import { HOST_ACTION_AUTOMATION_DESCRIPTORS } from './host-action-automation-descriptors'
import { HOST_ACTION_DEVICE_DESCRIPTORS } from './host-action-device-descriptors'
import { HOST_ACTION_BROWSER_PERF_DESCRIPTORS } from './host-action-browser-perf-descriptors'
import { HOST_ACTION_TERMINAL_DESCRIPTORS } from './host-action-terminal-descriptors'
import { HOST_ACTION_LAYOUT_DESCRIPTORS } from './host-action-layout-descriptors'
import { HOST_ACTION_MCP_APP_DESCRIPTORS } from './host-action-mcp-app-descriptors'
import { withMeshEnvironmentId } from './mesh-tool-schema'

export interface HostActionSuperoneToolDescriptor {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** Optional MCP tool meta (e.g. anthropic/alwaysLoad). */
  _meta?: Record<string, unknown>
}

export const HOST_ACTION_SUPERONE_TOOL_DESCRIPTORS: HostActionSuperoneToolDescriptor[] = [
  ...INTERACTION_MEMORY_TOOL_DEFS,
  ...HOST_ACTION_COLLABORATION_DESCRIPTORS,
  ...HOST_ACTION_SETUP_DESCRIPTORS,
  ...HOST_ACTION_ARCHIVE_DESCRIPTORS,
  ...HOST_ACTION_MEDIA_DESCRIPTORS,
  ...HOST_ACTION_SPEECH_DESCRIPTORS,
  ...HOST_ACTION_BROWSER_DESCRIPTORS,
  ...HOST_ACTION_MINIAPP_DESCRIPTORS,
  ...HOST_ACTION_MCP_APP_DESCRIPTORS,
  ...HOST_ACTION_COMPUTER_DESCRIPTORS,
  ...HOST_ACTION_WIDGET_DESCRIPTORS,
  ...HOST_ACTION_AUTOMATION_DESCRIPTORS,
  ...HOST_ACTION_TERMINAL_DESCRIPTORS,
  ...HOST_ACTION_LAYOUT_DESCRIPTORS,
  ...HOST_ACTION_DEVICE_DESCRIPTORS,
  ...HOST_ACTION_BROWSER_PERF_DESCRIPTORS,
]

/** Tools a mesh member can run for another member (`remote-node-service.md` §19). */
const MESH_TARGETED_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...HOST_ACTION_MEDIA_DESCRIPTORS,
  ...HOST_ACTION_SPEECH_DESCRIPTORS,
  ...HOST_ACTION_BROWSER_DESCRIPTORS,
  ...HOST_ACTION_MINIAPP_DESCRIPTORS,
  ...HOST_ACTION_COMPUTER_DESCRIPTORS,
  ...HOST_ACTION_TERMINAL_DESCRIPTORS,
  ...HOST_ACTION_DEVICE_DESCRIPTORS,
  ...HOST_ACTION_BROWSER_PERF_DESCRIPTORS,
].map((descriptor) => descriptor.name))

export function isMeshTargetedTool(name: string): boolean {
  return MESH_TARGETED_TOOL_NAMES.has(name)
}

/**
 * `descriptors` with the `environmentId` member selector on each mesh-targeted
 * tool. Only for a host where the mesh setting is on and that is in a mesh;
 * everywhere else the schemas carry no such property.
 */
export function withMeshTargets<T extends { name: string; inputSchema: Record<string, unknown> }>(descriptors: readonly T[]): T[] {
  return descriptors.map((descriptor) => (isMeshTargetedTool(descriptor.name) ? withMeshEnvironmentId([descriptor])[0]! : descriptor))
}
