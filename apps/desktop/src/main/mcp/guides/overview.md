# Mini-App Development Guide (v2)

Personal paths use `$SUPERONE_HOME`: `~/.superone` for stable, `~/.superone/alpha` for alpha, and `~/.superone/dev` for dev (or an explicit absolute override). Project paths use `<project>/.superone`, with `/alpha` or `/dev` for those variants. No cross-variant fallback or migration is performed.

Mini-Apps v2 enforce strict frontend/backend separation so the same app runs uniformly on local desktop, remote CLI nodes, and remote desktop nodes.

- The **backend** (`manifest.main`) runs as a headless Node.js process on the execution environment (managed by `@superone/runtime/miniapp`). It owns computation, agent-facing tools, storage, RPC handlers, and emitted events.
- The **frontend** (`index.html` and `templates.*`) runs inside a sandboxed WebView on the controller client. It owns rendering, host UI/clipboard/agent/layout calls, and anchored overlays via `@superone/shared/miniapp-bridge` (`window.superone.*`).

## Architecture

```text
AI agent → miniapp_call → Node MiniAppRuntime → tool result
                               ↕ RPC & events (local IPC or remote WebSocket)
Controller WebView → window.superone.{backend,host,agent,layout,composer,ui}
```

- `manifest.apiVersion` is `2`; removed v1 UI/host keys on `context` and `window.superone.node` throw explicit migration errors.
- One backend process runs per `(environmentId, projectId, appId)` on its owning node.
- Every WebView uses an environment-scoped origin `superone-app://<appId>.<16-hex-scope-hash>` and partition `persist:miniapp-<appId>-<12-hex-env-hash>`.
- Assets are fetched through `EnvironmentGateway.miniapps.readAsset` with ETag 304 caching and `Range` support.
- `window.superone.*` is injected by a context-isolated preload; Node integration stays disabled in WebViews.
- Remote dev servers tunnel HMR WebSockets (`ws://localhost:<port>`) over the per-partition loopback proxy when the node advertises `loopbackTunnelV1`.

Read `api-host` for backend `context`, `manifest` for entries, `tools` for agent tools and inline UI, `api-agent` for chat integration, and `api-system` for host UI/system APIs.

## Development workflow

1. Use `miniapp_dev_setup` for a new app or `miniapp_dev_register` for an existing source directory on the active node.
2. Implement pure backend handlers in `manifest.main` (`context.rpc.handle`, `context.events.emit`, `context.tools.handle`).
3. Implement the frontend against `window.superone.*` (`backend`, `host`, `agent`, `layout`, `composer`, `ui`, `environment`, `capabilities`).
4. Check `window.superone.capabilities` before calling desktop-only APIs such as `revealInFolder` on remote environments (prefer `host.downloadFile` for remote downloads).
5. Build if using React/Vite, test with `miniapp_dev_reload` / `miniapp_dev_preview` / `browser_*`, and package with `miniapp_dev_pack` when distributing.

## Choosing a template

Use `vanilla` for small/medium zero-build apps or `react` for component-heavy apps with Vite + TypeScript + Tailwind. Both templates scaffold `apiVersion: 2`:

```text
manifest.json / public/manifest.json
index.html                  # main WebView
node.js / src/node.ts       # headless Node backend
```

## Where the app lives

- `scope: "project"`: visible only for one project on its execution node.
- `scope: "user"`: visible across projects on that node.

Development apps are registered in `$SUPERONE_HOME/dev-registry.json` on the owning node.

## Do you need tools?

Add a tool only when the agent must trigger computation or push conversation data. User-driven refresh, browsing, and state updates should use `window.superone.backend.call(...)` and `context.rpc.handle(...)`.

```js
export function activate(context) {
  context.subscriptions.push(
    context.rpc.handle('refresh', async () => analyze()),
    context.tools.handle('set_data', async ({ rows }) => {
      const result = analyze(rows)
      context.events.emit('analysis', result)
      return result
    }),
  )
}
```

```js
const off = window.superone.backend.on('analysis', (result) => render(result))
const initial = await window.superone.backend.call('refresh')
```

## Related topics

- `manifest` — entries, `apiVersion: 2`, tools, templates
- `api-host` — headless backend `activate(context)` API
- `api-agent` — frontend `window.superone.agent.*`
- `api-system` — frontend `window.superone.host.*`
- `tools` — tool declarations and durable inline renderers
- `debugging` — `browser_*` debugging, HMR loopback tunnel, and previews
- `permissions` — WebView permissions
- `packaging` — validation and `.s1app` distribution
