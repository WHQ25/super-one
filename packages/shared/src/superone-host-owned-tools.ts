/**
 * Static SuperOne host-owned MCP tool-name judgement (Electron-free).
 *
 * Desktop layers computer-use feature gating on top of this core.
 * Mini-app tools (`miniapp_call`) are NOT host-owned — they use preapproved.json.
 *
 * Single source of truth for static bare names: browser tool lists live here so
 * registration (desktop) and auto-approve (node + desktop) cannot drift.
 */

export const MCP_SUPERONE_TOOL_PREFIX = 'mcp__superone__' as const

// Single source of truth for the browser tool surface. Permission / execute
// accept the union; list/register advertise the compact phase-oriented surface
// (see resolveBrowserToolSurface). The legacy per-verb primitives stay callable
// so old transcripts, saved actions and host-actions keep resolving, and are
// re-advertised only via the SUPERONE_BROWSER_TOOLS=legacy debug escape hatch.
export const BROWSER_PRIMITIVE_TOOL_NAMES = [
  'browser_snapshot',
  'browser_query',
  'browser_inspect',
  'browser_screenshot',
  'browser_click',
  'browser_hover',
  'browser_type',
  'browser_navigate',
  'browser_wait_for',
  'browser_press',
  'browser_scroll',
  'browser_drag',
  'browser_select',
  'browser_open',
  'browser_close',
  'browser_evaluate',
  'browser_tabs',
  'browser_profiles',
  'browser_resize',
  'browser_network_start',
  'browser_network_stop',
  'browser_network_wait',
  'browser_network_body',
  'browser_cookies',
  'browser_upload_file',
  'browser_download',
  'browser_list_downloads',
  'browser_emulate',
  'browser_mock',
  'browser_perf_measure',
  'browser_run',
  'browser_tools_list',
  'browser_tools_call',
] as const

export const BROWSER_ACTION_TOOL_NAMES = [
  'browser_action_list',
  'browser_action_save',
  'browser_action_archive',
  'browser_action_do',
] as const

export const BROWSER_LEGACY_TOOL_NAMES = [
  ...BROWSER_PRIMITIVE_TOOL_NAMES,
  ...BROWSER_ACTION_TOOL_NAMES,
] as const

/** The advertised surface; WebMCP registration is feature-gated by the desktop host. */
export const BROWSER_COMPACT_TOOL_NAMES = [
  'browser_tabs',
  'browser_snapshot',
  'browser_query',
  'browser_act',
  'browser_wait_for',
  'browser_evaluate',
  'browser_network',
  'browser_perf',
  'browser_action',
  'browser_run',
  'browser_tools_list',
  'browser_tools_call',
] as const

export const BROWSER_TOOL_NAMES = [
  ...BROWSER_LEGACY_TOOL_NAMES,
  ...BROWSER_COMPACT_TOOL_NAMES.filter(
    (name) => !(BROWSER_LEGACY_TOOL_NAMES as readonly string[]).includes(name),
  ),
] as const

// Feature-gated by the desktop; deliberately excluded from static admission.
export const COMPUTER_USE_TOOL_NAMES = [
  'computer_apps', 'computer_snapshot', 'computer_zoom', 'computer_query',
  'computer_act', 'computer_run', 'computer_wait_for',
] as const

/**
 * Touch-device control (phones / tablets). Host-owned like the browser tools rather
 * than feature-gated like `computer_*`: these drive a simulator, which is a sandbox
 * the user opened on purpose, not the user's own desktop.
 *
 * The desktop side additionally hides them off macOS, but the name set is shared so
 * permission and registration cannot disagree about what exists.
 */
export const DEVICE_AGENT_TOOL_NAMES = [
  'device_list',
  'device_boot',
  'device_request_control',
  'device_snapshot',
  'device_query',
  'device_act',
  'device_configure',
  'device_run',
  'device_wait_for',
  'device_release',
] as const

/**
 * Interactive terminal tabs (docs/features/terminal-agent-tools.md). `terminal_tabs` is
 * the one that starts or joins a command, so it is withheld from auto-allow (see
 * {@link NEVER_AUTO_ALLOW_SUPERONE_BARE_NAMES}) and each harness's permission layer
 * decides it; the other three only drive a command that was already approved.
 */
export const TERMINAL_TOOL_NAMES = [
  'terminal_tabs',
  'terminal_snapshot',
  'terminal_act',
  'terminal_wait_for',
] as const

/** Desktop layout control (docs/features/layout-control.md); reversible, so no executor confirm. */
export const LAYOUT_TOOL_NAMES = ['layout_snapshot', 'layout_act'] as const

export const MCP_APP_TOOL_NAMES = ['mcp_app_tools_list', 'mcp_app_tools_call'] as const

/**
 * Bare tool names registered as SuperOne MCP builtins (desktop surface).
 * Keep in sync with tools registered on the SuperOne MCP surface.
 */
export const BUILT_IN_SUPERONE_TOOL_NAMES = [
  'browser_memory_read',
  'browser_memory_write',
  'computer_memory_read',
  'computer_memory_write',
  'device_memory_read',
  'device_memory_write',
  'read_manual',
  'miniapp_dev_setup',
  'miniapp_dev_register',
  'miniapp_dev_pack',
  'miniapp_dev_update_types',
  'miniapp_dev_preview',
  'miniapp_dev_reload',
  'session_rename',
  'session_tag',
  'session_tag_list',
  'environment_get_info',
  'project_list',
  'session_list',
  'session_search',
  'session_read',
  'session_cleanup',
  'session_collab_list_agents',
  'session_collab_request',
  'session_collab_start',
  'session_collab_send',
  'session_collab_retrieve',
  'session_collab_detach',
  'session_suggest_task',
  'media_list_providers',
  'media_generate_image',
  'media_generate_video',
  'media_video_status',
  'speech_list_providers',
  'speech_generate',
  'speech_transcribe',
  'widget_list_templates',
  'widget_show',
  'config_read',
  'config_apply',
  'automation_list',
  'automation_apply',
  'automation_delete',
  'webhook_list',
  'webhook_apply',
  'webhook_delete',
  'bot_list',
  'bot_apply',
  'bot_delete',
  'notify_user',
  'room_send',
  'room_read',
  'work_session_answer',
  'message_react',
  'bot_tools_reload',
  'bot_request_secret',
  'bot_action',
  'bot_behavior',
  'bot_home_read',
  'bot_home_post',
  'bot_session_list',
  'bot_session_read',
  'bot_session_handoff',
  ...BROWSER_TOOL_NAMES,
  ...DEVICE_AGENT_TOOL_NAMES,
  ...TERMINAL_TOOL_NAMES,
  ...LAYOUT_TOOL_NAMES,
  ...MCP_APP_TOOL_NAMES,
] as const

export type BuiltInSuperoneToolName = (typeof BUILT_IN_SUPERONE_TOOL_NAMES)[number]

/**
 * Tools only the top-level (user-facing) agent may call — not Task/subagent
 * workers. The collaboration mailbox is authorized by session, so a subagent
 * sharing the session's MCP connection must not send as it or drain its inbox.
 * Suggested-task cards belong to the session's own transcript the same way,
 * and a bot's decision for its work session is the bot's own.
 */
export const MAIN_THREAD_ONLY_SUPERONE_TOOL_NAMES = [
  'session_rename',
  'session_tag',
  'session_collab_send',
  'session_collab_retrieve',
  'session_collab_detach',
  'session_suggest_task',
  'work_session_answer',
  'bot_home_post',
  'bot_session_handoff',
] as const

export function superoneBareToolName(name: string): string {
  if (name.startsWith(MCP_SUPERONE_TOOL_PREFIX)) return name.slice(MCP_SUPERONE_TOOL_PREFIX.length)
  if (name.startsWith('superone__')) return name.slice('superone__'.length)
  if (name.startsWith('mcp_superone_')) return name.slice('mcp_superone_'.length)
  if (name.startsWith('superone_')) return name.slice('superone_'.length)
  return name
}

export function isMainThreadOnlySuperoneTool(name: string): boolean {
  return (MAIN_THREAD_ONLY_SUPERONE_TOOL_NAMES as readonly string[]).includes(superoneBareToolName(name))
}

/** Fixed mini-app MCP tools — both host-owned at the harness layer. */
export const MINIAPP_LIST_BARE_NAME = 'miniapp_list' as const
export const MINIAPP_CALL_BARE_NAME = 'miniapp_call' as const

/**
 * Bare names that are always SuperOne host system tools (static builtins + miniapp).
 * Does not include feature-gated computer_* (desktop gates those separately).
 */
export function isStaticHostOwnedSuperoneBareName(bare: string): boolean {
  if ((BUILT_IN_SUPERONE_TOOL_NAMES as readonly string[]).includes(bare)) return true
  if (bare === MINIAPP_LIST_BARE_NAME) return true
  if (bare === MINIAPP_CALL_BARE_NAME) return true
  return false
}

/**
 * Qualified-name variant (`mcp__superone__…`) for the canUseTool-style short-circuit
 * in node Claude and the DeepSeek tool plane. This is an *auto-allow* answer, so the
 * never-auto-allow tools are excluded here just as they are from
 * {@link STATIC_HOST_OWNED_SUPERONE_QUALIFIED_TOOL_NAMES}; use
 * {@link isStaticHostOwnedSuperoneBareName} for mere recognition.
 */
export function isStaticHostOwnedSuperoneToolQualified(qualifiedName: string): boolean {
  if (!qualifiedName.startsWith(MCP_SUPERONE_TOOL_PREFIX)) return false
  const bare = qualifiedName.slice(MCP_SUPERONE_TOOL_PREFIX.length)
  return isStaticHostOwnedSuperoneBareName(bare) && !isNeverAutoAllowSuperoneBareName(bare)
}

/**
 * Qualified names of every statically host-owned tool, for harness-level allow
 * rules (Claude `allowedTools`, Codex per-tool approval, OpenCode pre-allow, …).
 *
 * Why this exists on top of the `isStaticHostOwned…` predicates: those only run
 * inside `canUseTool`, which the harness reaches *after* it has already decided
 * to prompt — in `auto` mode that means every SuperOne tool call first pays a
 * classifier round-trip, and a classifier deny never reaches us at all. Feeding
 * the same set to the harness as an allow rule matches upstream of the
 * classifier, so tools whose approval lives in our own executor (session_collab_
 * request, config_apply, miniapp_call, …) can no longer be intercepted.
 *
 * Derived from the lists above — never hand-maintain entries here. Feature-gated
 * computer_* is deliberately excluded: this list must stay static so it cannot
 * drift against a warm session spawned under different settings.
 */
/**
 * Registered SuperOne tools that must NEVER be auto-approved, at any layer.
 *
 * `browser_tools_call` executes code a third-party website wrote. The host asks once whether the
 * site may offer tools at all; the individual call then belongs to the harness permission layer
 * like any ordinary MCP tool, so the user manages it with controls they already know.
 *
 * Auto-approval has three independent projections — the `canUseTool` short-circuit, the Claude
 * SDK `allowedTools` array, and the Codex `approval_mode` map — and the SDK ones run *earlier*
 * than `canUseTool`. Excluding a name from only one of them silently changes nothing, so every
 * projection filters through this list.
 */
/**
 * `terminal_tabs` starts a shell command. Leaving it to the harness layer lets Claude's
 * auto-mode classifier, Codex's approval policy / Guardian reviewer, and the yolo modes of
 * the others clear routine commands on their own; when a harness does ask, the host
 * answers with the terminal prompt and the per-project / per-session command rules
 * (`terminal-command-gate.ts`) instead of the generic tool-name prompt, because a
 * name-level "always allow" would cover every future command.
 */
export const NEVER_AUTO_ALLOW_SUPERONE_BARE_NAMES: readonly string[] = [
  'browser_tools_call',
  'terminal_tabs',
  'automation_apply',
  'automation_delete',
]

export function isNeverAutoAllowSuperoneBareName(bare: string): boolean {
  return NEVER_AUTO_ALLOW_SUPERONE_BARE_NAMES.includes(bare)
}

export const STATIC_HOST_OWNED_SUPERONE_QUALIFIED_TOOL_NAMES: readonly string[] = [
  ...BUILT_IN_SUPERONE_TOOL_NAMES,
  MINIAPP_LIST_BARE_NAME,
  MINIAPP_CALL_BARE_NAME,
]
  .filter((bare) => !isNeverAutoAllowSuperoneBareName(bare))
  .map((bare) => `${MCP_SUPERONE_TOOL_PREFIX}${bare}`)
