import type { HostActionSuperoneToolDescriptor } from './host-action-superone-descriptors'
import {
  SESSION_LIST_AGENTS_DESCRIPTION,
  SESSION_REQUEST_AGENTS_DESCRIPTION,
  LAUNCH_SUMMARY_DESCRIPTION,
  LAUNCH_TASK_DESCRIPTION,
  LAUNCH_MODE_DESCRIPTION,
  LAUNCH_SESSION_ID_DESCRIPTION,
  LAUNCH_PERMISSION_MODE_DESCRIPTION,
  LAUNCH_CWD_DESCRIPTION,
  LAUNCH_ENVIRONMENT_DESCRIPTION,
  LAUNCH_WORKTREE_DESCRIPTION,
  LAUNCH_BRANCH_NAME_DESCRIPTION,
  SESSION_START_DESCRIPTION,
  START_LAUNCH_ID_DESCRIPTION,
  SESSION_SEND_DESCRIPTION,
  SESSION_SEND_TO_DESCRIPTION,
  SESSION_SEND_CONTENT_DESCRIPTION,
  SESSION_RETRIEVE_DESCRIPTION,
  SESSION_RETRIEVE_FROM_DESCRIPTION,
  SESSION_DETACH_DESCRIPTION,
  SESSION_DETACH_SESSION_ID_DESCRIPTION,
  SESSION_SUGGEST_TASK_DESCRIPTION,
  SUGGEST_TASK_TITLE_DESCRIPTION,
  SUGGEST_TASK_TLDR_DESCRIPTION,
  SUGGEST_TASK_PROMPT_DESCRIPTION,
  SUGGEST_TASK_CWD_DESCRIPTION
} from '../superone-tool-descriptions'

/** Shared with the desktop descriptor, which must match it exactly. */
export const SESSION_LIST_AGENTS_INPUT_SCHEMA: HostActionSuperoneToolDescriptor['inputSchema'] = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'An agent id from the list. Returns what a launch of that agent can set.' },
    environment: { type: 'string', description: 'With id: the environmentId the agent is listed under in environments[].' },
  },
  additionalProperties: false,
}

/** Shared with the desktop descriptor, which must match it exactly. */
export const SESSION_SUGGEST_TASK_INPUT_SCHEMA: HostActionSuperoneToolDescriptor['inputSchema'] = {
  type: 'object',
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 60, description: SUGGEST_TASK_TITLE_DESCRIPTION },
    tldr: { type: 'string', minLength: 1, description: SUGGEST_TASK_TLDR_DESCRIPTION },
    prompt: { type: 'string', minLength: 1, description: SUGGEST_TASK_PROMPT_DESCRIPTION },
    cwd: { type: 'string', description: SUGGEST_TASK_CWD_DESCRIPTION },
  },
  required: ['title', 'tldr', 'prompt'],
  additionalProperties: false,
}

export const HOST_ACTION_COLLABORATION_DESCRIPTORS: HostActionSuperoneToolDescriptor[] = [
  {
    "name": "session_collab_list_agents",
    "description": SESSION_LIST_AGENTS_DESCRIPTION,
    "inputSchema": SESSION_LIST_AGENTS_INPUT_SCHEMA
  },
  {
    "name": "session_collab_request",
    "description": SESSION_REQUEST_AGENTS_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        "launches": {
          "type": "array",
          "minItems": 1,
          "maxItems": 16,
          "items": {
            "type": "object",
            "properties": {
              "launchId": {
                "type": "string",
                "description": "Optional caller correlation id."
              },
              "mode": {
                "type": "string",
                "enum": [
                  "spawn",
                  "handoff",
                  "link"
                ],
                "description": LAUNCH_MODE_DESCRIPTION
              },
              "sessionId": {
                "type": "string",
                "minLength": 1,
                "description": LAUNCH_SESSION_ID_DESCRIPTION
              },
              "environment": {
                "type": "string",
                "minLength": 1,
                "description": LAUNCH_ENVIRONMENT_DESCRIPTION
              },
              "agentId": {
                "type": "string",
                "description": "Agent profile id from session_collab_list_agents. Required for mode \"spawn\" and \"handoff\"; omit for \"link\"."
              },
              "summary": {
                "type": "string",
                "minLength": 1,
                "description": LAUNCH_SUMMARY_DESCRIPTION
              },
              "name": {
                "type": "string",
                "minLength": 1,
                "maxLength": 64,
                "description": "Spawn/handoff: human-friendly session label (e.g. \"Alice\"). Link: optional; defaults to peer session title."
              },
              "role": {
                "type": "string",
                "minLength": 1,
                "maxLength": 64,
                "description": "Spawn/handoff: role for title \"Name - Role\". Link: optional; defaults to \"Peer\"."
              },
              "config": {
                "type": "object",
                "description": "Spawn and handoff only. Ignored for mode \"link\".",
                "properties": {
                  "model": {
                    "type": "string"
                  },
                  "effort": {
                    "type": "string"
                  },
                  "fastMode": {
                    "type": "boolean",
                    "description": "Codex only. Enable the selected model's Fast service tier for this agent session."
                  },
                  "apiProviderId": {
                    "type": "string"
                  },
                  "permissionMode": {
                    "type": "string",
                    "enum": [
                      "default",
                      "acceptEdits",
                      "bypassPermissions",
                      "plan",
                      "dontAsk",
                      "auto",
                      "agent"
                    ],
                    "description": LAUNCH_PERMISSION_MODE_DESCRIPTION
                  },
                  "sandboxMode": {
                    "type": "string",
                    "enum": [
                      "off",
                      "on",
                      "auto"
                    ]
                  },
                  "cwd": {
                    "type": "string",
                    "description": LAUNCH_CWD_DESCRIPTION
                  },
                  "worktree": {
                    "type": "object",
                    "description": LAUNCH_WORKTREE_DESCRIPTION,
                    "properties": {
                      "enabled": {
                        "type": "boolean"
                      },
                      "baseBranch": {
                        "type": "string"
                      },
                      "mode": {
                        "type": "string",
                        "enum": [
                          "branch",
                          "attach",
                          "detach"
                        ]
                      },
                      "branchName": {
                        "type": "string",
                        "description": LAUNCH_BRANCH_NAME_DESCRIPTION
                      },
                      "carryLocalChanges": {
                        "type": "boolean"
                      }
                    },
                    "required": [
                      "enabled",
                      "baseBranch",
                      "mode"
                    ],
                    "additionalProperties": false
                  },
                  "harnessConfig": {
                    "type": "object"
                  }
                },
                "additionalProperties": false
              }
            },
            "required": [
              "summary"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "launches"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "session_collab_start",
    "description": SESSION_START_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        "launchId": {
          "type": "string",
          "minLength": 1,
          "description": START_LAUNCH_ID_DESCRIPTION
        },
        "task": {
          "type": "string",
          "description": LAUNCH_TASK_DESCRIPTION
        }
      },
      "required": [
        "launchId"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "session_collab_send",
    "description": SESSION_SEND_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        "to": {
          "type": "string",
          "description": SESSION_SEND_TO_DESCRIPTION
        },
        "content": {
          "type": "string",
          "maxLength": 100000,
          "description": SESSION_SEND_CONTENT_DESCRIPTION
        },
        "clientMessageId": {
          "type": "string"
        }
      },
      "required": [
        "content"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "session_collab_retrieve",
    "description": SESSION_RETRIEVE_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        "from": {
          "type": "array",
          "maxItems": 32,
          "items": {
            "type": "string"
          },
          "description": SESSION_RETRIEVE_FROM_DESCRIPTION
        }
      },
      "additionalProperties": false
    }
  },
  {
    "name": "session_collab_detach",
    "description": SESSION_DETACH_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        "sessionId": {
          "type": "string",
          "minLength": 1,
          "description": SESSION_DETACH_SESSION_ID_DESCRIPTION
        }
      },
      "required": [
        "sessionId"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "session_suggest_task",
    "description": SESSION_SUGGEST_TASK_DESCRIPTION,
    "inputSchema": SESSION_SUGGEST_TASK_INPUT_SCHEMA
  }
]
