import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z, toJSONSchema, type ZodTypeAny } from 'zod'
import { MESH_ENVIRONMENT_ID_DESCRIPTION, withMeshEnvironmentId } from '@superone/shared/environment/mesh-tool-schema'
import { DEVICE_AGENT_TOOL_NAMES } from '@superone/shared/superone-host-owned-tools'
import { conditionSchema } from './conditions'
import { DEVICE_RUN_DESCRIPTION, deviceRunInputShape } from '../jev/device-run-tool'
import { isJevFastLoopEnabled } from '../jev/run-tool-common'
import type { SuperoneMcpToolDescriptor } from '../mcp/superone-mcp-types'

export { DEVICE_AGENT_TOOL_NAMES }

export type DeviceAgentToolName = (typeof DEVICE_AGENT_TOOL_NAMES)[number]

export function isDeviceAgentToolName(name: string): name is DeviceAgentToolName {
  return (DEVICE_AGENT_TOOL_NAMES as readonly string[]).includes(name)
}

/**
 * Only where a touch device can exist.
 *
 * Resolved from the platform rather than from whether a device is currently booted:
 * Codex snapshots `tools/list` once per session and ignores `list_changed`, so a
 * surface that appears when a simulator boots would be missing for the rest of a
 * session that started without one.
 */
export function isDeviceAgentEnabled(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'darwin'
}

const targetFields = {
  ref: z.string().optional().describe('Element ref from the snapshot, e.g. "@e12". Preferred over coordinates.'),
  x: z.number().min(0).max(1).optional().describe('Horizontal position as a fraction of the screen (0-1). Only when no ref fits.'),
  y: z.number().min(0).max(1).optional().describe('Vertical position as a fraction of the screen (0-1).'),
}

const actionSchema = z.object({
  type: z.enum([
    'tap', 'doubleTap', 'longPress', 'swipe', 'pinch',
    'press', 'type', 'setText', 'key', 'rotate', 'keyboard',
  ]),
  ...targetFields,
  direction: z.enum(['up', 'down', 'left', 'right']).optional()
    .describe('swipe: which way the finger travels. Content moves the opposite way, so "up" scrolls down a list.'),
  distance: z.number().min(0.05).max(1).optional()
    .describe('swipe: travel as a fraction of the screen. Default 0.6.'),
  toX: z.number().min(0).max(1).optional().describe('swipe: explicit destination instead of direction.'),
  toY: z.number().min(0).max(1).optional(),
  scale: z.number().min(0.1).max(5).optional()
    .describe('pinch: final separation factor. Below 1 pinches in (zoom out), above 1 spreads.'),
  durationMs: z.number().int().min(16).max(10_000).optional()
    .describe('How long the gesture takes. Short swipes flick and coast; long ones drag and stop.'),
  text: z.string().optional()
    .describe('type: text to insert at the cursor, in a field something has already focused. '
      + 'setText: the field\'s entire new value, replacing whatever is there; pass "" to clear it. '
      + 'Prefer setText when you mean "make this field say X" — type appends.'),
  button: z.enum(['home', 'lock', 'side', 'volume-up', 'volume-down', 'back', 'app-switch'])
    .optional()
    .describe('key: a hardware button. `back` and `app-switch` are Android-only and are refused elsewhere.'),
  orientation: z.enum(['portrait', 'landscape-left', 'portrait-upside-down', 'landscape-right']).optional(),
  connected: z.boolean().optional()
    .describe('keyboard: attach or detach the hardware keyboard. Detach it to make the on-screen keyboard appear.'),
})


/**
 * Which of the session's devices this call is for.
 *
 * Optional, and almost always omitted — one device is the common case and naming it
 * every time would be noise. It becomes REQUIRED the moment a session holds more than
 * one, enforced in `resolveHeldDevice` rather than in the schema, because JSON Schema
 * cannot express "required depending on runtime state" in a form every harness obeys.
 * The refusal names the devices it could have meant, so the next call is right.
 */
/** Pointer to the manual, so shared prose is billed once per read rather than every turn. */
const MANUAL = 'See read_manual({ domain: "product", topic: "devices" }).'

const deviceField = {
  device: z.string().optional().describe(
    // Shared by four tools, so every word here is billed four times over.
    'Device id or name from device_list. Optional while this session controls exactly one; '
    + 'required once it holds more. Use device_request_control to be granted another.',
  ),
}

const descriptionField = {
  description: z.string().trim().min(1).max(160).describe(
    'Short explanation of this step for the user watching, in the conversation\'s language '
    + "(e.g. 'Open the profile tab'). Shown in place of refs and coordinates.",
  ),
}

const toolDefs: Array<{ name: DeviceAgentToolName; description: string; shape: Record<string, ZodTypeAny> }> = [
  {
    name: 'device_list',
    description:
      'Browse the devices this machine can offer, one tier at a time. No arguments: what is '
      + 'running, what this project used before, and which kinds exist. kind: its models. model: '
      + 'its devices, one per runtime, with ids. Prefer a running or recent one — attaching is '
      + 'instant, a cold boot costs ~20s. Free: it grants nothing and boots nothing.',
    shape: {
      kind: z.string().optional()
        .describe('Narrow to one family: "iphone", "ipad", "watch", "tv", "vision". Returns its models.'),
      model: z.string().optional()
        .describe('A model name from the kind tier ("iPhone 17 Pro Max"). Returns one entry per runtime, with ids.'),
    },
  },
  {
    name: 'device_boot',
    description:
      'Start a device and grant nothing. Needs no approval, so call it as soon as you know which '
      + 'device you want — a cold boot costs ~20s and this pays it while you keep working. Returns '
      + 'once it is running; a device already up returns immediately. It does NOT let you drive it: '
      + 'device_snapshot and device_act still fail with NO_DEVICE until device_request_control '
      + 'succeeds. Real phones cannot be started this way. ' + MANUAL,
    shape: {
      ...descriptionField,
      device: z.string()
        .describe('The id from device_list. A name is matched loosely as a fallback.'),
    },
  },
  {
    name: 'device_request_control',
    description:
      'Ask the user to let this session control one device, and wait for their answer. Every other '
      + 'device_* tool fails with NO_DEVICE until this succeeds — call it first, not after a failure. '
      + 'Boot it with device_boot first so the wait is not spent on a cold start. Pick the device from '
      + 'device_list yourself; a decline carries feedback that often names a different one. The user '
      + 'may approve it standing for this project, in which case later calls return with no prompt. '
      + 'Returns it bound and booted. ' + MANUAL,
    shape: {
      ...descriptionField,
      device: z.string()
        .describe('The id from device_list. A name is matched loosely as a fallback, but the id is what '
          + 'makes the approved device the one you meant.'),
    },
  },
  {
    name: 'device_snapshot',
    description:
      'Capture the screen and return a stateId later calls must quote. Waits for animation to stop. '
      + 'mode=semantic (default) returns the accessibility tree with @eN refs — prefer it: refs survive '
      + 'animation and rotation, coordinates do not. mode=visual saves a PNG and returns image.path (not '
      + 'pixels); Read it to look. fused returns both. Regions with no tree (WebView, canvas) are read from '
      + 'pixels and marked (ocr): tap those, never press. Re-snapshot after anything that changes the '
      + 'screen — refs are positional and device_act rejects a stale stateId. ' + MANUAL,
    shape: {
      ...descriptionField,
      ...deviceField,
      mode: z.enum(['semantic', 'visual', 'fused']).optional().describe('Default semantic'),
      maxNodes: z.number().int().min(1).max(2000).optional()
        .describe('Ceiling on tree size. Default 500; truncated=true means the screen has more.'),
    },
  },
  {
    name: 'device_query',
    description:
      'Search or inspect an existing snapshot without re-capturing the device. Prefer it over another '
      + 'snapshot when you only need to find an element or read its details: no device round trip, and it '
      + 'cannot race an animation. op=search matches labels, values and identifiers; op=inspect returns one '
      + 'element and its children.',
    shape: {
      ...descriptionField,
      ...deviceField,
      stateId: z.string().describe('From a prior device_snapshot.'),
      op: z.enum(['search', 'inspect']),
      text: z.string().optional().describe('For search.'),
      ref: z.string().optional().describe('For inspect, e.g. "@e12".'),
    },
  },
  {
    name: 'device_act',
    description:
      'Run 1-10 touch actions against a snapshot, then re-observe to judge if they worked. '
      // The action list is not repeated here — `actions[].type` is an enum in the schema below.
      + 'Prefer refs; press survives animation, but use tap for source=ocr and raw x/y only as a last resort. '
      + 'The batch and a stale stateId are validated before any side effect. rotate must be last, then re-snapshot. '
      + 'Returns worked|didnt|unknown; pass expect to define success. ' + MANUAL,
    shape: {
      ...descriptionField,
      ...deviceField,
      stateId: z.string(),
      actions: z.array(actionSchema).min(1).max(10),
      expect: conditionSchema.optional().describe('Postcondition checked after the actions run.'),
      timeoutMs: z.number().int().min(100).max(60_000).optional()
        .describe('Maximum wait for expect before the action is judged. Default 5000.'),
      recording: z.boolean().optional()
        .describe('Save a video of this transaction: 1s of the starting screen, the actions, its own settle/expect wait, then 1s more. Put the whole gesture you want on film in this one batch. Not available on iPhone Mirroring. Default false.'),
    },
  },
  { name: 'device_run', description: DEVICE_RUN_DESCRIPTION, shape: deviceRunInputShape },
  {
    name: 'device_wait_for',
    description:
      'Wait until the screen satisfies a condition, instead of snapshotting in a loop. '
      + 'Target the element by label or identifier, never by ref: refs belong to one snapshot and what you '
      + 'are waiting for usually does not exist yet — text only says what to compare, it never selects. '
      + 'Returns a fresh settled stateId and tree, and reports preexisting vs verified.',
    shape: {
      ...descriptionField,
      ...deviceField,
      condition: conditionSchema,
      timeoutMs: z.number().int().min(100).max(60_000).optional().describe('Default 5000'),
    },
  },
  {
    name: 'device_configure',
    description:
      'Read or set a controlled simulator\'s environment: light/dark appearance, system text size, simulated GPS location, '
      + 'iOS location clear, the fold posture of a foldable Android emulator or iOS Simulator (iPhone Duo), '
      + 'or an iPhone Duo\'s exact hinge angle. Requires device_request_control before changing anything. '
      + 'Use kind=get to read current appearance, text size, available text-size values, the device\'s posture ids (empty when it '
      + 'does not fold), and hingeDegrees where any angle is accepted; location cannot be read reliably, and only iOS reports '
      + 'the current posture. Android does not support clear_location or hinge. ' + MANUAL,
    shape: {
      ...descriptionField,
      ...deviceField,
      kind: z.enum(['get', 'appearance', 'text_size', 'location', 'clear_location', 'posture', 'hinge']),
      appearance: z.enum(['light', 'dark']).optional().describe('Required for kind=appearance.'),
      textSize: z.string().trim().min(1).max(40).optional()
        .describe('Required for kind=text_size. Use one of textSizeOptions returned by kind=get; iOS category or Android scale string.'),
      latitude: z.number().min(-90).max(90).optional().describe('Required for kind=location. Decimal degrees.'),
      longitude: z.number().min(-180).max(180).optional().describe('Required for kind=location. Decimal degrees.'),
      postureId: z.number().int().min(1).optional().describe('Required for kind=posture; first get this device\'s available ids.'),
      hingeDegrees: z.number().min(0).max(180).optional()
        .describe('Required for kind=hinge. The angle picks the form: 0-30 closed on the cover, 31-60 tent (cover lit), 61-80 and 121-180 open on the inner screen, 81-120 laptop (inner screen, one half flat).'),
    },
  },
  {
    name: 'device_release',
    description:
      'Let go of a device this session controls, once you are done with it — the close-tab of '
      + 'device_request_control. Call it at the end of every device task rather than leaving a '
      + 'simulator running. Default puts the device back the way it was found: a simulator or '
      + 'emulator SuperOne started is shut down, one the user already had running is left running '
      + 'and only unbound, a real phone is only ever disconnected. shutdown=true stops any device '
      + 'that can stop. Afterwards the other device_* tools fail with NO_DEVICE for it until '
      + 'device_request_control grants it again.',
    shape: {
      ...descriptionField,
      ...deviceField,
      shutdown: z.boolean().optional()
        .describe('Stop the device even if it was already running before this session found it. '
          + 'Default false. Has no effect on a real phone.'),
    },
  },
]

function zodShapeToJsonSchema(shape: Record<string, ZodTypeAny>): Record<string, unknown> {
  const schema = toJSONSchema(z.object(shape)) as Record<string, unknown>
  const { $schema: _schema, ...rest } = schema
  return rest
}

/** The defs to advertise: device_run exists only while the Jev fast loop is on. */
const meshEnvironmentField = {
  environmentId: z.string().optional().describe(MESH_ENVIRONMENT_ID_DESCRIPTION),
}

function advertisedToolDefs(): typeof toolDefs {
  return toolDefs
    .filter((def) => def.name !== 'device_run' || isJevFastLoopEnabled())
    .map((def) => ({ ...def, shape: { ...def.shape, ...meshEnvironmentField } }))
}

/** Stable descriptors for the stdio surface (Codex / ACP / OpenCode). */
export function getDeviceAgentToolDescriptors(): SuperoneMcpToolDescriptor[] {
  return withMeshEnvironmentId(advertisedToolDefs().map((def) => ({
    name: def.name,
    description: def.description,
    inputSchema: zodShapeToJsonSchema(def.shape),
  })), true)
}

/**
 * Register on an in-process McpServer (the Claude / OpenCode SDK path).
 *
 * Both surfaces read the same `toolDefs`, so the descriptions and schemas cannot
 * drift apart — the failure this repo keeps hitting is a tool that works in one
 * harness and is silently missing in another.
 */
export function registerDeviceAgentTools(
  server: McpServer,
  sessionId: string,
  execute: (
    sessionId: string,
    name: DeviceAgentToolName,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<{
    content: Array<{ type: 'text'; text: string }>
    isError?: boolean
  }>,
): void {
  if (!isDeviceAgentEnabled()) return
  for (const def of advertisedToolDefs()) {
    const schema = z.object(def.shape)
    server.registerTool(
      def.name,
      { description: def.description, inputSchema: def.shape },
      async (args: Record<string, unknown>, extra) => {
        const parsed = schema.parse(args ?? {}) as Record<string, unknown>
        return execute(sessionId, def.name, parsed, extra.signal)
      },
    )
  }
}
