/**
 * Layering ratchet: components may import from `lib/`, `stores/` and `hooks/`,
 * not the reverse. Stores and logic used outside a component folder live in
 * `stores/` or `lib/<domain>/`. Each remaining exception is listed with its
 * reason; the list may only shrink, so an entry fails once its import is gone.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, posix, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ALLOWED: Record<string, { targets: string[]; reason: string }> = {
  'hooks/useChatKeyboardShortcuts.ts': {
    targets: ['components/bots/use-active-bot', 'components/chat/background-task-action'],
    reason: 'shortcut handler uses the active-bot hook and background-task trigger that live with their components',
  },
  'lib/activity/activity-panel-api.ts': {
    targets: ['components/activity/activity-terminal'],
    reason: 'closing a terminal tab disposes its xterm instance from the registry next to the terminal panel',
  },
  'lib/builtin-plugins.ts': {
    targets: ['components/review/review-plugin', 'components/swarm/swarm-plugin', 'components/trajectory/trajectory-plugin'],
    reason: 'registers the built-in plugins, whose registration modules live with their panels',
  },
  'lib/composer/message-draft.test.ts': {
    targets: ['components/chat/composer/chat-input/serializeComposerDocument'],
    reason: 'round-trips drafts through the composer document serializer',
  },
  'lib/config-field-summary.ts': {
    targets: [
      'components/chat/markdown/mermaid-themes',
      'components/coding/terminal-palettes',
      'components/settings/HarnessPreferencePicker',
      'components/settings/MermaidThemePicker',
      'components/settings/TerminalPalettePicker',
    ],
    reason: 'summarises picker settings with helpers declared in the picker components',
  },
  'lib/diff-utils.highlight.test.tsx': {
    targets: ['components/chat/chat-shared'],
    reason: 'mocks the Streamdown code plugin that the shiki highlighter loads',
  },
  'lib/diff-utils.test.ts': {
    targets: ['components/chat/chat-shared'],
    reason: 'mocks the Streamdown code plugin that the shiki highlighter loads',
  },
  'lib/layout-control.dockview.test.tsx': {
    targets: ['components/activity/ActivityPanel'],
    reason: 'integration test mounts the real ActivityPanel',
  },
  'lib/layout-control.ts': {
    targets: ['components/miniapp/use-miniapp-project-scope'],
    reason: 'projectIdForDir is declared with the mini-app project scope hook',
  },
  'lib/mod-ui/DesktopModUi.tsx': {
    targets: [
      'components/chat/markdown/CodeBlock',
      'components/chat/markdown/CopyableMarkdown',
      'components/chat/markdown/chat-markdown-components',
      'components/chat/markdown/code-plugins',
    ],
    reason: 'React renderer for mod UI built from the chat markdown components',
  },
  'lib/remote-channel-flags.test.ts': {
    targets: ['components/settings/environments/EnvironmentsPage'],
    reason: 'checks the channel helpers the Environments page exports',
  },
  'lib/session-continuation.test.ts': {
    targets: ['components/chat/composer/chat-input/serializeComposerDocument'],
    reason: 'round-trips continuation drafts through the composer document serializer',
  },
  'lib/shiki-highlighter.ts': {
    targets: ['components/chat/chat-shared', 'components/chat/markdown/rhai-highlight'],
    reason: 'reuses the Streamdown code plugin and the Rhai grammar from chat markdown',
  },
  'stores/bot-session-maximize.test.ts': {
    targets: ['components/bots/use-active-bot', 'components/sidebar/bot-fixtures'],
    reason: 'uses the bot DM predicate and the sidebar bot fixtures',
  },
  'stores/chat-store/helpers/input-request-draft-cache.ts': {
    targets: ['components/schema-form/SchemaFormComposer'],
    reason: 'type-only import of the schema form draft shape',
  },
  'stores/chat-store/helpers/session-turn.test.ts': {
    targets: ['components/sidebar/draft-visibility'],
    reason: 'checks the sidebar draft selector against the store',
  },
}

const ROOT = dirname(fileURLToPath(import.meta.url))
const LAYERS = ['lib', 'stores', 'hooks']
const SOURCE = /\.(?:[cm]?[jt]sx?)$/
const SPECIFIER = /(['"`])((?:\.\.?\/|@\/)[^'"`\s]*)\1/g
const EXTENSION = /\.(?:d\.ts|[cm]?[jt]sx?)$/

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return SOURCE.test(entry.name) ? [path] : []
  })
}

function toKey(path: string): string {
  return relative(ROOT, path).split(sep).join(posix.sep)
}

/** Each `lib/`, `stores/` and `hooks/` file mapped to the `components/` modules it references. */
function componentImports(): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>()
  for (const file of LAYERS.flatMap((layer) => sourceFiles(join(ROOT, layer)))) {
    const text = readFileSync(file, 'utf8')
    for (const [, , specifier] of text.matchAll(SPECIFIER)) {
      const bare = specifier.split(/[?#]/)[0]
      const target = toKey(bare.startsWith('@/') ? join(ROOT, bare.slice(2)) : join(dirname(file), bare)).replace(EXTENSION, '')
      if (!target.startsWith('components/')) continue
      const key = toKey(file)
      found.set(key, (found.get(key) ?? new Set()).add(target))
    }
  }
  return found
}

describe('renderer layering', () => {
  const found = componentImports()

  it('keeps lib/, stores/ and hooks/ from importing components/ outside the allowlist', () => {
    const unexpected = [...found].flatMap(([file, targets]) =>
      [...targets].filter((target) => !ALLOWED[file]?.targets.includes(target)).map((target) => `${file} -> ${target}`),
    )
    expect(unexpected).toEqual([])
  })

  it('has no stale allowlist entries', () => {
    const stale = Object.entries(ALLOWED).flatMap(([file, { targets }]) =>
      targets.filter((target) => !found.get(file)?.has(target)).map((target) => `${file} -> ${target}`),
    )
    expect(stale).toEqual([])
  })
})
