import type { HostActionSuperoneToolDescriptor } from './host-action-superone-descriptors'
import { BOT_ACTION_DESCRIPTION, BOT_APPLY_DESCRIPTION, BOT_BEHAVIOR_DESCRIPTION, BOT_DELETE_DESCRIPTION, BOT_HOME_POST_DESCRIPTION, BOT_HOME_READ_DESCRIPTION, BOT_LIST_DESCRIPTION, BOT_REQUEST_SECRET_DESCRIPTION, BOT_SESSION_HANDOFF_DESCRIPTION, BOT_SESSION_LIST_DESCRIPTION, BOT_SESSION_READ_DESCRIPTION, BOT_TOOLS_RELOAD_DESCRIPTION, MESSAGE_REACT_DESCRIPTION, NOTIFY_USER_DESCRIPTION, ROOM_READ_DESCRIPTION, ROOM_SEND_DESCRIPTION, WORK_SESSION_ANSWER_DESCRIPTION } from '../superone-tool-descriptions'
import { BOT_PIPELINE_EVENT_TYPES } from '../bot-program'
import { BOT_HARNESS_IDS } from '../bot'
import { ROOM_MESSAGE_MAX, ROOM_READ_LIMIT_DEFAULT, ROOM_READ_LIMIT_MAX } from '../bot-rooms'
import { WORK_REQUEST_ANSWER_MAX, WORK_REQUEST_ANSWERS_MAX, WORK_REQUEST_REASON_MAX } from '../bot-work-requests'

export const BOT_LIST_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Bot id. Returns its full definition and what its harness accepts.' },
  },
  additionalProperties: false,
}

export const BOT_APPLY_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['create', 'update'], description: 'create a new bot, or update an existing one.' },
    id: { type: 'string', description: 'Required for update. Bot id from bot_list.' },
    name: { type: 'string', description: 'Display name. Required for create.' },
    description: { type: 'string', description: 'What this bot is for, in one or two sentences. Required for create.' },
    emoji: { type: 'string', description: 'One emoji shown as the bot\'s avatar.' },
    soul: { type: 'string', description: 'Create only: the initial SOUL.md, the bot\'s personality and role in Markdown. The bot edits it freely afterwards.' },
    harnessId: {
      type: 'string',
      enum: [...BOT_HARNESS_IDS],
      description: 'The agent the bot runs on. Required for create; changing it starts a new Home Thread.',
    },
    model: { type: 'string', description: 'Model id from the harness catalog. Omit to follow the user\'s default.' },
    effort: { type: 'string', description: 'Effort level the model supports.' },
    permissionMode: { type: 'string', description: 'Permission mode its sessions start in; one of the harness\'s modes (bot_list({ id }) lists them). Omit for auto where the harness has it.' },
    environment: { type: 'string', description: 'Where the bot runs: local (this machine, the default); sandbox (a sandbox of its own on this machine, walled off from the user\'s files and credentials; sandbox-gui adds a display); or a paired machine\'s id from session_collab_list_agents → environments[], whose credentials it uses. Its Home Thread runs there.' },
    projects: {
      type: 'array',
      maxItems: 20,
      description: 'Repositories the bot may check out on this machine. Replaces the list on update.',
      items: {
        type: 'object',
        properties: {
          remote: { type: 'string', description: 'The repository\'s remote URL.' },
          path: { type: 'string', description: 'Absolute path of the user\'s checkout on this machine.' },
        },
        required: ['remote', 'path'],
        additionalProperties: false,
      },
    },
  },
  required: ['action'],
  additionalProperties: false,
}

export const BOT_DELETE_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20, description: 'Bot ids from bot_list.' },
  },
  required: ['ids'],
  additionalProperties: false,
}

export const NOTIFY_USER_MESSAGE_MAX = 500

export const NOTIFY_USER_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    message: { type: 'string', minLength: 1, maxLength: NOTIFY_USER_MESSAGE_MAX, description: 'What you need from the user, in one or two sentences in their language.' },
  },
  required: ['message'],
  additionalProperties: false,
}

export const ROOM_SEND_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    roomId: { type: 'string', description: 'A room you belong to. Omit to list your rooms.' },
    message: { type: 'string', minLength: 1, maxLength: ROOM_MESSAGE_MAX, description: 'What to post. Mention members with @name to give them the floor.' },
  },
  additionalProperties: false,
}

export const ROOM_READ_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    roomId: { type: 'string', description: 'A room you belong to. Omit in a room seat to read that room; elsewhere, omit to list your rooms.' },
    afterSeq: { type: 'integer', minimum: 0, description: 'Return the oldest messages with a seq above this one, to page forward.' },
    beforeSeq: { type: 'integer', minimum: 1, description: 'Return the newest messages with a seq below this one, to page back.' },
    limit: { type: 'integer', minimum: 1, maximum: ROOM_READ_LIMIT_MAX, description: `Messages to return (default ${ROOM_READ_LIMIT_DEFAULT}).` },
  },
  additionalProperties: false,
}

export const WORK_SESSION_ANSWER_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    sessionId: { type: 'string', description: 'The work session that is waiting. Omit with requestId to list what your work sessions wait for.' },
    requestId: { type: 'string', description: 'The request to decide, from the turn that reported it or from the list.' },
    decision: { type: 'string', enum: ['allow', 'deny'], description: 'For a permission prompt or a plan.' },
    reason: { type: 'string', maxLength: WORK_REQUEST_REASON_MAX, description: 'With "deny": what the work session should do instead. It reads this.' },
    answers: {
      type: 'array',
      maxItems: WORK_REQUEST_ANSWERS_MAX,
      items: { type: 'string', minLength: 1, maxLength: WORK_REQUEST_ANSWER_MAX },
      description: 'For a question: one string per question, in order — an option\'s label, several labels joined by ", ", or your own text.',
    },
  },
  additionalProperties: false,
}

export const MESSAGE_REACT_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    emoji: { type: 'string', minLength: 1, maxLength: 16, description: 'One emoji sticker to place on the message (e.g. 👍, ❤️, 🎉, 👀, 🔥).' },
    messageId: { type: 'string', description: 'Target message id. Omit to react to the latest message from the user or another bot.' },
    roomId: { type: 'string', description: 'Room id when reacting to a group chat message from outside that room. Omit in a room seat or DM.' },
  },
  required: ['emoji'],
  additionalProperties: false,
}

export const BOT_TOOLS_RELOAD_CONTINUE_MAX = 1000

export const BOT_TOOLS_RELOAD_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    scope: {
      type: 'string',
      enum: ['all', 'mcp', 'skill', 'miniapp'],
      description: 'Which tool category changed. Omit or pass "all" to detect and reload everything changed in your bot home.',
    },
    continueWith: {
      type: 'string',
      maxLength: BOT_TOOLS_RELOAD_CONTINUE_MAX,
      description: 'Short handoff note (max 1000 chars) passed back to you after a session rebuild if the harness cannot hot-reload mid-turn.',
    },
  },
  additionalProperties: false,
}

export const BOT_REQUEST_SECRET_LABEL_MAX = 120
export const BOT_REQUEST_SECRET_DESCRIPTION_MAX = 500
export const BOT_SECRET_NAME_PATTERN = '^[a-zA-Z][a-zA-Z0-9_-]{0,63}$'

export const BOT_REQUEST_SECRET_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    name: {
      type: 'string',
      pattern: BOT_SECRET_NAME_PATTERN,
      description: 'Secret key name (letters, digits, _ or -, e.g. "github_token").',
    },
    label: {
      type: 'string',
      minLength: 1,
      maxLength: BOT_REQUEST_SECRET_LABEL_MAX,
      description: 'Human-readable label shown in the masked entry card (e.g. "GitHub Personal Access Token").',
    },
    description: {
      type: 'string',
      maxLength: BOT_REQUEST_SECRET_DESCRIPTION_MAX,
      description: 'Optional explanation of why this secret is needed and minimal required scopes.',
    },
    helpUrl: {
      type: 'string',
      description: 'Optional https:// URL where the user can create or copy the token.',
    },
    replace: {
      type: 'boolean',
      description: 'Defaults to false. If false and the secret already exists, returns immediately without prompting.',
    },
  },
  required: ['name', 'label'],
  additionalProperties: false,
}

export const BOT_ACTION_INPUT_SCHEMA = {
  type: 'object' as const,
  properties: {
    action: { type: 'string', enum: ['list', 'call'], description: 'List available actions or call one by name.' },
    name: { type: 'string', description: 'Action name under BOT_HOME/actions/ (without or with .ts).' },
    input: { description: 'Optional structured JSON input passed to the action run(input, ctx).' },
  },
  required: ['action'],
  additionalProperties: false,
}

export const BOT_BEHAVIOR_INPUT_SCHEMA = {
  type: 'object' as const,
  properties: {
    action: {
      type: 'string',
      enum: ['status', 'logs', 'configure', 'fork', 'use_upstream', 'test', 'dry_run', 'commit', 'deploy', 'rollback', 'set_mode'],
      description: 'Operation to perform on your bot behaviors and pipeline.',
    },
    scope: {
      type: 'string',
      enum: ['behaviors', 'actions', 'pipeline', 'all'],
      description: 'For test ("behaviors", "actions", or "all") or dry_run ("behaviors", "actions", or "pipeline").',
    },
    target: {
      type: 'string',
      description: 'Behavior id/relative script (e.g. "session-router", "evolution/message_received.ts") or action name for test, dry_run, logs, fork, or use_upstream.',
    },
    eventType: {
      type: 'string',
      enum: [...BOT_PIPELINE_EVENT_TYPES],
      description: 'Pipeline event type for logs filtering, full-pipeline dry_run, or action="configure" event overrides.',
    },
    event: {
      description: 'Optional event or action input payload for dry_run.',
    },
    state: {
      type: 'object',
      description: 'Optional initial ctx.state object for dry_run.',
    },
    kv: {
      type: 'object',
      description: 'Optional initial in-memory mock KV map for dry_run.',
    },
    status: {
      type: 'string',
      enum: ['completed', 'failed', 'stopped'],
      description: 'Optional log status filter for action="logs".',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 50,
      description: 'Maximum log rows to return for action="logs" (default 20, max 50).',
    },
    message: {
      type: 'string',
      description: 'Commit or deploy message for action="commit" or action="deploy".',
    },
    reason: {
      type: 'string',
      description: 'Short explanation recorded with configure, fork, use_upstream, deploy, or rollback.',
    },
    revision: {
      type: 'string',
      description: 'Target commit hash or revision label (e.g. "v1") for action="rollback". Omit to roll back to the previous revision.',
    },
    mode: {
      type: 'string',
      enum: ['default', 'custom'],
      description: 'Runtime behavior mode for action="set_mode".',
    },
    version: {
      type: 'string',
      description: 'Version selector ("latest", "^x.y.z", or "x.y.z") for action="use_upstream".',
    },
    base: {
      description: 'For action="configure": base pipeline reference { id, version } or null to own the full event map.',
      oneOf: [
        { type: 'null' },
        {
          type: 'object',
          properties: {
            id: { type: 'string', minLength: 1 },
            version: { type: 'string', minLength: 1 },
          },
          required: ['id', 'version'],
          additionalProperties: false,
        },
      ],
    },
    dependencies: {
      type: 'object',
      description: 'For action="configure": map of behaviorId to { source: "builtin", version, catalogId? }, { source: "local" }, or null to inherit from base.',
    },
    edits: {
      type: 'array',
      description: 'For action="configure" with eventType: ordered edits ({ before, insert }, { after, insert }, or { setEnabled, enabled }).',
      items: { type: 'object' },
    },
    replace: {
      type: 'array',
      description: 'For action="configure" with eventType: complete replacement step array (may be empty for non-message_received events).',
    },
    clearEventOverride: {
      type: 'boolean',
      description: 'For action="configure" with eventType: remove the local override and inherit the event from base.',
    },
  },
  required: ['action'],
  additionalProperties: false,
}

export const BOT_HOME_READ_INPUT_SCHEMA = {
  type: 'object' as const,
  properties: {
    limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum entries to return (default 20, max 50).' },
    beforePosition: { type: 'integer', minimum: 1, description: 'Return entries with position strictly below this value.' },
  },
  additionalProperties: false,
}

export const BOT_HOME_POST_INPUT_SCHEMA = {
  type: 'object' as const,
  properties: {
    text: { type: 'string', description: 'Optional Markdown prose, links, or inline media for the user.' },
    widget: {
      type: 'object',
      description: 'Optional single rich Widget (mutually exclusive with appView): inline widget_code, saved template, or native @native/ui/* template with data.',
      properties: {
        id: { type: 'string', description: 'Optional stable widget id.' },
        template: { type: 'string', description: 'Saved or native template id (e.g. @native/ui/media-gallery, @native/ui/files-previewer, @native/ui/before-after, @native/ui/task-suggestion).' },
        title: { type: 'string', description: 'Short card title.' },
        widget_code: { type: 'string', description: 'Inline HTML/CSS/JS widget code.' },
        data: { type: 'object', description: 'Structured template input data.' },
      },
      additionalProperties: false,
    },
    appView: {
      type: 'object',
      description: 'Optional authorized MCP App view reference (mutually exclusive with widget).',
      properties: {
        viewId: { type: 'string', description: 'Authorized MCP App view id.' },
        appId: { type: 'string', description: 'Authorized MCP App id.' },
        resourceUri: { type: 'string', description: 'MCP App resource URI.' },
        title: { type: 'string', description: 'Optional display title.' },
        environmentId: { type: 'string', description: 'Source environment id (defaults to this session environment).' },
      },
      required: ['viewId', 'appId', 'resourceUri'],
      additionalProperties: false,
    },
    artifacts: {
      type: 'array',
      maxItems: 20,
      description: 'Optional durable artifact references attached to this post.',
      items: {
        type: 'object',
        properties: {
          artifactId: { type: 'string' },
          kind: { type: 'string', enum: ['image', 'video', 'audio', 'file', 'widget', 'text', 'json'] },
          label: { type: 'string' },
          mimeType: { type: 'string' },
          path: { type: 'string' },
          url: { type: 'string' },
          environmentId: { type: 'string' },
          size: { type: 'integer', minimum: 0 },
        },
        required: ['artifactId', 'kind', 'label'],
        additionalProperties: false,
      },
    },
    replyTo: { type: 'string', description: 'Optional Home entryId this post replies to.' },
    requestId: { type: 'string', description: 'Optional active Home requestId; defaults to the current turn request when active.' },
    readyToSettle: { type: 'boolean', description: 'Set true only on the final post when all work is complete and no follow-up is pending. Omit for progress or questions.' },
    postKey: { type: 'string', description: 'Optional idempotency key to deduplicate retries of this post.' },
  },
  additionalProperties: false,
}

export const BOT_SESSION_LIST_INPUT_SCHEMA = {
  type: 'object' as const,
  properties: {
    role: { type: 'string', enum: ['home', 'work'], description: 'Session role to list (default "home").' },
    parentSessionId: { type: 'string', description: 'Optional supervising Home session id when listing work sessions.' },
    limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum sessions to return (default 20, max 50).' },
  },
  additionalProperties: false,
}

export const BOT_SESSION_READ_INPUT_SCHEMA = {
  type: 'object' as const,
  properties: {
    sessionId: { type: 'string', minLength: 1, description: 'Target session id from bot_session_list.' },
    roles: {
      type: 'array',
      items: { type: 'string', enum: ['user', 'assistant'] },
      description: 'Optional message roles to include (default ["user", "assistant"]).',
    },
    limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum recent messages to return (default 16, max 50).' },
    includeFirst: { type: 'boolean', description: 'Include the session\'s first user message when available.' },
  },
  required: ['sessionId'],
  additionalProperties: false,
}

export const BOT_SESSION_HANDOFF_INPUT_SCHEMA = {
  type: 'object' as const,
  properties: {
    requestId: { type: 'string', description: 'Active Home requestId to transfer; defaults to the current turn request.' },
    target: {
      type: 'object',
      description: 'Destination Home session: { kind: "existing", sessionId }, { kind: "new" }, or { kind: "fork", sourceSessionId }.',
      properties: {
        kind: { type: 'string', enum: ['existing', 'new', 'fork'] },
        sessionId: { type: 'string', description: 'Required when kind="existing".' },
        sourceSessionId: { type: 'string', description: 'Required when kind="fork".' },
      },
      required: ['kind'],
      additionalProperties: false,
    },
    reason: { type: 'string', minLength: 1, description: 'Short explanation of why the target session owns this request.' },
    contextIds: {
      type: 'array',
      items: { type: 'string' },
      maxItems: 20,
      description: 'Optional Home entry IDs to attach as selected context for the receiving session.',
    },
  },
  required: ['target', 'reason'],
  additionalProperties: false,
}

export const HOST_ACTION_BOT_HOME_DESCRIPTORS: HostActionSuperoneToolDescriptor[] = [
  { name: 'bot_home_read', description: BOT_HOME_READ_DESCRIPTION, inputSchema: BOT_HOME_READ_INPUT_SCHEMA },
  { name: 'bot_home_post', description: BOT_HOME_POST_DESCRIPTION, inputSchema: BOT_HOME_POST_INPUT_SCHEMA },
  { name: 'bot_session_list', description: BOT_SESSION_LIST_DESCRIPTION, inputSchema: BOT_SESSION_LIST_INPUT_SCHEMA },
  { name: 'bot_session_read', description: BOT_SESSION_READ_DESCRIPTION, inputSchema: BOT_SESSION_READ_INPUT_SCHEMA },
  { name: 'bot_session_handoff', description: BOT_SESSION_HANDOFF_DESCRIPTION, inputSchema: BOT_SESSION_HANDOFF_INPUT_SCHEMA },
]

export const HOST_ACTION_BOT_NOTIFY_DESCRIPTORS: HostActionSuperoneToolDescriptor[] = [
  { name: 'notify_user', description: NOTIFY_USER_DESCRIPTION, inputSchema: NOTIFY_USER_INPUT_SCHEMA },
  { name: 'room_send', description: ROOM_SEND_DESCRIPTION, inputSchema: ROOM_SEND_INPUT_SCHEMA },
  { name: 'room_read', description: ROOM_READ_DESCRIPTION, inputSchema: ROOM_READ_INPUT_SCHEMA },
  { name: 'work_session_answer', description: WORK_SESSION_ANSWER_DESCRIPTION, inputSchema: WORK_SESSION_ANSWER_INPUT_SCHEMA },
  { name: 'message_react', description: MESSAGE_REACT_DESCRIPTION, inputSchema: MESSAGE_REACT_INPUT_SCHEMA },
  { name: 'bot_tools_reload', description: BOT_TOOLS_RELOAD_DESCRIPTION, inputSchema: BOT_TOOLS_RELOAD_INPUT_SCHEMA },
  { name: 'bot_request_secret', description: BOT_REQUEST_SECRET_DESCRIPTION, inputSchema: BOT_REQUEST_SECRET_INPUT_SCHEMA },
  { name: 'bot_action', description: BOT_ACTION_DESCRIPTION, inputSchema: BOT_ACTION_INPUT_SCHEMA },
  { name: 'bot_behavior', description: BOT_BEHAVIOR_DESCRIPTION, inputSchema: BOT_BEHAVIOR_INPUT_SCHEMA },
]

export const HOST_ACTION_BOT_DESCRIPTORS: HostActionSuperoneToolDescriptor[] = [
  { name: 'bot_list', description: BOT_LIST_DESCRIPTION, inputSchema: BOT_LIST_INPUT_SCHEMA },
  { name: 'bot_apply', description: BOT_APPLY_DESCRIPTION, inputSchema: BOT_APPLY_INPUT_SCHEMA },
  { name: 'bot_delete', description: BOT_DELETE_DESCRIPTION, inputSchema: BOT_DELETE_INPUT_SCHEMA },
]
