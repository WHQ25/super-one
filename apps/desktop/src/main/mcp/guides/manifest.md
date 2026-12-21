# Mini-App Manifest (v2)

Every mini-app has a `manifest.json` at its runtime root.

## Fields

| Field | Required | Description |
|---|---:|---|
| `appId` | yes | Unique lowercase ID: `^[a-z0-9][a-z0-9_-]*$`. |
| `apiVersion` | recommended | Set to `2` for v2 frontend/backend separation. `1` and removed v1 keys are rejected. |
| `name` | yes | Display name. |
| `main` | yes | Relative `.js`, `.mjs`, or `.cjs` headless backend entry. |
| `version` | for packaging | Semver. |
| `author` | for packaging | `{ name, email?, url? }`. |
| `description` | no | Catalog description. |
| `logo` | no | Relative PNG icon. |
| `preferWidth` | no | Initial panel width, 400–2000 px. |
| `background` | no | `true` if the backend stays active after all clients disconnect. Default `false`. |
| `tools` | no | Agent-facing tool declarations. |
| `templates` | no | Template name to relative HTML path for popovers and tool renderers. |
| `permissions` | no | `network` and `media` grants. |

Minimal v2 manifest:

```json
{
  "appId": "weather",
  "apiVersion": 2,
  "name": "Weather",
  "main": "node.js"
}
```

## Background capability

By default, a backend stops after a short grace window once its last client disconnects, and respawns automatically on the next `open`, `rpc`, or agent tool call. Declare `background: true` only when the app must keep running with no UI mounted (timers, watchers, background jobs).

## Runtime entries

| Entry | Runtime | Responsibility |
|---|---|---|
| `main` | Node.js process on execution node | Computation, tools, RPC handlers, events, storage, subprocesses. No GUI APIs. |
| `index.html` and `templates.*` | Controller WebView | Rendering, user interaction, `window.superone.{backend,host,agent,layout,composer,ui}`. |

Each HTML path is an independent document and does not share memory with other templates or the backend. Use `window.superone.backend.call()` / `on()` and persistent backend storage to share state.

## React / Vite entries

Vite builds the frontend; Bun builds the backend:

```json
{
  "scripts": {
    "build": "vite build && bun build src/node.ts --target=node --format=esm --outfile=dist/node.js"
  }
}
```

Every template HTML must be a Vite Rollup input so it is emitted into `dist`. `public/manifest.json` must point to built paths such as `node.js`, `confirm.html`, and `result.html`.

## Related topics

- `api-host` — headless backend `activate(context)` API
- `tools` — tool schema and durable inline renderers
- `permissions` — permission grants
- `packaging` — validation and `.s1app` distribution
