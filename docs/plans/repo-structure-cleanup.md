# Repository structure cleanup

Status: in progress · Updated: 2026-12-02
Goal: Finish the moves left over from extracting code into `packages/*`, break up
flat dumping-ground directories, and trim Storybook stories to the ones that
serve the UI coverage rule in the root `CLAUDE.md`.

## Rules

- One PR does one thing. Move PRs contain only `git mv` and import rewrites, no
  behavior changes.
- Each PR proves with grep that no reference to a deleted or moved path remains,
  runs the named affected test files locally, and relies on CI for typecheck,
  lint and full suites.
- Phase 2 move PRs land one at a time; each starts from the latest `main` after
  the previous one merged.
- After a phase lands, add a ratchet test so the problem cannot grow back (no new
  pure re-export files; `components/` and `components/chat` root file counts
  only decrease).

## Phase 0 — conservative UI and story cleanup

- [x] PR 1 (`chore/ui-story-cleanup`): delete components with no importer; remove
  the re-export shims under `renderer/src/components` that point at
  `@superone/chat-view`; move stories of chat-view presenters into
  `packages/chat-view`; delete duplicate and hand-built stories and stories whose
  only difference is a theme or locale global; remove the Storybook glob that
  matches nothing; declare the missing `packages/ui` dependencies. (#304)

## Phase 1 — low risk, mostly independent

- [x] PR 2: repository hygiene. Untrack generated Playwright output and fix the
  `.gitignore` rules anchored at the repo root; keep every skill in
  `.agents/skills` and symlink it from `.claude/skills`; declare undeclared
  workspace dependencies; update `docs/development/repository.md`; retire
  finished plans and proposals. (#302)
- [x] PR 3: replace the remaining pure re-export shims (renderer
  `stores/chat-store/event-reducer`, renderer `lib`, `src/main`) with direct
  package imports. (#307)
- [x] PR 4: Storybook infrastructure. Reset `.storybook/mock-ipc` overrides before
  each story; extract the repeated `Section`, `Note`, width and popover-frame
  helpers; settle on one fixture naming convention. (#308)
- [x] PR 5: story titles. Re-home about 40 stray titles, merge the four prefixes
  used for phone and portable chat, keep e2e-bound story IDs in sync. (#310)
- [x] PR 6: app boundaries. Move `apps/cli/src/systemd/unit` and the node-only
  modules in `packages/shared` to `@superone/runtime`; move the desktop model
  loader used by mobile into a package; fold renderer `utils/` into `lib/`;
  move build inputs out of `docs/logo` into `assets/brand`. (#306)
- [x] PR 5b: drop per-theme and per-language story exports and exact
  duplicates, delete the mobile `*.stories.tsx` nothing imports, and document
  both rules.
- [x] PR 7: move per-harness selectors from `components/chat` into
  `harness-ui/<id>/`; add harness-branch ratchets for `apps/mobile/src` and
  `packages/chat-view`.

## Phase 2 — large moves, serial

- [x] PRs 8–12: split the `components/chat` root into feature folders, one or two
  per PR: `tool-blocks` (#313); `composer` (absorbing `chat-input`, mentions,
  slash) (#314); `prompts` (#317); `workflow`, `subagent`, `plan` (#318);
  `transcript`, `markdown`, `realtime`, and the sticky-note comment layer
  shared with coding and review into `components/annotations` (#319).
- [x] PR 13: `components/` root. Settings pages into `settings/pages` (absorbing
  `preferences`, `harnesses-settings`, `providers`, `plugins`); usage into
  `usage/`; window shells into `shell/`; `AppSidebar` into `sidebar/`.
- [x] PR 14: move stores and IPC wrappers out of `components/` into `stores/` and
  `lib/`; `renderer-layering.test.ts` keeps `lib/`, `stores/` and `hooks/` from
  importing `components/`.
- [x] PR 15: move the database open, migration, backup and table accessor
  modules into `src/main/db/`; `main-root-file-count.test.ts` caps the files
  loose at the `src/main` root.
- [x] PR 16: `src/main` root. `lan/`, `storage/`, `media/`, `claude/`, and the
  `remote` (with the phone relay modules), `mcp`, `git`, `session` and
  `browser` clusters into their folders; the root cap drops to 118.
- [x] PR 17: split `packages/ui` into primitives (`components/ui`) and icons
  (`components/icons`); move the chat and MCP domain components chat-view mainly
  imports into `packages/chat-view`, and keep the ones desktop or mobile native
  import as much under `components/chat` and `lib/chat`; kebab-case file names.
- [x] PR 18: move the Claude host modules from `agent/` into `claude/`, and the
  realtime voice cluster (Gemini and Doubao sockets, voice hosts, call interest
  and control) into `voice/`. (#329)

File naming fixes (camelCase `.ts`, hook names) ride along with the PR that moves
the same domain.

## Phase 3 — needs design first

- [x] Reconcile `apps/desktop/src/main/providers` with
  `packages/runtime/src/llm-proxy`; several shared files have drifted.
- [ ] Share proxy upstream construction: desktop's `buildProxyConfig` /
  `ProxyUpstream` and `ensureCodexProxyUrl` duplicate runtime's, and runtime's
  `proxyUpstreamFromResolved` differs slightly (keeps a provided
  `/chat/completions` suffix, merges `resolved.models`, strips `[1m]` for both
  harnesses).
- [x] Investigate overlap between `apps/desktop/src/main/acp` and `packages/acp`.
  Desktop now imports the ACP protocol layer from `packages/acp`
  ([ownership](../harness/acp-grok/README.md#protocol-layer-ownership)).
- [ ] Decide whether node should reach ACP parity with desktop by moving the
  Electron-free Antigravity protocol modules (`antigravity-protocol`,
  `-permission`, `-subagent*`, `-background-*`, `-compaction`, `-db-*`,
  `-transcript-tool-output`, `-turn-thinking`, `-wakeup-emitter`, `-steer`,
  `-slash-commands`, `-usage`) and `acp-fs` / `acp-terminals` into
  `packages/acp` (about 10k lines). Open questions:
  - Is node Antigravity support a goal, and should `acp-antigravity` stay
    exposed on node until then?
  - Should non-Grok ACP agents on node get the fs/terminal client capabilities,
    or keep advertising none?
  - Until then, should protocol changes to those desktop-only modules be
    required to land in `packages/acp` first, as a review rule?
- [ ] Decide on regrouping `packages/shared` into domain folders.
- [ ] Decide on merging `ui-slots`, `client-kernel` and `plugin-sdk`.
- [ ] Render `packages/desktop-mocks` through chat-view presenters instead of
  hand-written copies.

## Open decisions

- `packages/desktop-mocks` and `packages/video-compositions` stories: keep, or
  rely on the web `/demos` gallery and Remotion Studio.
