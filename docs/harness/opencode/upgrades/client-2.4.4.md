# OpenCode `@opencode/client` 2.3.2 → 2.4.4

Status: executed · Client: `@opencode/client` 2.4.4, legacy `@opencode-ai/sdk` 1.19.6 · Date: 2026-12-03

## 1. Scope

Bump the shared desktop and node V2 client from `@opencode/client` `2.3.2`
(2026-11-18) to `2.4.4` (2026-12-03), and the legacy 1.x path from
`@opencode-ai/sdk` 1.18.26 to `^1.19.6`. Client versions track the opencode
server tags v2.4.0–v2.4.4 one-to-one; `@opencode/schema` and
`@opencode/protocol` move in lockstep and the `effect` peer stays 4.1.0.

## 2. Upstream changes

| Version | Change | Tag | Note |
|---|---|---|---|
| 2.4.x client | 27 new methods, all `experimental.*` (blob CRUD, `skill.file`, `flag.get`, `job.cancel`, `machine.*`, `push.*`, `space.*`, `browser.tunnel`) | [none] | No removed method; deprecated top-level aliases still present |
| 2.4.x client | `V2Event` adds `experimental.job.updated`, `experimental.push.updated`, `experimental.space.*`; `AgentInfo.instructions?`; `ModelInfo.experimental.speed?`; `ModelType` adds `realtime`, `embedding`, `transcription` | [none] | `GET /api/model` still returns chat models by default |
| 2.4.x client | `ExperimentalBlobGetInput.id` renamed to `blobID` | [none] | Unused |
| 2.4.x client | `session.prompt` declares 502; `session.shell` declares 409 and 503 | [benefit] | Tagged errors with the server message instead of `UnexpectedStatus` |
| 2.4.1 | Aborted event subscription ends immediately even with buffered events | [benefit] | `opencode-v2-client.ts` event loop |
| 2.4.x service | Spawned service clears `APPIMAGE`, `APPDIR`, `ARGV0`, `OWD`; empty `XDG_STATE_HOME` treated as unset | [benefit] | Linux AppImage desktop; SuperOne passes explicit paths |
| 2.4.0 server | Assistant parts stored in a `session_part` table with cascade delete | [none] | Private database copies keep `foreign_keys = ON`, so pruning other sessions also prunes their parts |
| 1.19.x legacy SDK | Config types only (`chunkTimeout: number \| false`, `reasoning_options`) | [none] | — |

## 3. Surface diff

No used method changed signature; `SessionInfo`, `SessionMessageInfo`, the
`Session*` event types and `SessionEventDurable` are identical. The
[API ledger](../api-surface.md) rows are unchanged apart from the version header.

## 4. Required changes

| Upstream change | SuperOne change |
|---|---|
| Pin 2.4.4 / 1.19.6 | `packages/opencode` and `apps/desktop` manifests and the lockfile |

## 5. Adopted capabilities

- [VERIFY] Prompt, shell, event subscription and native session routes unchanged.
- [DEFERRED] `ModelInfo.experimental.speed` for service tiers; blob CRUD and `skill.file` for media references — [backlog](../backlog.md).

## 6. Verification

Checked on 2026-12-03 against the installed packages; no live OpenCode server.

```bash
cd packages/opencode && ../../node_modules/.bin/tsc --noEmit -p tsconfig.json
# exit 0
cd apps/desktop && ../../node_modules/.bin/vitest run src/main/opencode/opencode-{client,runtime,v2-client,v2-event-map,v2-projection,v2-runtime-sdk,v2-runtime,server-protocol,recovery}.test.ts
# 9 files, 103 tests passed
cd packages/opencode && ../../node_modules/.bin/vitest run
# 13 passed, 3 skipped; src/run-turn-v2.test.ts fails 8/9 identically on 2.3.2 (pre-existing, not run in CI)
```

Compatibility with older 2.3.x servers is inferred, not tested: the Promise
client does not validate responses and the used routes keep their paths.

## 7. Follow-ups

- `src/run-turn-v2.test.ts` directory-guard failures predate this bump.
- Legacy `@opencode-ai/sdk` stays for the OpenCode 1.x path; V2-only files still import its `PermissionRuleset` type.
