# Node.js MiniApp Backend (`activate(context)`)

Mini-Apps v2 split execution cleanly:

- **Backend (`manifest.main`)**: headless Node.js child process running on the execution environment (local desktop, remote CLI node, or remote desktop node) under `@superone/runtime/miniapp`.
- **Frontend (`index.html` / `templates.*`)**: sandboxed WebView on the controller client communicating via `window.superone.backend` (request/response RPC + events).

## Entry module

```js
export async function activate(context) {
  context.subscriptions.push(
    context.rpc.handle('double', async ({ value }, ctx) => {
      return { result: Number(value) * 2, clientId: ctx.clientId }
    }),
    context.tools.handle('calculate', async ({ value }) => {
      const result = Number(value) * 2
      context.events.emit('calculated', { result })
      return { result }
    }),
  )
}

export async function deactivate() {}
```

The entry must export `activate(context)`. `deactivate()` is optional.

## Context

| Member | Purpose |
|---|---|
| `appId` | Current manifest app ID. |
| `appPath` | Installed or development mini-app root on the owning node. |
| `environment` | `{ environmentId, platform: { os, arch } }` describing the execution node. |
| `workspace.projectId` | Owning project ID (`null` for user-scoped context). |
| `workspace.rootPath` | Current workspace root on the execution node. |
| `workspace.storagePath` | Private workspace-scoped directory (shared across git worktrees). Create with `mkdir({ recursive: true })`. |
| `globalStoragePath` | Private machine-wide directory for this mini-app. |
| `workspaceState` | JSON-serializable SQLite-backed KV store scoped to the workspace. |
| `globalState` | JSON-serializable SQLite-backed KV store shared across workspaces. |
| `rpc.handle(method, handler)` | Handle `window.superone.backend.call(method, params)`. Handler receives `(params, ctx)` with `{ clientId, sessionId?, signal }`. Returns a disposable. |
| `events.emit(event, payload?)` | Broadcast an event to all connected clients. |
| `events.emitTo(clientId, event, payload?)` | Send an event to one specific client. |
| `clients.list()` | List connected clients (`{ clientId, sessionId?, surface }`). |
| `clients.onConnect(handler)` | Fires when a frontend client connects. Returns a disposable. |
| `clients.onDisconnect(handler)` | Fires when a frontend client disconnects. Returns a disposable. |
| `tools.handle(name, handler)` | Implement a tool declared in `manifest.tools`. Handler receives `(args, ctx)` with trusted `{ session, callId, signal }`. |
| `subscriptions` | Push disposables here for reverse-order cleanup on deactivate. |
| `version` | SuperOne version running this backend. |
| `setStatus(text)` | Publish a short runtime status string shown in connected clients. Pass `''` to clear. |

Removed v1 backend members (`context.host`, `context.agent`, `context.layout`, `context.composer`, `context.locale`, `context.webview`) throw explicit migration errors. Move those calls to the frontend under `window.superone.*`.

## Frontend bridge

```js
const value = await window.superone.backend.call('double', { value: 21 })
const off = window.superone.backend.on('calculated', (payload) => render(payload))
const offState = window.superone.backend.onStateChange((state) => {
  // 'connected' | 'reconnecting' | 'stopped'
})
```

RPC calls support `{ timeoutMs, signal }` cancellation; `AbortSignal` aborts send `miniapp.rpcCancel` to the node so the backend's `ctx.signal` fires promptly.

## State and storage

```js
const count = (await context.workspaceState.get('count')) ?? 0
await context.workspaceState.update('count', count + 1)
await context.globalState.update('preferredModel', 'fast')
```

`update(key, undefined)` deletes a key. `keys()` lists stored keys.

## Lifecycle

- The backend starts on demand for `miniapp.open`, `miniapp.rpc`, or agent tool calls.
- `activate()` completes before RPCs or tool calls execute.
- On client disconnect, in-flight RPCs belonging to that client abort immediately.
- Non-`background` backends stop after a grace period once the last client disconnects.
- `background: true` backends stay running until explicitly stopped, uninstalled, or node shutdown.
