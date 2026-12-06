# Phone methods a routed node does not serve

Status: audit done, nothing implemented · Updated: 2026-12-06
Goal: every phone feature that can target a routed CLI node either works against
that node or shows an explicit unsupported state. No feature should fail with a raw
`unknown method: …` message, hide itself without saying so, or act on the desktop's data.
Long-term docs affected: `docs/architecture/mobile-remote-control.md` ("Sessions on
a remote node"), `apps/mobile/docs/agent-reference/transport.md` if phone routing changes.

## Baseline

PR #371 (`fix/phone-routed-node-catalog`) is merged. A node now serves `harness.options`,
`harness.systemInfo` and `harness.projectResources`. The phone already reads node lists
through `session.list`, `session.listSettled`, `session.listPinned`, `session.searchTitle`
and `session.get` (`apps/mobile/src/navigation/workspace-data.ts`).

The node method set was computed from `SHARED_RPC_METHODS` plus `CLI_EXTENSION_METHODS`
(`apps/cli/src/rpc/handlers.ts`), then checked against `serves()`
(`packages/runtime/src/server/rpc-dispatch.ts`). The check matters for two families:

- Session operations are served only if a turn runner lists them in `servedOperations`.
  The node serves `session.mcpStatus` only through the OpenCode runner
  (`packages/opencode/src/managed-runner.ts`), so it answers only for OpenCode sessions.
- `client.markSeen`, `client.markUnseen` and `client.appendLog` are served only with
  the mesh setting on. The router refuses all `client.*` and `composer.*` methods anyway.

## Where a phone call lands

| Path | How the phone calls | Result for a node project or session |
|---|---|---|
| **Routed** | `projectRpc` (`apps/mobile/src/project-rpc.ts`), `readRuntimeSession` / `controlledRpc`, or an explicit `environmentId` | The desktop forwards the call unchanged (`routed-phone-rpc.ts`, `target.client.rpc`). The node answers `{ code: 'not_found', message: 'unknown method: X' }` (`dispatchRpcInner`). The phone's promise rejects with that message, and `isUnservedMethod` returns true. |
| **Desktop** | Bare `client.rpc` with no `environmentId` (`phone-protocol.ts` defaults to the paired host) | The desktop runs its own handler. For a node project, `project.path` is `remote:<connectionId>:<path>`. That holds for a project picked from the node's bucket (`environmentProjectKey`) and for a session opened by link (`session-links.ts:63`). The link path's session-view client (`relay-client/src/session-view.ts`) proxies the base client, so bare calls still go to the desktop. Desktop handlers treat the key as a path on the desktop's own disk. |
| **Gated** | The phone checks `routedEnvironmentId` before calling | The call is never sent, and the feature is absent with no explanation. |

`controlledRpc` sends the session's held control-lease proof (`relay-client/src/control-leases.ts`). The router accepts the proof, then the node refuses the method.

Scope: the method set compared here is the desktop phone extensions only (`phone-methods.ts`, `phone-session-methods.ts`, `phone-voice-methods.ts`). Shared `session.*` operations that a node runner does not list in `servedOperations` also answer `unsupported`. Examples are `session.contextUsage` and `session.mcpStatus` outside OpenCode. Phone use of those is not covered here.

## Findings

Class: **N** means the node should serve the method natively (precedent: #371).
**P** means the phone should call an existing node method instead (precedent:
`workspace-data.ts`). **D** means the method is desktop-local by design. **OK** means
no change is needed.

| Method | Phone call site | Lands on | Current behavior | Class | Recommended fix |
|---|---|---|---|---|---|
| `git.defaultClonePath`, `git.setDefaultClonePath` | `navigation/use-add-project.ts:126,340,343`; `mobile-app.tsx:2178` forces them to the desktop | Desktop | **Wrong host.** The handler reads and writes `defaultClonePaths.local` (`phone-methods.ts:312,318`). The desktop renderer keys this setting by `connectionId` (`use-add-project-dialog.ts:239`, `work-dir-environment.ts:132`). When adding a project on a node, the phone offers the desktop's own clone folder as the node path. Ticking "save as default" overwrites the desktop's local default with a node path. | D | Accept a `connectionId` (default `local`) in both handlers. The phone sends the target bucket's `connectionId`. |
| `workspace.searchMentions` | `mention-search.ts:51`, reached from `runtime.ts:1125` and `navigation/use-composer-suggestions.ts:231,367` | Routed | Typing `@` in a node project shows the error `unknown method: workspace.searchMentions` (`use-composer-suggestions.ts:541`). The catalog prefetch fails silently. | N | Serve it on the node from `@superone/runtime/fs` (`createMentionSearchIndex`, `searchMentionsInEntries`), plus the node's `workspace.mentionCatalog`. The desktop already does this for its own window's remote projects (`main/environment/remote-mentions.ts`). |
| `files.listDir` (mention browse) | `mention-browse.ts:63` (`requestDirectory`), reached from `use-composer-suggestions.ts:398,462` | Routed | A bare `@` or a trailing `/` throws `unknown method: files.listDir`, and the popup shows the error. | P | Use `workspace.listDir` with `projectId` and a project-relative path, plus `cwd` for worktrees. Apply the phone's fixed exclusion set, as it already does for hosts without `ignoreMode`. Precedent: `listRemoteDirectoryForMentions`. |
| `session.attachment` | `runtime.ts:653` (`originalAttachment`), reached from `mobile-app.tsx:932` (`loadAttachment`, transcript image bytes), `:942` (preview) and `:863` (editing a queued message) | Routed | Previewing an attachment opens a page that shows `unknown method: session.attachment`. `loadAttachment` rejects. Editing a queued message fails with the same message, but only when an attachment arrived as a `preview` thumbnail. | N | The node has no read path. Originals live in the session sync zone (`attachmentOriginal`; `apps/cli/src/rpc/attachment-original.integration.test.ts`). Serve the method from the node's message store and its sync-zone original. |
| `files.read` | `text-files.ts:43` (from `mobile-app.tsx:930` via `native-actions.ts:293`), `inline-images.ts:66` (from `mobile-app.tsx:920` and `use-file-preview.ts:368`), `navigation/use-file-preview.ts:165,218` | Routed | Text and inline image loads reject. The failure goes back to the WebView as the native action's error; how each card draws it was not traced. The preview (`:218`) falls back to `workspace.readFile` on unserved, but labels every file `text/plain`. Images and PDFs then show as garbled text. A session `root`, an additional folder or a file over 10 MB fails. Downloads (`:165`) have no fallback and fail. | N | Port the inline subset of the desktop's `readPhoneFile` (`apps/desktop/src/main/remote/phone-files.ts`) into the runtime. It needs MIME detection, `root` and session resolution, and a `maxBytes` limit. A node cannot issue LAN or relay-sealed URLs, so it should answer inline or `too_large`. Interim fix: one shared fallback for all call sites, with MIME taken from the file extension. |
| `files.listDir` (file browser) | `navigation/use-remote-directory.ts:25`, reached from `mobile-app.tsx:1701` (`openFiles`) | Desktop | The desktop runs `readdir('remote:<conn>:<path>')`, which fails with ENOENT. The browser shows the desktop's raw message (`ENOENT … scandir 'remote:…'`), because `use-remote-directory.ts:31` displays `cause.message`. | P | Route by the project's environment. Use `workspace.listDir` for node projects. |
| `files.mkdir` | `mobile-app.tsx:1715` | Desktop | The desktop runs `mkdir(join('remote:<conn>:…', name))` relative to its own working directory. It fails with ENOENT, shown in the folder prompt. | P | Use `workspace.mkdir` (project-relative) on the node. |
| `files.upload`, `files.uploadComplete` | `relay-client` `uploadFile`, called from `attachments.ts:119` (project file upload, `mobile-app.tsx:2587`) and `input-request-upload.ts:20` (form file field) | Desktop | `handleUploadFile` cannot resolve a node session, or any session from the file browser. It returns `no_session` with "No mobile session is connected.", a misleading message. | P / N | For project files, use `workspace.writeFile` with `encoding: 'base64'`, up to its 10 MiB limit. Form uploads need a staging folder on the node, so the node must serve them (N). Until then, show an explicit "not supported on this node" message. |
| `harness.usage` | `harness-usage.ts:45`, reached from `navigation/use-harness-usage.ts:41` | Routed | Fails silently: `catch → null`, so the usage meter never appears for node sessions. | N | The node already reads account usage (`readSubscriptionUsage`, behind `environment.usage`). That result is per account and cannot pick the credential a session bills. Move the selection logic in `apps/desktop/src/main/agent/harness-usage.ts` into the runtime, as #371 did for system info. |
| `git.worktreeInfo` | `git-resource-cache.ts`, reached from `navigation/use-project-git-info.ts:35`, `mobile-app.tsx:2713` and `navigation/shell-details.ts:31` | Routed | Fails silently (`catch → null`): the worktree list and picker are empty for node projects. | P | Build `WorktreeInfo` from `git.worktrees` and the project path. `WorktreeListEntry` has `path`, `branch`, `bare` and `head`. `isMain` is the first entry, and `isCurrent` is the entry matching the project path. No existing code does this conversion; the desktop window only uses `git.worktrees` to resolve paths (`remote-file-tree.ts:283`). |
| `files.search` | `navigation/use-file-search.ts:43` (search in the file browser) | Routed | Fails silently (`catch → []`): "no matches" for every query. | P | Reuse `fetchProjectFileEntries` (`navigation/global-search-data.ts:333`): `workspace.listFiles` plus local filtering, falling back to `workspace.search`. Global search already uses this for remote projects. |
| `mcp.status` | `mcp-status.ts:52`, reached from `mobile-app.tsx:2532` (the `/mcp` panel) | Routed | The panel shows `unknown method: mcp.status`. | P | Use `mcp.list` (configured servers for each provider, with no live state) and say they are configured only. For OpenCode sessions, use `session.mcpStatus`. Live status for other harnesses would need N. |
| `mcpApps.request` | `mcp-apps.ts:49-50` | Routed (control operations are fenced by the router) | View operations (`ready`, `tools`, `readResource`, `callTool`) fail as `denied`, so MCP App Views in node sessions do not work on the phone. | N | The router already fences `mcpApps.request` for nodes, which shows the design intends the node to serve it. Port `executeDeviceMcpAppRequest` (`apps/desktop/src/main/mcp-apps/mobile-request.ts`) onto the node's `mcpApps.provider` and `mcpApps.state`. |
| `session.setGoal` | `runtime.ts:1018,1022`, reached from `mobile-app.tsx:2405` (`/goal` intercept) and `:3285` (clearing the goal chip) | Routed (controlled) | Only reachable when `resolveGoalCapability` reports the `rpc` transport (Codex). Shows `unknown method: session.setGoal`. | N | The node has no Codex goal support (no `Goal` in `apps/cli` or the runtime). Implement it for the node's Codex runner. Until then, show "unsupported on this node" (Codex's goal is RPC-only, so there is no slash fallback). |
| `widget.saveTemplate` | `runtime.ts:1121`, reached from `native-actions.ts:394` | Routed | Saving a widget as a template fails with `unknown method: widget.saveTemplate`. | D | A node's widget tool runs on the controller as a Host Action (`dispatchCliRpc`, `workspace.mentionCatalog`), so templates live on the desktop. Send the call to the desktop with user scope. Refuse project scope for node projects, unless the desktop learns to resolve `remote:` keys. |
| `mcp.searchMentions`, `mcp.readMentions` | `mention-search.ts:90,102`, reached from `navigation/use-mcp-mention-search.ts:35` and `mention-search.ts:121,139` | Routed | The MCP section of the `@` popup shows its failed state. At send time, the mentioned resource text is left out silently. | N | This needs the node's live harness MCP client, and nothing in the runtime provides it. Until then, treat unserved as "no MCP sources" and hide the section. |
| `files.videoPoster` | `video-posters.ts:63`, reached from `native-actions.ts:291` and `markdown-document-requests.ts:35` | Routed | `loadVideoPoster` rejects. The failure goes back to the WebView card; how it is drawn was not traced. | D | Explicit unsupported state: treat unserved as a `null` poster (a plain video chip). A node is not guaranteed to have ffmpeg. |
| `mcp.icons` | `mcp-icons.ts:29`, reached from `mobile-app.tsx:1241,1334,1587,1603` | Routed when a project is given | Fails silently and keeps the previous map (the desktop's or an empty one). | D | Cosmetic. For node projects, call the desktop without `projectId`. Icons are keyed by server name. |
| `session.recap` | `runtime.ts:992`, `auto-recap.ts:14` | Routed (controlled) | Only reachable for Grok ACP (`shouldInterceptGrokRecap`). `requestRecap` returns false silently. Auto-recap sends a request the node always refuses. | N (later) | Recap is implemented on the desktop session (`requestSessionRecap`). Turn the intercept and auto-recap off for routed sessions until the node serves it. |
| `mcpApps.toolsSync`, `mcpApps.toolsRespond`, `mcpApps.toolsForSend` | `mobile-app.tsx:970,984`, `mcp-apps.ts:147` | Gated | Never called when routed. A View's tools on the phone are not offered to a node session's agent. | D | The tools registry lives on the desktop: `mcp_app_tools_*` reach it as Host Actions (`docs/features/mcp-apps.md`). Supporting node sessions needs the desktop handlers to accept a routed `(environmentId, sessionId)`. Low priority. |
| `session.activity` | `navigation/use-session-activity.tsx:98` | Desktop | A reconnect snapshot of the desktop's own live sessions. Node rows get activity from topic frames (`rpc-topic-subscriptions.ts` `session_activity` and `sessionList` `activities`). | D | No change to the method. Whether node rows get activity dots through those topics on the phone is unverified. See follow-ups. |
| `session.getGoal` | none (the goal comes from the session snapshot) | — | — | OK | None. |
| `session.linkResolve`, `environment.list`, `environment.mentionTargets`, `environment.favicon`, `media.listProviders`, `workspace.mentionIcons`, `git.searchGithub` | `session-link-navigation.ts:102,106`, `environment-mention.ts:59`, `link-favicons.ts:21`, `image-generation-ports.ts:34`, `mention-search.ts:66`, `use-add-project.ts:223,271` | Desktop | They work. They answer from the desktop's own catalog, network, media settings, icon cache or GitHub account. `workspace.mentionIcons` only resolves IDs from the desktop's own search results. | D / OK | None. |
| `sessionList.page`, `.settled`, `.pinned`, `.search`, `.find` | `navigation/workspace-data.ts` | Routed (local only) | Remote targets already switch to the node's `session.*` list methods. | OK | None. |
| `client.*`, `composer.*`, `session.claimHostAction`, `session.respondHostAction` | various | Router | The router refuses them with `details.unsupported` (`routed-phone-rpc.ts`). This is by design. | D / OK | None. |

## Prioritized work

1. **P0, wrong host:** key `git.defaultClonePath` and `git.setDefaultClonePath` by
   `connectionId`. Small, and it stops writes to the desktop's settings.
2. **P1, core flows that show errors:**
   - `@` mentions: `workspace.searchMentions` (N) and mention browsing through `workspace.listDir` (P).
   - Attachment originals: `session.attachment` (N).
   - Transcript file cards and preview: `files.read` (N, with the interim shared fallback first).
   - The file browser on node projects: `workspace.listDir` and `workspace.mkdir` (P).
   - Project file upload: `workspace.writeFile` (P). Form uploads get an explicit unsupported state.
3. **P2, silent loss or harness-specific:**
   - `harness.usage` (N), `git.worktreeInfo` (P), file browser search (P).
   - The `/mcp` panel (P).
   - `mcpApps.request` (N), Codex goal (N or an explicit unsupported state), `widget.saveTemplate` (D, routed to the desktop).
4. **P3, niche or cosmetic:**
   - MCP resource mentions (hide the section).
   - Video posters (`null` on unserved, D).
   - MCP icons.
   - Grok recap (turn it off when routed).
   - Phone View tools for node sessions.

Cross-cutting: the node descriptor lists the exact methods it serves
(`environment.descriptor` → `methods`, `rpc-dispatch.ts:864`). The phone can read it
once per environment and hide unserved features before the user tries them. That is
better than catching `unknown method` at each call site, and it keeps older nodes
correct after N items ship. `environment-harness-options.ts` already falls back on
`isUnservedMethod`; a descriptor check generalizes that.

## Open decisions

- Which fixes go first, and should each P1 item be its own PR?
- `files.read`: port to the node (N), or keep the phone fallback, fix its MIME type and
  accept the path and size limits?
- `harness.usage`: serve it on the node, or map `environment.usage` on the phone and
  accept account-level numbers?
- Should features be gated by the node descriptor's method list (cross-cutting above),
  instead of per-site `isUnservedMethod` handling?

## Follow-ups to verify

- Do node session rows on the phone get activity dots (running, unseen) from the
  node's `sessionList` topic? If not, that is a separate bug.
- Check these at runtime on a phone routed through a desktop to a lab node
  (`bun run dev:cli:lab`). This audit is from reading code only.
