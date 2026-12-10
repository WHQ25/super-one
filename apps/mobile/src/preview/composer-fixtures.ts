import type { ContentBlock } from '@superone/shared/agent-types'
import type { AgentMentionEnvironment } from '@superone/shared/agent-environment-mention'
import { agentMentionTargetsFromProfiles } from '@superone/shared/agent-mention-tags'
import type { MentionItem } from '../mentions'
import { browseItems } from '../mention-browse'
import type { SlashCommandInfo } from '../slash'

/**
 * Catalogs the composer overlays run against in the offline preview.
 *
 * They are deliberately awkward: a skill that outranks every command, an
 * argument hint long enough to collide with the command name, a CJK filename,
 * and a description that has to wrap. A tidy fixture would let a layout bug
 * ship — the states worth reviewing are the ones a healthy session never
 * produces.
 *
 * The preview feeds these through the real `filterSlashCommands` and the real
 * row components, never through a copy.
 */
export const previewSlashCatalog: SlashCommandInfo[] = [
  { name: 'clear', description: 'Clear the conversation and start over', argumentHint: '', isSkill: false },
  { name: 'compact', description: 'Summarise the conversation to reclaim context', argumentHint: '[instructions]', isSkill: false },
  { name: 'add-dir', description: 'Manage additional working directories', argumentHint: '', isSkill: false },
  { name: 'review', description: 'Review the current diff for correctness and cleanups', argumentHint: '', isSkill: false },
  // Exists so one query can score a skill above every command: `/rel` matches
  // this only mid-word, while the `release` skill matches from index 0. The
  // overlay must then lead with Skills — this row is what proves it does.
  { name: 'create-release-notes', description: 'Draft release notes from the commit range', argumentHint: '', isSkill: false },
  { name: 'resume', description: '', argumentHint: '', isSkill: false },
  {
    name: 'release',
    description: 'Version bump, per-platform build, npm publish, promote artifacts and publish the release',
    argumentHint: '[alpha|stable] [major|feature|patch]',
    isSkill: true,
  },
  { name: 'tdd', description: 'Test-driven development workflow', isSkill: true, argumentHint: '' },
  { name: 'wiki', description: '为文件、模块、特性或整个仓库创建或更新 wiki 文档', isSkill: true, argumentHint: '' },
]

/** What the host returns: files, project agents, mini-apps, desktop apps. */
export const previewMentionItems: MentionItem[] = [
  { kind: 'agent', path: 'reviewer', label: 'reviewer', badge: 'claude-opus-5' },
  { kind: 'session', path: 'sess-7f3c', label: 'Align the mention popup with desktop', description: 'super-one', badge: 'claude' },
  // Real bytes, so the preview proves the icon path works end to end rather
  // than only the generic-glyph fallback.
  { kind: 'miniapp', path: 'board', label: 'Board', description: 'Kanban mini-app', iconPng: 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGNQWlVOEmIY1TCqYfhqAABjAkMQV0dkUwAAAABJRU5ErkJggg==' },
  { kind: 'desktop-app', path: 'com.apple.Safari', label: 'Safari', description: 'com.apple.Safari', iconPng: 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGMwnvmfJMQwqmFUw/DVAAA4MssQTFf6UAAAAABJRU5ErkJggg==' },
  { kind: 'directory', path: 'src/renderer/src/components', isDirectory: true, matchIndices: [17, 18, 19] },
  { kind: 'file', path: 'src/ui/composer-suggestions.tsx', matchIndices: [7, 8, 9] },
  { kind: 'file', path: 'docs/设计/移动端组合器说明.md' },
]

/** Launchable identities, which arrive on a separate response field. */
export const previewAgentProfiles: MentionItem[] = [
  { kind: 'agent-profile', path: 'codex-base', label: 'Codex', description: '@codex', aliases: ['gpt'] },
  { kind: 'agent-profile', path: 'claude-base', label: 'Claude', description: '@claude', aliases: [] },
]

/** Only these are switched on, so the rest render disabled rather than absent. */
/** Other machines for `@agent <machine> <name>`; one label has spaces and an apostrophe. */
export const previewAgentEnvironments: AgentMentionEnvironment[] = [
  {
    environmentId: 'env-mbp',
    label: "25's MBP 16",
    agents: agentMentionTargetsFromProfiles([
      { id: 'codex-base', name: 'Codex (Base)', harnessId: 'codex' },
      { id: 'claude-base', name: 'Claude (Base)', harnessId: 'claude' },
    ]),
  },
  { environmentId: 'env-lab', label: 'lab', agents: agentMentionTargetsFromProfiles([{ id: 'codex-base', name: 'Codex (Base)', harnessId: 'codex' }]) },
]

export const previewCapabilityIds = ['widget']

/** Long enough that both the label and the second line have to truncate. */
export const previewLongMentionItems: MentionItem[] = [
  {
    kind: 'file',
    path: 'apps/mobile/src/navigation/use-composer-suggestions-with-a-very-long-name.ts',
    label: 'use-composer-suggestions-with-a-very-long-name.ts',
    description: 'apps/mobile/src/navigation/use-composer-suggestions-with-a-very-long-name.ts',
  },
  { kind: 'file', path: 'no-label-so-the-basename-is-derived/from/the/path/report.md' },
]

/** A directory listing as `list_directory` returns it, root then nested. */
export const previewRootEntries = [
  { name: 'apps', isDirectory: true },
  { name: 'packages', isDirectory: true },
  { name: 'docs', isDirectory: true },
  { name: 'package.json', isDirectory: false },
  { name: 'README.md', isDirectory: false },
]

export const previewRootMentionItems: MentionItem[] = [
  ...previewMentionItems.filter((item) => item.kind === 'agent' || item.kind === 'miniapp'),
  ...browseItems(previewRootEntries, ''),
]

export const previewNestedEntries = [
  { name: 'composer-suggestions.tsx', isDirectory: false },
  { name: 'native-composer-input.tsx', isDirectory: false },
  { name: 'theme', isDirectory: true },
  { name: '组件说明.md', isDirectory: false },
]

/** Projects the `@session` portal offers as scopes. */
export const previewSessionProjects = [
  { path: '/work/super-one', name: 'super-one' },
  { path: '/work/relay', name: 'relay' },
  { path: '/work/一个很长的项目名称', name: '一个很长的项目名称' },
]

/** Sessions the `@session` portal and a plain `@` can surface. */
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()

export const previewSessionRows = [
  { sessionId: 'sess-7f3c', title: 'Align the mention popup with desktop', provider: 'claude' as const, projectName: 'super-one', lastActiveAt: hoursAgo(2) },
  { sessionId: 'sess-91ab', title: 'Close the slash-command loop in the composer', provider: 'codex' as const, projectName: 'super-one', lastActiveAt: hoursAgo(24 * 10) },
  { sessionId: 'sess-0c4d', title: '', provider: 'claude' as const, projectName: 'relay', lastActiveAt: hoursAgo(24 * 40) },
]

/** MCP servers in every state a healthy session never shows all at once. */
export const previewMcpServers = [
  // Failures first: they are the states worth reviewing, and the panel scrolls.
  { name: 'postgres', status: 'failed' as const, error: 'spawn postgres-mcp ENOENT\n    at ChildProcess' },
  { name: 'github', status: 'needs-auth' as const },
  { name: 'filesystem', status: 'connected' as const, toolCount: 12 },
  { name: 'sentry', status: 'pending' as const },
  { name: 'legacy-notes', status: 'disabled' as const },
]

/** Workflow runs as the transcript records them: script in, result maybe back. */
export const previewWorkflowMessages: { content: ContentBlock[] }[] = [
  {
    content: [
      {
        type: 'tool_use' as const,
        toolName: 'Workflow',
        toolUseId: 'wf-1',
        input: JSON.stringify({
          script: `export const meta = {
  name: 'review-changes',
  description: 'Review changed files across dimensions, then verify each finding',
  phases: [{ title: 'Review' }, { title: 'Verify' }],
}`,
        }),
      },
      {
        type: 'tool_use' as const,
        toolName: 'Workflow',
        toolUseId: 'wf-2',
        input: JSON.stringify({
          script: `export const meta = {
  name: 'migrate-tokens',
  description: 'Audit every colour literal and convert it to a semantic token',
  phases: [{ title: 'Audit' }, { title: 'Rewrite' }, { title: 'Verify' }],
}`,
        }),
      },
    ],
  },
  { content: [{ type: 'tool_result' as const, toolUseId: 'wf-1', summary: 'ok', isError: false }] },
]
