# Desktop guidance

Electron main/preload/renderer app. Root `CLAUDE.md` owns package conventions,
test scope, commit rules, and UI story coverage.

## Read for the task

| Change | Reference |
|---|---|
| IPC, stores, environment routing, session ownership, SQLite | [architecture.md](docs/agent-reference/architecture.md) |
| Build identity, installers, updater, versioning | [packaging.md](docs/agent-reference/packaging.md) |
| Theme, sidebar, icons, z-index, editor DOM | [styling.md](docs/agent-reference/styling.md) |
| Logs, event trace, raw tool debugging | [debugging.md](docs/agent-reference/debugging.md) |
| Test runner, integration fixtures, component tests | [testing.md](docs/agent-reference/testing.md) |
| Verify UI or ACP changes on a dev build over CDP | [self-verify.md](docs/agent-reference/self-verify.md) |
| Simulator/Android platform integration | [devices.md](docs/agent-reference/devices.md) |
| Mini-app Host, WebView, bridge APIs, packaging | [miniapps.md](docs/agent-reference/miniapps.md) |
| New dependencies, feature entry points, startup work, bundle size | [performance.md](docs/agent-reference/performance.md) |
| Composer slot, decision prompts, focus and draft rules | [composer.md](../../docs/features/composer.md) |
| AI image editing: targets, mask, the edit request and its exits | [image-ai-editor.md](docs/agent-reference/image-ai-editor.md) |

## Boundaries

- Renderer operations use the existing IPC and environment gateway. Session
  commands use `lib/session-client.ts` and `window.environment` for every host.
  Keep presence and realtime voice on
  `window.agent`; gate optional commands by served methods.
- Session and terminal control belong to the desktop domain's `ControlLeaseService`.
  `SessionLease` and `TerminalLease` fence authenticated window, phone and controller
  operations by the admitted lease ID and generation, including after awaits.
  Topic connections describe observers independently of control. Shared contracts
  live in `@superone/shared`.
- Database changes preserve old-client compatibility. Read the migration section
  of architecture before editing migrations; destructive schema changes require
  the documented staged compatibility process.
- Mini-app computation and tools run in the Node Host. WebViews render and exchange
  structured messages; they have no Node integration. New chat windows need the
  documented WebView guards before displaying mini-app content.
- Build identity comes from `variants.json`, not version-string inference.
- UI uses shared primitives, semantic tokens, and the `z-layers.ts` ladder.
  Follow scoped styling guidance when changing those surfaces.
- Keep the startup path lean. Heavy or optional libraries and SDKs load at the
  use site behind a lazy boundary, and nothing new blocks `createWindow`. When
  adding a dependency or a feature entry point, verify that the entry chunk and
  main bundle do not pick it up statically.

For a harness integration or an agent-tool change, use the matching repository
skill. Ordinary work inside a backend does not require an all-harness audit.
Verify the affected behavior and integration paths; use the root scoped-test rule.
