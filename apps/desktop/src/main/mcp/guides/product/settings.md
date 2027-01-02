# Settings tools

Use `config_read` to discover domains and exact field keys. Use `config_apply`
with either `changes` or one `resource` operation. Every write waits for the
user's editable confirmation; cancellation, rejection and turn interruption
apply nothing. App preferences and global resources affect the controlling
desktop. Writes require a local session that can present the confirmation;
callers without one receive an error with no changes.

## App preferences

| Domain | Fields |
|---|---|
| `general` | `powerMode`, `notificationsEnabled`, `notificationPermission`, `notificationQuestion`, `notificationPlan`, `notificationConfirm`, `notificationCompleted`, `notificationStalled`, `experimentalClaudeOpenAiChatEnabled`, plus the existing general settings |
| `appearance` | `themeMode`: `system`, `light`, `dark`, plus fonts and palettes |
| `agent-claude` | `claudeDrawModInterfaces`, `claudeModDevFolders`, plus model/effort/permission defaults |
| `agent-codex` | Model/effort/permission/Fast defaults. The realtime voice is a ChatGPT account preference set in Preferences, not here |
| `agent-dsh` | `dshSubagentModelSelection`, plus permission defaults |

JSON fields accept native arrays/objects. The confirmation shows editable JSON,
which is validated again before saving. `claudeModDevFolders` is an array of
absolute directory paths; `[]` clears it. `dshSubagentModelSelection` replaces
the preference with `{ enabled: boolean, allowedModels: [{ provider, model }] }`.

`powerMode` accepts `system`, `prevent-idle-sleep`, or `lid-closed-on-ac`.
The closed-lid option can require separate OS administrator approval.

## Provider keys

Never ask the user to paste an API key into the chat. The confirmation dialog has
a password input for it, and results only show a masked value.

- Creating an `ai-provider` or `custom-platform`: leave out `secret` / `apiKey`.
  The dialog always asks for it, unless an `ai-provider` sets `secretEnv`.
- Replacing a stored key: update the `ai-provider` record with `"secret": ""`.
  The user enters the new key; leaving it blank keeps the stored one.

A result with a `hint` about an empty key means the user confirmed without one.
Local providers often need none.

## Resource preferences

Read the domain, then its `recordId`, before updating it. Supported operations
and field names come from the domain's read result.

| Domain | Record | Update |
|---|---|---|
| `default-provider` | `chat:claude`, `chat:codex`, `chat:dsh`, `media:image`, `media:video`, `tts`, `asr`, `decision` | `credentialId`; null or empty clears the binding. The record lists compatible `availableCredentials`. |
| `project-claude` | Current session's project path, returned by the domain read | `outputStyle`; empty restores the project default. Other project settings are preserved. |
| `app-icon` | `app-icon` (development builds only) | `filePath`: absolute local PNG/JPEG path, at most 10 MB. null or empty restores the built-in icon. Use an image prepared with the desired padding and shape. |

For example, after reading the `default-provider` domain and its `media:image`
record:

```json
{
  "resource": {
    "resource": "default-provider",
    "operation": "update",
    "recordId": "media:image",
    "values": { "credentialId": "<compatible credential id>" }
  }
}
```

The fast inner loop (`jevFastLoopEnabled` in `general`) asks the decision model
bound to the `decision` record. To set one up, create an `ai-provider` key on a
platform with a decision endpoint and enable a model on it, then select that key:

```json
{
  "resource": {
    "resource": "ai-provider",
    "operation": "create",
    "values": {
      "platformId": "typesafe",
      "planId": "api",
      "name": "Jev",
      "models": [{ "id": "jev-1.13.0", "tasks": ["decision"] }]
    }
  }
}
```

`typesafe` has one endpoint. On `openai` and `gemini` the decision models live on
the `decisions` endpoint, so pass `"endpointId": "decisions"` with `models`
(`gpt-6-luna`, `gemini-decision-1`). The loop's thresholds are calibrated on
`jev-1.13.0`; other models run on the same thresholds, unvalidated.

Default bindings do not replace explicit per-session provider overrides.
