import type { HostActionSuperoneToolDescriptor } from './host-action-superone-descriptors'
import {
  AUTOMATION_LIST_DESCRIPTION,
  AUTOMATION_APPLY_DESCRIPTION,
  AUTOMATION_DELETE_DESCRIPTION,
} from '../superone-tool-descriptions'

export const HOST_ACTION_AUTOMATION_DESCRIPTORS: HostActionSuperoneToolDescriptor[] = [
  {
    "name": "automation_list",
    "description": AUTOMATION_LIST_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "description": "When set, return full detail for this automation (must belong to the current project)."
        },
        "enabled": {
          "type": "boolean",
          "description": "Filter by enabled state. Omit for all."
        },
        "query": {
          "type": "string",
          "description": "Case-insensitive name substring filter."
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
        },
        "botId": {
          "type": "string",
          "description": "Bots only: list this bot's routines instead of the current project's automations, wherever the bot runs. Only the main bot may name another bot."
        }
      },
      "additionalProperties": false
    }
  },
  {
    "name": "automation_apply",
    "description": AUTOMATION_APPLY_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "create",
            "update"
          ],
          "description": "create a new automation, or update an existing one (including toggle enabled)."
        },
        "id": {
          "type": "string",
          "description": "Required for update. Automation id from automation_list."
        },
        "name": {
          "type": "string",
          "description": "Display name. Required for create; optional for update."
        },
        "prompt": {
          "type": "string",
          "description": "Prompt sent to the agent when the automation runs. Required for create; optional for update."
        },
        "enabled": {
          "type": "boolean",
          "description": "Whether the scheduler will run this automation. Create defaults to true; use false to pause."
        },
        "botId": {
          "type": "string",
          "description": "Bots only: whose routine this is. Defaults to the calling bot; only the main bot may name another bot. Needed to update a routine of a bot on another computer."
        },
        "runTarget": {
          "type": "string",
          "enum": ["isolated", "home"],
          "description": "Bots only: isolated (default) runs in a fresh background session and leaves a result card in the Home Thread; home runs as a turn in the Home Thread (a heartbeat) and is skipped when the thread is busy. At most every 15 minutes."
        },
        "schedule": {
          "type": "object",
          "description": "When to run. one-time needs runAt or runAts (ISO); recurring needs cron or crons; manual has no timer (run manually or via webhook). Always include summary. Preset fields and examples: read_manual({ domain: \"product\", topic: \"automation\" }).",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "one-time",
                "recurring",
                "manual"
              ]
            },
            "cron": {
              "type": "string",
              "description": "Cron expression for recurring (required when type=recurring unless crons is set)."
            },
            "crons": {
              "type": "array",
              "items": {
                "type": "string"
              },
              "description": "Multiple cron expressions for recurring schedules with different times per day."
            },
            "runAt": {
              "type": "string",
              "description": "ISO timestamp for one-time (required when type=one-time unless runAts is set)."
            },
            "runAts": {
              "type": "array",
              "items": {
                "type": "string"
              },
              "description": "Multiple ISO timestamps for one-time schedules."
            },
            "preset": {
              "type": "string",
              "enum": [
                "hourly",
                "daily",
                "weekly",
                "monthly",
                "custom"
              ]
            },
            "timeOfDay": {
              "type": "string",
              "description": "HH:mm local time hint for daily/weekly/monthly presets."
            },
            "timesOfDay": {
              "type": "array",
              "items": {
                "type": "string"
              },
              "description": "Multiple HH:mm local time hints for daily preset."
            },
            "dayOfWeek": {
              "type": "array",
              "items": {
                "type": "integer",
                "minimum": 0,
                "maximum": 6
              },
              "description": "0=Sun … 6=Sat for weekly preset."
            },
            "weeklySchedules": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "day": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 6
                  },
                  "times": {
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  }
                },
                "required": [
                  "day",
                  "times"
                ],
                "additionalProperties": false
              },
              "description": "Per-weekday times (day 0=Sun … 6=Sat, times HH:mm) for weekly preset."
            },
            "dayOfMonth": {
              "type": "array",
              "items": {
                "type": "integer",
                "minimum": 1,
                "maximum": 31
              },
              "description": "1–31 for monthly preset."
            },
            "monthlySchedules": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "day": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 31
                  },
                  "times": {
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  }
                },
                "required": [
                  "day",
                  "times"
                ],
                "additionalProperties": false
              },
              "description": "Per-day times (day 1–31, times HH:mm) for monthly preset."
            },
            "minuteOfHour": {
              "type": "integer",
              "minimum": 0,
              "maximum": 59,
              "description": "Minute for hourly preset."
            },
            "minutesOfHour": {
              "type": "array",
              "items": {
                "type": "integer",
                "minimum": 0,
                "maximum": 59
              },
              "description": "Multiple minutes (0–59) for hourly preset."
            },
            "summary": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200,
              "description": "Natural-language schedule shown in the list and confirm dialog, in the user's language (e.g. \"Every weekday at 9:00 AM\"). Required for create."
            }
          },
          "required": [
            "type",
            "summary"
          ],
          "additionalProperties": false
        },
        "agentConfig": {
          "type": "object",
          "description": "Harness and run config; only type is required. Create inherits the current session's harness, model, effort, and provider when omitted (or same harness), with unattended permissions. Field-by-field: read_manual({ domain: \"product\", topic: \"automation\" }).",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "claude",
                "codex",
                "acp",
                "opencode"
              ]
            },
            "agentName": {
              "type": "string",
              "description": "Claude only: named agent profile."
            },
            "model": {
              "type": "string"
            },
            "effort": {
              "type": "string",
              "description": "Unified effort (Claude levels, Codex reasoning, ACP mode ids)."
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
              "description": "Unified permission mode. Prefer bypassPermissions for unattended runs."
            },
            "sandboxMode": {
              "type": "string",
              "enum": [
                "off",
                "on",
                "auto"
              ],
              "description": "Claude sandbox (ignored by other harnesses)."
            },
            "apiProviderId": {
              "type": "string",
              "description": "Optional third-party AI provider credential id (claude/codex)."
            },
            "acpAgentId": {
              "type": "string",
              "description": "ACP only: agent id (e.g. grok-build)."
            },
            "reasoningEffort": {
              "type": "string",
              "enum": [
                "minimal",
                "low",
                "medium",
                "high",
                "xhigh",
                "max",
                "ultra"
              ],
              "description": "Codex legacy alias for effort."
            },
            "permissionPreset": {
              "type": "string",
              "enum": [
                "read-only",
                "default",
                "auto-review",
                "full-access"
              ],
              "description": "Codex legacy alias for permissionMode (full-access ≈ bypassPermissions)."
            },
            "worktree": {
              "type": "object",
              "description": "Where the automation runs: { kind: \"local\" } (default, project root), { kind: \"existing\", path, branch? }, or { kind: \"create\", baseBranch, mode?, branchName?, carryLocalChanges? } (creates a worktree on each run; mode defaults to \"branch\", use \"detach\" for detached HEAD).",
              "properties": {
                "kind": {
                  "type": "string",
                  "enum": [
                    "local",
                    "existing",
                    "create"
                  ]
                },
                "path": {
                  "type": "string",
                  "description": "Worktree path (required when kind=\"existing\")."
                },
                "branch": {
                  "type": "string",
                  "description": "Optional branch label for kind=\"existing\"."
                },
                "baseBranch": {
                  "type": "string",
                  "description": "Base ref/branch to create from (required when kind=\"create\")."
                },
                "mode": {
                  "type": "string",
                  "enum": [
                    "branch",
                    "attach",
                    "detach"
                  ],
                  "description": "Worktree creation mode for kind=\"create\" (default \"branch\")."
                },
                "branchName": {
                  "type": "string",
                  "description": "Optional branch name for kind=\"create\" (auto-generated when omitted)."
                },
                "carryLocalChanges": {
                  "type": "boolean",
                  "description": "Carry uncommitted local changes into the new worktree for kind=\"create\"."
                }
              },
              "required": [
                "kind"
              ],
              "additionalProperties": false
            }
          },
          "required": [
            "type"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "action"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "automation_delete",
    "description": AUTOMATION_DELETE_DESCRIPTION,
    "inputSchema": {
      "type": "object",
      "properties": {
        "ids": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "minItems": 1,
          "maxItems": 20,
          "description": "Automation ids from automation_list to delete (current project, or the bot named by botId)."
        },
        "botId": {
          "type": "string",
          "description": "Bots only: the ids are routines of this bot, wherever it runs. Only the main bot may name another bot."
        }
      },
      "required": ["ids"],
      "additionalProperties": false
    }
  }
]
