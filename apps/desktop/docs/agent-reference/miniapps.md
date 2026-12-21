# Mini-app integration (v2)

Mini-apps use strict frontend/backend separation so every app runs uniformly across local desktop, remote CLI nodes, and remote desktop nodes.

## Architecture & Key Modules

| Module | Path | Purpose |
|--------|------|---------|
| Shared Contracts | `packages/shared/src/miniapp-{author-api,host-api}.d.ts`, `miniapp-types.ts`, `miniapp-url.ts` | Author/host v2 types, `encodeMiniAppOrigin`, `miniAppPartition`, `miniAppStoreKey` |
| Guest Bridge | `packages/shared/src/miniapp-bridge/` | Pure ES2020 `createSuperoneApi`, RPC correlation/abort client, `postMessage` adapter, v1 `node` removal trap |
| Node RPC Contract | `packages/shared/src/environment/miniapp-rpc.ts` | Typed `miniapp.*` RPC payloads and `MiniAppsGateway` interface |
| Backend Runtime | `packages/runtime/src/miniapp/` | Electron-free `MiniAppRuntime`, zero-zod `schema.ts`, pure-Node `zip.ts`, `state.ts`, `packager.ts`, `assets.ts`, `dev-registry.ts`, `dev-server.ts`, `host-manager.ts`, `host-entry.ts`, `mcp-tools.ts`, `dev-tools.ts` |
| Node RPC Server | `packages/runtime/src/server/rpc-miniapps*.ts` | Dispatches all 32 `miniapp.*` RPC methods and `miniappHosts` / `miniapp` live topics |
| CLI Node Tools | `apps/cli/src/miniapp/agent-tools.ts` | Registers node-local `miniapp_*` MCP tools on CLI nodes |
| Desktop Gateway | `apps/desktop/src/main/environment/miniapps-gateway.ts` | Shared `createRpcMiniAppsGateway` used by both `RemoteEnvironmentGateway` and `LocalEnvironmentGateway` |
| Desktop Origin/Cache | `apps/desktop/src/main/miniapp/{miniapp-origin-registry,miniapp-asset-cache,miniapp-protocol,miniapp-webview-guard}.ts` | Authoritative origin registry, 64 MiB LRU ETag 304 cache, `Range` 206 support, strict attach guard |
| HMR Tunnel & Files | `apps/desktop/src/main/miniapp/{miniapp-loopback-route,miniapp-file-transfer}.ts` | Per-partition loopback proxy for remote dev HMR, chunked `downloadFile`, authenticated loopback `DownloadURL` drag-out |
| Desktop IPC | `apps/desktop/src/main/miniapp/{desktop-miniapp-runtime,desktop-miniapp-ipc,desktop-miniapp-legacy-ipc}.ts` | Active `DesktopDomain.miniApps` singleton bridge, environment-scoped IPC, and `setRemoteMiniAppUiHandler` |
| Remote Intercept Bridge | `apps/desktop/src/main/environment/remote-miniapp-intercept-bridge.ts` | Bridges `SESSION_DURABLE_EVENT.miniappToolInterceptOpen` / `clear` from remote sessions to desktop UI |
| Thin Preload | `apps/desktop/src/preload/miniapp-preload.ts` | Thin Electron transport wrapper over `@superone/shared/miniapp-bridge` |
| Renderer Store & Controller | `apps/desktop/src/renderer/src/stores/miniapp.ts`, `hooks/{miniapp-message-handler,useMiniAppRemoteActions}.ts` | Environment-scoped store keys, v2 message routing, remote UI Host Action handler |
| WebView Container | `apps/desktop/src/renderer/src/components/miniapp/MiniAppWebview.tsx` | Shared container using scoped `originHost` and `miniAppPartition(environmentId, appId)` |

## Security & Isolation

- Every mini-app origin is encoded as `superone-app://<appId>.<16-hex-scope-hash>` where the hash covers `(environmentId, projectId)`.
- Every WebView partition is `persist:miniapp-<appId>-<12-hex-env-hash>`.
- `miniapp-origin-registry.ts` is authoritative: `miniapp-protocol.ts` and `miniapp-webview-guard.ts` reject unregistered origins, cross-app origins, mismatched partitions, and foreign preloads.
- Any `BrowserWindow` that renders mini-app content must enable `webviewTag: true` and call `attachMiniAppWebviewGuards(win)`.
- Backend processes run via `child_process.fork` (`ELECTRON_RUN_AS_NODE=1` under Electron) with zero Electron imports in `packages/runtime` or `apps/cli`.

## Agent Access & Durable Intercepts

- `miniapp_list`, `miniapp_call`, `miniapp_open`, and all `miniapp_dev_*` tools execute on the node that owns the session.
- `miniapp_open`, `miniapp_dev_preview`, and `miniapp_dev_reload` dispatch UI requests to the controller desktop through `setRemoteMiniAppUiHandler` (gracefully returning headless results when no controller is attached).
- `renderer.intercept` tool calls emit durable `SESSION_DURABLE_EVENT.miniappToolInterceptOpen` / `miniappToolInterceptClear` events backed by `MiniAppInterceptRegistry` in `SessionRuntime`, and submit/cancel via `EnvironmentGateway.miniapps.toolInterceptSubmit` / `toolInterceptCancel`.

## Compatibility Notes

- `packages/shared/src/miniapp-api-runtime.js` remains exported solely because `packages/shared/src/generative-ui/widget-srcdoc.ts` still imports `createComposerApi` from it.
- Author-facing guides live in `apps/desktop/src/main/mcp/guides/`.
- Full design and phase log: [miniapp-remote-architecture proposal](../../../../docs/proposals/miniapp-remote-architecture.md) and [plan](../../../../docs/plans/miniapp-remote-architecture.md).
- Remote node integration: [remote-node-service.md](../../../../docs/architecture/remote-node-service.md).
