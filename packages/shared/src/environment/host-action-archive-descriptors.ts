import { ENVIRONMENT_GET_INFO_DESCRIPTION, ENVIRONMENT_GET_INFO_IDS_DESCRIPTION, ENVIRONMENT_GET_INFO_INCLUDE_DESCRIPTION, ARCHIVE_ENVIRONMENT_DESCRIPTION } from '../superone-tool-descriptions'
import type { HostActionSuperoneToolDescriptor } from './host-action-superone-descriptors'
import {
  RENAME_SESSION_DESCRIPTION,
  SESSION_TAG_DESCRIPTION,
  SESSION_TAG_LIST_DESCRIPTION,
  PROJECT_LIST_DESCRIPTION,
  SESSION_LIST_DESCRIPTION,
  SESSION_SEARCH_DESCRIPTION,
  SESSION_READ_DESCRIPTION,
  SESSION_READ_MESSAGE_ID_DESCRIPTION,
  SESSION_READ_AROUND_DESCRIPTION,
  SESSION_READ_CURSOR_DESCRIPTION,
  SESSION_READ_LIMIT_DESCRIPTION,
  SESSION_READ_THINKING_DESCRIPTION,
  SESSION_TAGS_FILTER_DESCRIPTION,
  SESSION_TAG_MATCH_DESCRIPTION,
  SESSION_CLEANUP_DESCRIPTION,
  SESSION_CLEANUP_ACTION_DESCRIPTION
} from '../superone-tool-descriptions'
import { SESSION_TAG_INPUT_MAX } from '../session-tags'

/** Detail groups `environment_get_info` can add to the base row. */
export const ENVIRONMENT_INFO_GROUPS = ['hardware', 'usage'] as const
export type EnvironmentInfoGroup = typeof ENVIRONMENT_INFO_GROUPS[number]

/** Shared by the desktop definition and the remote descriptor, which must match byte for byte. */
export const ENVIRONMENT_GET_INFO_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    environmentIds: { type: 'array', items: { type: 'string' }, minItems: 1, description: ENVIRONMENT_GET_INFO_IDS_DESCRIPTION },
    include: { type: 'array', items: { type: 'string', enum: [...ENVIRONMENT_INFO_GROUPS] }, description: ENVIRONMENT_GET_INFO_INCLUDE_DESCRIPTION },
  },
  additionalProperties: false,
}

export const HOST_ACTION_ARCHIVE_DESCRIPTORS: HostActionSuperoneToolDescriptor[] = [
  { name: 'environment_get_info', description: ENVIRONMENT_GET_INFO_DESCRIPTION, inputSchema: ENVIRONMENT_GET_INFO_INPUT_SCHEMA },
  {
    "name": "session_rename",
    "description": RENAME_SESSION_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string",
          "description": "A concise 4-8 word title describing the current conversation topic.",
          "minLength": 1,
          "maxLength": 80
        },
        "tags": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "maxItems": SESSION_TAG_INPUT_MAX,
          "description": "Replace this session's tags (set). Pass 1–4 short kebab-case labels you choose, plus issue-N / pr-N when the session targets a tracker item. Reuse names from session_tag_list when they fit; invent when they don't. Empty array clears. Applied even when the title is user_locked."
        }
      },
      "required": [
        "title"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "session_tag",
    "description": SESSION_TAG_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        "sessionId": {
          "type": "string",
          "description": "One session to tag. Default: current. Mutually exclusive with sessionIds."
        },
        "sessionIds": {
          "type": "array",
          "items": { "type": "string" },
          "maxItems": 50,
          "description": "Bulk target ids (max 50). add required; set/remove not allowed. Mutually exclusive with sessionId."
        },
        "add": {
          "type": "array",
          "items": { "type": "string" },
          "maxItems": SESSION_TAG_INPUT_MAX,
          "description": "Tags to add (normalized, de-duped). Mutually exclusive with remove/set."
        },
        "remove": {
          "type": "array",
          "items": { "type": "string" },
          "maxItems": SESSION_TAG_INPUT_MAX,
          "description": "Tags to remove. Mutually exclusive with add/set."
        },
        "set": {
          "type": "array",
          "items": { "type": "string" },
          "maxItems": SESSION_TAG_INPUT_MAX,
          "description": "Replace all tags. Empty array clears. Mutually exclusive with add/remove."
        }
      },
      "additionalProperties": false
    }
  },
  {
    "name": "session_tag_list",
    "description": SESSION_TAG_LIST_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        environmentId: { type: 'string', description: ARCHIVE_ENVIRONMENT_DESCRIPTION },
        "query": {
          "type": "string",
          "description": "Case-insensitive substring filter on tag name."
        },
        "kind": {
          "type": "string",
          "enum": ["label", "ref", "all"],
          "description": "label (default) = topic labels; ref = issue-N / pr-N references; all = both."
        },
        "includeHidden": {
          "type": "boolean",
          "description": "Count hidden sessions. Default false."
        },
        "projectId": {
          "type": "string",
          "description": "List tags in this SuperOne project id only (from project_list). Mutually exclusive with allProjects. Default: current project."
        },
        "allProjects": {
          "type": "boolean",
          "description": "List tags across every SuperOne project. Mutually exclusive with projectId. Default false."
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 100,
          "description": "Max rows. Default 50, max 100."
        },
        "offset": {
          "type": "integer",
          "minimum": 0,
          "description": "Pagination offset. Default 0."
        }
      },
      "additionalProperties": false
    }
  },
  {
    "name": "project_list",
    "description": PROJECT_LIST_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        environmentId: { type: 'string', description: ARCHIVE_ENVIRONMENT_DESCRIPTION },
        "query": {
          "type": "string",
          "description": "Case-insensitive substring filter on project name or path."
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 100,
          "description": "Max rows. Default 50, max 100."
        },
        "offset": {
          "type": "integer",
          "minimum": 0,
          "description": "Pagination offset. Default 0."
        }
      },
      "additionalProperties": false
    }
  },
  {
    "name": "session_list",
    "description": SESSION_LIST_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        environmentId: { type: 'string', description: ARCHIVE_ENVIRONMENT_DESCRIPTION },
        "query": {
          "type": "string",
          "description": "Case-insensitive title substring filter."
        },
        "harness": {
          "type": "string",
          "enum": [
            "claude",
            "codex",
            "acp",
            "acp-grok",
            "acp-antigravity",
            "opencode"
          ],
          "description": "Filter by harness. `acp` matches both ACP harnesses."
        },
        "includeHidden": {
          "type": "boolean",
          "description": "Include hidden sessions. Default false."
        },
        "includePinnedOnly": {
          "type": "boolean",
          "description": "Only pinned sessions. Default false."
        },
        "parentOnly": {
          "type": "boolean",
          "description": "Exclude collab child sessions. Default false."
        },
        "olderThan": {
          "type": "string",
          "description": "ISO timestamp — only sessions last active before this."
        },
        "newerThan": {
          "type": "string",
          "description": "ISO timestamp — only sessions last active after this."
        },
        "tags": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "maxItems": 8,
          "description": SESSION_TAGS_FILTER_DESCRIPTION
        },
        "tagMatch": {
          "type": "string",
          "enum": [
            "any",
            "all"
          ],
          "description": SESSION_TAG_MATCH_DESCRIPTION
        },
        "projectId": {
          "type": "string",
          "description": "List sessions in this SuperOne project id only (from project_list). Mutually exclusive with allProjects. Default: current project."
        },
        "allProjects": {
          "type": "boolean",
          "description": "List sessions across every SuperOne project. Mutually exclusive with projectId. Default false."
        },
        "order": {
          "type": "string",
          "enum": [
            "last_active_desc",
            "last_active_asc",
            "created_desc",
            "created_asc",
            "message_count_desc",
            "message_count_asc",
            "size_desc",
            "size_asc"
          ],
          "description": "Sort order. Default last_active_desc. last_active_asc = oldest first. created_* by createdAt; message_count_* by message count; size_* ranks by approx transcript size and includes sizeBytes (character length of message JSON, not disk page-file bytes)."
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 50,
          "description": "Max rows. Default 20, max 50."
        },
        "offset": {
          "type": "integer",
          "minimum": 0,
          "description": "Pagination offset. Default 0."
        }
      },
      "additionalProperties": false
    }
  },
  {
    "name": "session_search",
    "description": SESSION_SEARCH_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        environmentId: { type: 'string', description: ARCHIVE_ENVIRONMENT_DESCRIPTION },
        "query": {
          "type": "string",
          "minLength": 1,
          "description": "Search terms (AND). Matches title and message text."
        },
        "harness": {
          "type": "string",
          "enum": [
            "claude",
            "codex",
            "acp",
            "acp-grok",
            "acp-antigravity",
            "opencode"
          ]
        },
        "sessionIds": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "maxItems": 32,
          "description": "Optional: restrict search to these session ids."
        },
        "role": {
          "type": "string",
          "enum": [
            "user",
            "assistant",
            "any"
          ],
          "description": "Message role filter. Default any."
        },
        "olderThan": {
          "type": "string",
          "description": "ISO timestamp — only messages created before this."
        },
        "newerThan": {
          "type": "string",
          "description": "ISO timestamp — only messages created after this."
        },
        "tags": {
          "type": "array",
          "items": { "type": "string" },
          "maxItems": 8,
          "description": SESSION_TAGS_FILTER_DESCRIPTION
        },
        "tagMatch": {
          "type": "string",
          "enum": ["any", "all"],
          "description": SESSION_TAG_MATCH_DESCRIPTION
        },
        "projectId": {
          "type": "string",
          "description": "Search this SuperOne project id only (from project_list). Mutually exclusive with allProjects. Default: current project."
        },
        "allProjects": {
          "type": "boolean",
          "description": "Search every SuperOne project. Mutually exclusive with projectId. Default false."
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 50,
          "description": "Max hits. Default 20, max 50."
        }
      },
      "required": [
        "query"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "session_read",
    "description": SESSION_READ_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        environmentId: { type: 'string', description: ARCHIVE_ENVIRONMENT_DESCRIPTION },
        "sessionId": {
          "type": "string",
          "minLength": 1,
          "description": "Target SuperOne session id from session_list or session_search (any project). Do not pass the current session."
        },
        "view": {
          "type": "string",
          "enum": [
            "meta",
            "user",
            "assistant",
            "text",
            "tools",
            "tool_detail"
          ],
          "description": "meta=metadata; user=user text only; assistant=assistant text + toolCount; text=both; tools=tool index; tool_detail=one tool (needs toolUseId). Default text."
        },
        "messageId": {
          "type": "string",
          "description": SESSION_READ_MESSAGE_ID_DESCRIPTION
        },
        "around": {
          "type": "integer",
          "minimum": 0,
          "maximum": 50,
          "description": SESSION_READ_AROUND_DESCRIPTION
        },
        "cursor": {
          "type": "integer",
          "description": SESSION_READ_CURSOR_DESCRIPTION
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 50,
          "description": SESSION_READ_LIMIT_DESCRIPTION
        },
        "includeThinking": {
          "type": "boolean",
          "description": SESSION_READ_THINKING_DESCRIPTION
        },
        "toolUseId": {
          "type": "string",
          "description": "Required for view=tool_detail."
        }
      },
      "required": [
        "sessionId"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "session_cleanup",
    "description": SESSION_CLEANUP_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "settle",
            "unsettle",
            "delete"
          ],
          "description": SESSION_CLEANUP_ACTION_DESCRIPTION
        },
        "sessionIds": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "minItems": 1,
          "maxItems": 50,
          "description": "Session ids from session_list to act on."
        },
        "includePinned": {
          "type": "boolean",
          "description": "Allow acting on pinned sessions. Default false (pinned are skipped)."
        },
        "maxDelete": {
          "type": "integer",
          "minimum": 1,
          "maximum": 50,
          "description": "Hard cap on sessions acted on. Default 50."
        }
      },
      "required": [
        "action",
        "sessionIds"
      ],
      "additionalProperties": false
    }
  }
]
