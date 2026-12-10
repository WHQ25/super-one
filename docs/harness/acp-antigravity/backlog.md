# Antigravity (ACP) capability backlog

| Capability | Introduced | Benefit | Cost / Risk | Decision | Reason |
|---|---|---|---|---|---|
| SuperOne R2 mirror for `agy-acp-server` archives | 1.3.0 | Faster fallback in regions where `dl.google.com` is slow | Requires release sync pipeline updates | `rejected` | User requested direct download from Google (`dl.google.com`) without R2 mirror sync for now |
| Structured multi-answer payload back to `agent_ask_user` | 1.3.0 | Returns free-text answers directly inside `RequestPermissionResponse._meta` | Antigravity ACP `RequestPermissionResponse` currently only consumes standard `selected` / `cancelled` option outcomes | `open` | Revisit when upstream ACP schema documents structured answer fields on `RequestPermissionResponse` |
| Native ACP `logout`, `session/list`, and `session/close` RPCs | 1.5.3 | Direct wire sign-out and session enumeration | SuperOne already owns auth state (`AntigravityAuthService`) and SQLite session lifecycle across harnesses | `rejected` | Redundant with host-managed auth and session lifecycle |
| SuperOne sign-in flow on a headless node | 1.5.27 | A node signs in to Antigravity without a desktop | The node strips ambient Google credentials like desktop and has no sign-in UI (`shell.openExternal`) | `rejected` | The user signs in by running `agy` on the node; the default `cli` account reuses that login ([contract 3](contracts.md#3-native-gemini--os-keyring-reuse-per-process-tmpdir-and-ambient-env-stripping-observed-in-130--153)). Without it, a turn stops with `ANTIGRAVITY_AUTH_REQUIRED`, which says so |
| Node `agy` on Linux | 1.5.27 | Nodes run Linux | Spawn context, sandbox flags and the per-turn temp dir were checked only on macOS | `open` | Check with a real `agy` turn on a Linux node |
