# Repository structure and package resolution

Paths below are relative to the repository root.

## Monorepo Layout

This repo is a **bun workspaces monorepo** (no turborepo/nx). Linker is hoisted (`bunfig.toml`) so transitive deps remain reachable like a single-package install.

```
super-one/
  apps/
    desktop/         — Electron app (was the entire repo pre-monorepo)
    mobile/          — Expo dev-client Remote Control app (`@superone/mobile`; not Expo Go)
    cli/             — `superone` headless environment CLI / remote backend (no Electron)
    web/             — Next.js 16 marketing/docs/demos site (App Router + Turbopack)
    relay/           — Cloudflare Workers (Durable Objects) — mobile↔desktop relay protocol
    chrome-extension/ — Chrome extension that lets SuperOne drive tabs the user shares
    video/           — Remotion studio and renders for `video-compositions`
  packages/
    shared/          — Cross-host types, harness-brand, i18n, miniapp runtime (no Electron deps; `terminal-command-rules` and the test-only `testing/harness-branch-ratchet` use Node built-ins)
    relay-client/    — Pure-TS relay/LAN crypto, ACK, buffer-first, RPC
    chat-core/       — shared chat reducer (applyEventToSession), used by desktop and mobile
    chat-view/       — shared DOM transcript renderer (desktop + mobile WebView)
    ui/              — shadcn primitives (`components/ui`), icons, chat pieces desktop shares (`components/chat`, `lib/chat`), OKLch theme CSS
    runtime/         — @superone/runtime — session/fs/git/lease/spawn-env/crypto (always needed; depends on chat-core and relay-client)
    claude/          — @superone/claude — Claude harness (opt-in)
    codex/           — @superone/codex — Codex harness (opt-in)
    acp/             — @superone/acp — ACP harness (opt-in)
    opencode/        — @superone/opencode — OpenCode harness (opt-in)
    cursor/          — @superone/cursor — Cursor harness (opt-in)
    deepseek/        — @superone/deepseek — DeepSeek (`dsh`) Cordis harness, in-process in desktop only
    desktop-mocks/   — shared desktop/chat previews
    video-compositions/ — Remotion scenes
    ui-slots/        — dependency-free UI slot registry and React scope
    client-kernel/   — renderer ClientKernel (commands, keybindings, menus, layout, theme) on ui-slots
    plugin-sdk/      — client API and bundler for `dsh` UI plugins
    tsconfig/        — Shared base/react-library/electron-{node,renderer}/react-native/nextjs configs
```

The tree lists every workspace; each workspace's `package.json` is authoritative
for its name, scripts, exports, and dependencies.

### Node package layout (enable harness = depend on package)

| Package | npm name | When to depend |
|---------|----------|----------------|
| Runtime (session/fs/git) | `@superone/runtime` | **Always** for CLI / remote node |
| Claude | `@superone/claude` | Harness `claude` enabled |
| Codex | `@superone/codex` | Harness `codex` enabled |
| ACP | `@superone/acp` | Harness `acp` enabled |
| OpenCode | `@superone/opencode` | Harness `opencode` enabled |
| Cursor | `@superone/cursor` | Harness `cursor` enabled |
| DeepSeek | `@superone/deepseek` | Harness `dsh` enabled (desktop only; the CLI does not run it) |

Subpaths: `@superone/runtime/session`, `@superone/runtime/fs`, `@superone/runtime/git`.

See `packages/runtime/README.md`. Inspect the relevant desktop backend and harness package for the current ownership boundary.

**Self-host relay**: `apps/relay/` contains the Worker and Wrangler configuration.
Consult its deployment documentation when preparing a self-hosted instance.

**Cross-package imports**: code uses `@superone/shared/agent-types`, `@superone/ui/components/ui/button`, etc. Each package's `exports` map governs resolution; Vite/TS pick up `.tsx`/`.ts` source directly (no build step).

Import the package module where it is used: a desktop file that only re-exports a package module fails `apps/desktop/src/renderer/src/package-shims.test.ts`.

Inside a package, prefer relative paths (`./X`, `../lib/utils`) over `@/` aliases to keep the package bundler-agnostic.

**Agent skills**: each repository skill's files live in `.agents/skills/<name>/`.
`.claude/skills/<name>` is a relative symlink to `../../.agents/skills/<name>` so
Claude Code loads the same copy. `skills-lock.json` at the root records skills
installed with the `skills` CLI.


## Cross-Package Resolution & TypeScript

### Path Alias

- **Inside `apps/desktop`**: `@/*` maps to `apps/desktop/src/renderer/src/*` (configured in `electron.vite.config.ts`, `tsconfig.web.json`, `vitest.config.ts`, `.storybook/main.ts`).
- **Cross-package**: code imports via package names — `@superone/shared/agent-types`, `@superone/ui/components/ui/button`, etc. These resolve through `node_modules/@superone/*` workspace symlinks and each package's `exports` map.
- **Inside `packages/ui`** (and other packages): use relative paths only (`../lib/utils`, `./button`) — no `@/` alias.

### TypeScript Setup

Each workspace has its own tsconfig. `composite` is **not** used (apps are consumers, not library producers); cross-package imports resolve via `paths` mappings + `exports`.

- `packages/tsconfig/{base,react-library,electron-renderer,electron-node,nextjs}.json` — shared base configs
- `apps/desktop/tsconfig.node.json` — main + preload (extends `electron-node`)
- `apps/desktop/tsconfig.web.json` — renderer (extends `electron-renderer`, has `@/*` and `@superone/shared/*` paths)
- `apps/desktop/tsconfig.json` and root `tsconfig.json` — empty stubs (`files: []`, `include: []`) acting as IDE entry points only
- `apps/web/tsconfig.json` — extends `nextjs`
- `packages/{ui,shared}/tsconfig.json` — extend `react-library` / `base`

## Linting

`bun run lint` runs the root `eslint.config.mjs` over every workspace except
`apps/web`, then `apps/web`'s own Next.js config. Both go through
`scripts/eslint.mjs`, which loads ESLint against the TypeScript 6 API because
typescript-eslint does not support TypeScript 7 yet.

The root config is the full `recommended` set of `@eslint/js`,
`typescript-eslint`, `eslint-plugin-react-hooks` (including the React Compiler
rules) and `eslint-comments`. Every `eslint-disable` needs a `-- reason`, and
unused disables are errors.

Violations that predate the config are listed in `eslint-suppressions.json`
(ESLint bulk suppressions), so only new violations fail. After fixing
suppressed violations in a file, run
`node scripts/eslint.mjs --prune-suppressions <files>` and commit the smaller
file. Never add entries with `--suppress-all` or `--suppress-rule`.
