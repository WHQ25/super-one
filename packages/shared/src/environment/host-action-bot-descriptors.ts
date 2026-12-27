import type { HostActionSuperoneToolDescriptor } from './host-action-superone-descriptors'
import { BOT_ACTION_DESCRIPTION, BOT_APPLY_DESCRIPTION, BOT_BEHAVIOR_DESCRIPTION, BOT_DELETE_DESCRIPTION, BOT_LIST_DESCRIPTION, BOT_REQUEST_SECRET_DESCRIPTION, BOT_TOOLS_RELOAD_DESCRIPTION, MESSAGE_REACT_DESCRIPTION, NOTIFY_USER_DESCRIPTION, ROOM_READ_DESCRIPTION, ROOM_SEND_DESCRIPTION, WORK_SESSION_ANSWER_DESCRIPTION } from '../superone-tool-descriptions'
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
      enum: ['status', 'logs', 'test', 'dry_run', 'commit', 'deploy', 'rollback', 'set_mode'],
      description: 'Operation to perform on your bot behaviors and pipeline.',
    },
    scope: {
      type: 'string',
      enum: ['behaviors', 'actions', 'pipeline', 'all'],
      description: 'For test ("behaviors", "actions", or "all") or dry_run ("behaviors", "actions", or "pipeline").',
    },
    target: {
      type: 'string',
      description: 'Behavior id/relative script (e.g. "topic", "evolution/message.ts", "topic/index.test.ts") or action name for test, dry_run, or logs.',
    },
    eventType: {
      type: 'string',
      enum: ['message', 'session_settled'],
      description: 'Pipeline event type for logs filtering or full-pipeline dry_run.',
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
    revision: {
      type: 'string',
      description: 'Target commit hash or revision label (e.g. "v1") for action="rollback". Omit to roll back to the previous revision.',
    },
    mode: {
      type: 'string',
      enum: ['default', 'custom'],
      description: 'Runtime behavior mode for action="set_mode".',
    },
  },
  required: ['action'],
  additionalProperties: false,
}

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
