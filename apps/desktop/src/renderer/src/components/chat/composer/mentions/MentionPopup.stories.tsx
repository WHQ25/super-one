import type { MentionCatalog } from '@superone/shared/mention-catalog'
import { SessionScopeProvider } from '@/stores/chat-store/session-scope'
import { buildEnvironmentMentionCandidates } from '@superone/shared/environment-mention'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor } from 'storybook/test'
import { useEffect, useRef, useState } from 'react'
import type { PinnedSessionEntry } from '@superone/shared/agent-types'
import type { GitMentionCapabilities, GitMentionRef, GitMentionRefsResult } from '@superone/shared/git-mention-query'
import type { McpMentionSearchResult, McpMentionSource } from '@superone/shared/mcp-app-mentions'
import { compareMentionMatchKeys, gitMentionRefMatchKey, mentionMatchTier } from '@superone/shared/mention-match-tier'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { MentionPopup, type MentionPopupHandle } from './MentionPopup'
import { clearMentionCatalogCache } from '@/lib/mention-catalog'
import { clearAgentMentionTargetsCache } from '@/lib/agent-mention-targets'
import { clearAgentMentionEnvironmentsCache } from '@/lib/agent-mention-environments'
import { agentMentionTargetsFromProfiles } from '@superone/shared/agent-mention-tags'
import type { AgentMentionEnvironment } from '@superone/shared/agent-environment-mention'
import { mockIpc } from '../../../../../../../.storybook/mock-ipc'
import { CAD_ICON, TRACKER_ICON } from '@/components/mcp-apps/story-fixture'
import { MountAfterSeed } from '../../__fixtures__/mount-after-seed'

const PROJECT = '/storybook/mention-popup'

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()

const REFS: Record<GitMentionRef['kind'], GitMentionRef[]> = {
  branch: [
    { kind: 'branch', id: 'main', label: 'main', detail: 'fix(computer-use): keep overlay hide and host-exit handlers alive', date: hoursAgo(3), current: true },
    { kind: 'branch', id: 'feat/git-mention', label: 'feat/git-mention', detail: 'feat(chat): add @git mention', date: hoursAgo(30) },
    { kind: 'branch', id: 'browser-capture', label: 'browser-capture', detail: 'fix(browser): capture scale', date: hoursAgo(12) },
    { kind: 'branch', id: 'fix/overlay-race', label: 'fix/overlay-race', detail: 'fix(overlay): first paint race', date: hoursAgo(80) },
  ],
  commit: [
    { kind: 'commit', id: 'f14bf73fabcdef0123456789abcdef0123456789', label: 'f14bf73', detail: 'fix(computer-use): keep overlay hide and host-exit handlers alive', author: 'Hangqi', date: hoursAgo(3) },
    { kind: 'commit', id: 'd49201dcabcdef0123456789abcdef0123456789', label: 'd49201d', detail: 'chore(release): bump version to 0.68.0-alpha', author: 'Hangqi', date: hoursAgo(26) },
    { kind: 'commit', id: 'd9fc01d5abcdef0123456789abcdef0123456789', label: 'd9fc01d', detail: 'test(settings): cover jevFastLoopEnabled in the general domain guide', author: 'Hangqi', date: hoursAgo(50) },
  ],
  worktree: [
    { kind: 'worktree', id: '/Users/me/Developer/super-one', label: 'main', detail: '/Users/me/Developer/super-one', current: true },
    { kind: 'worktree', id: '/Users/me/.worktrees/super-one/feat-git-mention', label: 'feat/git-mention', detail: '/Users/me/.worktrees/super-one/feat-git-mention' },
  ],
  tag: [
    { kind: 'tag', id: 'v0.68.0-alpha', label: 'v0.68.0-alpha', detail: 'chore(release): bump version to 0.68.0-alpha', date: hoursAgo(26) },
    { kind: 'tag', id: 'v0.67.0', label: 'v0.67.0', detail: 'release 0.67.0', date: hoursAgo(300) },
  ],
  issue: [
    { kind: 'issue', id: '28', label: '#28', detail: 'ACP/Grok: subagents can call session_rename / session_tag (main-thread lock is heuristic)', author: 'WHQ25', date: hoursAgo(5), state: 'open', host: 'github' },
    { kind: 'issue', id: '23', label: '#23', detail: 'Crash on start when the profile directory is read-only', author: 'someone', date: hoursAgo(40), state: 'open', host: 'github' },
    { kind: 'issue', id: '7', label: '#7', detail: 'Old crash report', author: 'you', date: hoursAgo(900), state: 'closed', host: 'github' },
  ],
  pr: [
    { kind: 'pr', id: '64', label: '#64', detail: 'feat(chat): add @git and @gh mentions', author: 'WHQ25', date: hoursAgo(1), state: 'draft', host: 'github' },
    { kind: 'pr', id: '62', label: '#62', detail: 'feat(mobile): inline network attachments', author: 'WHQ25', date: hoursAgo(60), state: 'merged', host: 'github' },
    { kind: 'pr', id: '63', label: '#63', detail: 'chore(deps): bump fflate from 0.8.2 to 0.8.3 in /packages/relay-client', author: 'app/dependabot', date: hoursAgo(70), state: 'closed', host: 'github' },
  ],
}

/** Per-story git answers; the popup asks on mount and on every kind/query change. */
let capabilities: GitMentionCapabilities = { repo: 'ready', github: true }
type RefsAnswer = (kind: GitMentionRef['kind'], query: string) => GitMentionRefsResult | Promise<GitMentionRefsResult>
const defaultRefs = (kind: GitMentionRef['kind'], query: string): GitMentionRefsResult => {
  const needle = query.trim().toLowerCase().replace(/^#/, '')
  // GitHub kinds: open only until a query is typed, like `gh issue list` does.
  const pool = (kind === 'issue' || kind === 'pr') && !needle ? REFS[kind].filter((r) => r.state === 'open' || r.state === 'draft') : REFS[kind]
  const matched = pool.filter((r) => !needle || r.id.toLowerCase().startsWith(needle) || r.label.toLowerCase().includes(needle) || r.detail.toLowerCase().includes(needle))
  return { ok: true, refs: rankStoryRefs(matched, needle) }
}
let refsResult: RefsAnswer = defaultRefs

function rankStoryRefs(refs: GitMentionRef[], needle: string): GitMentionRef[] {
  if (!needle) return refs
  return refs
    .map((ref, index) => ({ ref, index, key: gitMentionRefMatchKey(ref, needle) }))
    .sort((a, b) => compareMentionMatchKeys(a.key, b.key) || Number(b.ref.current === true) - Number(a.ref.current === true) || a.index - b.index)
    .map((item) => item.ref)
}

const SESSIONS: PinnedSessionEntry[] = [
  { sessionId: 'sess-1', title: 'Align the mention popup', lastActiveAt: hoursAgo(12 / 60), messageCount: 4, provider: 'claude', folderPath: PROJECT, folderName: 'super-one' },
  { sessionId: 'sess-2', title: 'Close the slash-command loop', lastActiveAt: hoursAgo(5), messageCount: 2, provider: 'codex', folderPath: '/storybook/relay', folderName: 'relay' },
  { sessionId: 'sess-3', title: 'App checkout flow', lastActiveAt: hoursAgo(24 * 3), messageCount: 1, provider: 'claude', folderPath: '/storybook/app-a', folderName: 'app' },
  { sessionId: 'sess-4', title: 'Support the mention popup', lastActiveAt: hoursAgo(24 * 10), messageCount: 3, provider: 'codex', folderPath: PROJECT, folderName: 'super-one' },
  { sessionId: 'sess-5', title: 'Refeature the popup', lastActiveAt: hoursAgo(24 * 330), messageCount: 2, provider: 'claude', folderPath: PROJECT, folderName: 'super-one' },
  { sessionId: 'sess-6', title: 'Probe OpenCode mentions', lastActiveAt: hoursAgo(24 * 800), messageCount: 2, provider: 'opencode', folderPath: '/storybook/app-b', folderName: 'app-checkout' },
]

function sessionsFor(query: string, limit?: number, projectPaths?: string[]): PinnedSessionEntry[] {
  const ranked = SESSIONS.flatMap((entry) => {
    const rank = mentionMatchTier(entry.title, query)
    if (rank == null) return []
    if (projectPaths?.length && !projectPaths.includes(entry.folderPath)) return []
    return [{ entry, rank }]
  })
  ranked.sort((a, b) => a.rank - b.rank)
  return ranked.slice(0, limit ?? SESSIONS.length).map((item) => item.entry)
}

const APP_FOLDERS = [
  { path: PROJECT, name: 'super-one' },
  { path: '/storybook/app-a', name: 'app' },
  { path: '/storybook/app-b', name: 'app' },
]

const DEFAULT_MENTION_CATALOG: MentionCatalog = {
  capabilityIds: ['widget'], apps: [], environments: buildEnvironmentMentionCandidates({ environments: [
    { kind: 'local', environmentId: 'local', label: 'This Mac', state: 'connected' },
    { kind: 'remote', environmentId: 'node-1', label: 'studio', state: 'connected' },
    { kind: 'remote', environmentId: 'desk-1', label: 'Mac mini', state: 'connected', installationProfile: 'local-electron' },
  ] }),
}
let catalogAnswer: () => Promise<MentionCatalog> = async () => DEFAULT_MENTION_CATALOG

const MACHINE_AGENTS = agentMentionTargetsFromProfiles([
  { id: 'claude-base', name: 'Claude (Base)', harnessId: 'claude' },
  { id: 'codex-base', name: 'Codex (Base)', harnessId: 'codex' },
  { id: 'acp-grok', name: 'Grok', harnessId: 'acp-grok' },
])
const DEFAULT_AGENT_ENVIRONMENTS: AgentMentionEnvironment[] = [
  { environmentId: 'desk-1', label: 'Mac mini', agents: MACHINE_AGENTS },
  { environmentId: 'node-1', label: 'studio', agents: MACHINE_AGENTS.slice(1) },
]
type AgentEnvironmentsAnswer = () => Promise<AgentMentionEnvironment[]>
let agentEnvironmentsAnswer: AgentEnvironmentsAnswer = async () => DEFAULT_AGENT_ENVIRONMENTS

/** Mocks every story in this file uses; registered per story because the preview resets them. */
function mockStoryIpc(): void {
  mockIpc('environment', 'getMentionCatalog', () => catalogAnswer())
  mockIpc('environment', 'listRemoteCollabProfiles', async () => [{ id: 'node-reviewer', name: 'Node reviewer', harnessId: 'codex' }])
  mockIpc('environment', 'listAgentMentionEnvironments', () => agentEnvironmentsAnswer())
  mockIpc('app', 'getAppSettings', async () => ({ computerUseEnabled: false, cdpEnabled: false }))
  mockIpc('app', 'onAppSettingsChange', () => () => {})
  mockIpc('app', 'getGitMentionCapabilities', async (_root: unknown, refresh?: unknown) => {
    if (refresh === true && capabilities.repo === 'ready') capabilities = { repo: 'ready', github: true }
    return capabilities
  })
  mockIpc('app', 'listGitMentionRefs', async (_root: unknown, kind: unknown, query: unknown) =>
    refsResult(kind as GitMentionRef['kind'], String(query ?? '')))
  mockIpc('environment', 'listDirectory', async () => [])
  mockIpc('environment', 'searchMentions', async (_root: unknown, needle: unknown) => filesFor(String(needle ?? '').toLowerCase()))
  mockIpc('environment', 'searchSessionsByTitle', async (_connection: unknown, query: unknown, limit: unknown, projectPaths: unknown) =>
    sessionsFor(String(query ?? ''), typeof limit === 'number' ? limit : undefined, Array.isArray(projectPaths) ? projectPaths.filter((path) => typeof path === 'string') : undefined))
  mockIpc('app', 'listComputerUseInstalledApps', async () => [])
  mockIpc('environment', 'listItems', async () => [
    { kind: 'local', environmentId: 'local', label: 'This Mac', state: 'connected', installationProfile: 'local-electron', endpointProfiles: [] },
    { kind: 'remote', environmentId: 'node-1', label: 'studio', state: 'connected', installationProfile: 'systemd-user', endpointProfiles: [] },
    { kind: 'remote', environmentId: 'node-2', label: 'lab', state: 'connecting', installationProfile: 'container', endpointProfiles: [] },
    { kind: 'remote', environmentId: 'node-3', label: 'tower', state: 'connected', installationProfile: 'manual', nodeUpgrade: { available: true }, endpointProfiles: [] },
    { kind: 'remote', environmentId: 'desk-1', label: 'Mac mini', state: 'connected', desired: false, installationProfile: 'local-electron', endpointProfiles: [] },
  ])
}

type StoryFile = { kind: 'file'; path: string; isDirectory: boolean; matchIndices: number[]; score: number }
type FilesAnswer = (query: string) => StoryFile[]
const defaultFiles: FilesAnswer = (query) => {
  if (!query) return []
  const file = { kind: 'file' as const, path: 'src/mention-popup.tsx', isDirectory: false, matchIndices: [4, 5, 6], score: 0 }
  return file.path.includes(query) ? [file] : []
}
let filesFor: FilesAnswer = defaultFiles


const PARTS: McpMentionSource = {
  server: 'bits-and-bolts', tool: 'search_mentions', title: 'Bits & Bolts', icon: CAD_ICON,
  items: [
    { uri: 'cad://parts/hex-bolt-m8', label: 'Hex bolt M8 × 40', detail: 'hex-bolt-m8.step' },
    { uri: 'cad://parts/hex-nut-m8', label: 'Hex nut M8', detail: 'hex-nut-m8.step' },
    { uri: 'cad://parts/washer-m8', label: 'Flat washer M8' },
  ],
}
const TICKETS: McpMentionSource = {
  server: 'tracker', tool: 'mentions', title: 'tracker', icon: TRACKER_ICON,
  items: [{ uri: 'tracker://issues/412', label: 'Bolt torque table is out of date', detail: 'ENG-412 · open' }],
}

/**
 * How the composer's session answers `mentions/search` in a story. `answer` gets the query;
 * a pending promise stands for a harness that is still starting.
 */
type McpAnswer = (query: string) => Promise<{ ok: true; value: McpMentionSearchResult } | { ok: false; error: { code: string; message: string } }>
const answerWith = (value: McpMentionSearchResult): McpAnswer => async () => ({ ok: true, value })
let mcpSession = 0

function Preview({ remote = false, catalog, agentEnvironments, query, repo = true, github = true, refs, files, width = 560, mcp, typeAfter, folders }: { remote?: boolean; catalog?: () => Promise<MentionCatalog>; agentEnvironments?: AgentEnvironmentsAnswer; query: string; repo?: boolean; github?: boolean; refs?: RefsAnswer; files?: FilesAnswer; width?: number; mcp?: McpAnswer; typeAfter?: string; folders?: { path: string; name: string }[] }) {
  // A fresh session per render keeps the hook's known-sections cache from leaking between stories.
  const [mcpRoute] = useState(() => mcp ? { projectPath: PROJECT, sessionId: `story-mcp-${++mcpSession}` } : null)
  const [selected, setSelected] = useState(0)
  const [current, setCurrent] = useState(query)
  // Re-seeding the stories' fixtures (below) also resets the typed query.
  const seedInputs = [query, repo, github, refs, files, folders, remote, catalog, agentEnvironments]
  const [seededFor, setSeededFor] = useState(seedInputs)
  if (seedInputs.some((input, i) => input !== seededFor[i])) {
    setSeededFor(seedInputs)
    setCurrent(query)
  }
  const [log, setLog] = useState<string[]>([])
  const ref = useRef<MentionPopupHandle>(null)
  useEffect(() => {
    if (!mcp) return
    const env = (window as unknown as { environment?: Record<string, unknown> }).environment ?? {}
    ;(window as unknown as { environment: Record<string, unknown> }).environment = { ...env, mcpAppMentionSearch: (_project: string, _session: string, q: string) => mcp(q) }
  }, [mcp])
  useEffect(() => {
    clearMentionCatalogCache()
    clearAgentMentionTargetsCache()
    clearAgentMentionEnvironmentsCache()
    catalogAnswer = catalog ?? (async () => DEFAULT_MENTION_CATALOG)
    agentEnvironmentsAnswer = agentEnvironments ?? (async () => DEFAULT_AGENT_ENVIRONMENTS)
    if (remote) useChatStore.getState().ensureSession('remote:storybook-node:/srv/repo')
    capabilities = { repo: repo ? 'ready' : 'not-repo', github: repo && github }
    refsResult = refs ?? defaultRefs
    filesFor = files ?? defaultFiles
    const prevApp = useAppStore.getState()
    const prevChat = useChatStore.getState()
    useChatStore.getState().ensureSession(PROJECT)
    useChatStore.setState({ activeProject: PROJECT })
    useAppStore.setState({ currentFolder: PROJECT, _worktrees: {}, recentFolders: (folders ?? [{ path: PROJECT, name: 'super-one' }]) as never })
    return () => {
      useAppStore.setState({ currentFolder: prevApp.currentFolder, _worktrees: prevApp._worktrees, recentFolders: prevApp.recentFolders })
      useChatStore.setState(prevChat)
    }
  }, [query, repo, github, refs, files, folders, remote, catalog, agentEnvironments])
  useEffect(() => {
    if (typeAfter === undefined) return
    const timer = setTimeout(() => setCurrent(typeAfter), 800)
    return () => clearTimeout(timer)
  }, [typeAfter])
  return (
    <MountAfterSeed>
      <div className="flex flex-col gap-2" style={{ width, maxWidth: '100%' }}>
        {/* The popup renders `bottom-full` above the composer; the spacer stands in for it. */}
        <div className="relative mt-80 h-0">
          <SessionScopeProvider value={remote ? { projectPath: 'remote:storybook-node:/srv/repo', sessionId: 'story-remote' } : null}>
          <MentionPopup
            ref={ref}
            query={current}
            selectedIndex={selected}
            onSetSelectedIndex={setSelected}
            mcpRoute={mcpRoute}
            onClose={() => setLog((l) => [...l, 'close'])}
            onSelect={(value, action, kind, displayName) => {
              if (action === 'navigate') {
                setCurrent(value)
                setSelected(0)
                return
              }
              setLog((l) => [...l, `${kind ?? 'file'} · ${displayName ?? value} → ${value}`])
            }}
          />
          </SessionScopeProvider>
        </div>
        <div className="rounded-md border border-border bg-muted/40 px-2 py-1 font-mono text-xs text-muted-foreground">
          @{current}
        </div>
        {log.length > 0 ? (
          <ul className="rounded-md border border-border px-2 py-1 font-mono text-xs">
            {log.map((line, i) => <li key={i}>{line}</li>)}
          </ul>
        ) : null}
      </div>
    </MountAfterSeed>
  )
}

const meta = {
  title: 'Chat/MentionPopup',
  beforeEach: mockStoryIpc,
  component: Preview,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof Preview>

export default meta
type Story = StoryObj<typeof meta>

/** Bare `@`: supported capabilities and portals in catalog order; Debug is retired. */
export const Catalog: Story = { args: { query: '' } }

/** Typing `@debug` no longer offers a built-in capability. */
export const RetiredDebug: Story = { args: { query: 'debug' } }

/** `@gi` ranks the Git portal by keyword; Tab / click enters `@git `. */
export const GitPortalMatch: Story = { args: { query: 'gi' } }

/** Outside a repository the Git portal stays listed but disabled, with the reason. */
export const GitPortalNotARepo: Story = { args: { query: 'gi', repo: false } }

/**
 * Without a signed-in `gh` (or a GitHub remote) the GitHub portal stays listed
 * but disabled and `@gh …` types as plain text; Git is untouched.
 */
export const GhPortalUnavailable: Story = {
  args: { query: 'g', github: false },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Check Again' }))
    await waitFor(() => expect(canvas.queryByRole('button', { name: 'Check Again' })).toBeNull())
  },
}

/** `@gh `: pick issue or pull request. Tab completes `gh issue `. */
export const GhPickKind: Story = { args: { query: 'gh ' } }

/** `@gh issue `: open issues, newest activity first, title primary with `#n` beside it. */
export const GhIssues: Story = { args: { query: 'gh issue ' } }

/** `@gh issue 7`: a number finds that issue exactly, closed ones included. */
export const GhIssueByNumber: Story = { args: { query: 'gh issue 7' } }

/** `@gh issue crash`: text goes to GitHub search across all states; the title highlights. */
export const GhIssueSearch: Story = { args: { query: 'gh issue crash' } }

/** `@gh pr `: draft / merged / closed pills tell the states apart. */
export const GhPullRequests: Story = { args: { query: 'gh pr fe' } }

/** `@git `: pick a ref kind. Tab completes `git branch `. */
export const GitPickKind: Story = { args: { query: 'git ' } }

/** `@git branch `: current branch first with its pill, others with their age. */
export const GitBranches: Story = { args: { query: 'git branch ' } }

/** `@git commit over`: short sha, subject inline, author · age at the end. */
export const GitCommitSearch: Story = { args: { query: 'git commit over' } }

/** `@git commit d49`: a sha prefix highlights inside the hash instead of the subject. */
export const GitCommitShaSearch: Story = { args: { query: 'git commit d49' } }

/** A narrow popup drops sha and author · age under the subject instead of squeezing it away. */
export const GitCommitNarrow: Story = { args: { query: 'git commit ', width: 340 } }

/** Narrow branches: the subject moves under the name; age and the `current` pill stay on the first line. */
export const GitBranchesNarrow: Story = { args: { query: 'git branch ', width: 340 } }

/** `@git worktree `: branch as the name, checkout path beside it. */
export const GitWorktrees: Story = { args: { query: 'git worktree ' } }

/** `@git tag `: newest first with the tag message. */
export const GitTags: Story = { args: { query: 'git tag ' } }

/** A filter that matches nothing names the kind that came back empty. */
export const GitNoMatches: Story = { args: { query: 'git tag v9' } }

/** `@env`: this machine, remote nodes, and other desktops. Offline rows stay listed. */
export const EnvironmentCatalog: Story = { args: { query: 'env ' } }

/** The same catalog in a narrow composer: role and status sit under the name. */
export const EnvironmentCatalogNarrow: Story = { args: { query: 'env ', width: 340 } }

/** `@env mini` filters the same catalog. */
export const EnvironmentFilter: Story = { args: { query: 'env mini' } }

/** Typing the machine name directly, without `@env`, still offers that machine. */
export const EnvironmentDirectName: Story = { args: { query: 'mini' } }

/** A name that matches nothing, with the catalog still loaded. */
export const EnvironmentNoMatches: Story = { args: { query: 'env zzzz' } }

/** `@agent`: other machines this session can launch collaborators on, each with its collaborator count. */
export const AgentEnvironmentMachines: Story = {
  args: { query: 'agent ' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Mac mini')).toBeVisible()
    await expect(canvas.getByText('studio')).toBeVisible()
  },
}

/** `@agent Mac mini `: that machine's collaborators; the row names the machine it runs on. */
export const AgentEnvironmentCollaborators: Story = {
  args: { query: 'agent Mac mini ' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByText('Codex'))
    await expect(await canvas.findByText('agent-profile · Codex · Mac mini → codex-base@desk-1')).toBeVisible()
  },
}

/** `@agent Mac mini gr` filters by name or keyword. */
export const AgentEnvironmentFilter: Story = { args: { query: 'agent Mac mini gr' } }

/** No other machine can run a collaborator for this session. */
export const AgentEnvironmentNone: Story = { args: { query: 'agent ', agentEnvironments: async () => [] } }

/** Other machines are still being asked. */
export const AgentEnvironmentLoading: Story = { args: { query: 'agent ', agentEnvironments: () => new Promise(() => {}) } }

/** Listing other machines failed. */
export const AgentEnvironmentFailed: Story = { args: { query: 'agent ', agentEnvironments: async () => { throw new Error('offline') } } }

/** A long machine label truncates in a narrow composer. */
export const AgentEnvironmentLongNarrow: Story = {
  args: {
    query: 'agent ',
    width: 340,
    agentEnvironments: async () => [{ environmentId: 'desk-2', label: "25's MacBook Pro 16-inch on the studio network", agents: MACHINE_AGENTS }],
  },
}

/**
 * `@env` in a node session: the node and the mesh members that grant it something. A machine this
 * desktop lists shows its sidebar state; one it does not (`Lab node`) shows no state.
 */
export const EnvironmentNodeMesh: Story = {
  args: {
    remote: true,
    query: 'env ',
    catalog: async () => ({ capabilityIds: ['widget'], apps: [], environments: [
      { role: 'local', id: 'node-1', label: 'studio', status: 'connected' },
      { role: 'cli-node', id: 'lab-9', label: 'Lab node' },
      { role: 'remote-desktop', id: 'desk-1', label: 'Mac mini', status: 'offline' },
    ] }),
  },
}

/** `@session`: newest sessions. Wide enough, the project and age sit together on the right. */
export const SessionRecent: Story = { args: { query: 'session ' } }

/** The same list in a narrow composer: project and age sit together on the second line. */
export const SessionRecentNarrow: Story = { args: { query: 'session ', width: 340 } }

/** `@session align`: a title, with no project step in front of it. */
export const SessionTitle: Story = { args: { query: 'session align' } }

/** A title that matches nothing stays open and says so. */
export const SessionNoMatches: Story = { args: { query: 'session zzzz' } }

/** `@session app `: an exact label scopes every project with that name. Rows hide the project. */
export const SessionScoped: Story = { args: { query: 'session app ', folders: APP_FOLDERS } }

/** `@session sup` still offers the project as a completion above the title hits. */
export const SessionProjectCompletion: Story = { args: { query: 'session sup', folders: APP_FOLDERS } }

const featuresFile: FilesAnswer = () => [
  { kind: 'file', path: 'docs/features/', isDirectory: true, matchIndices: [5, 6, 7, 8], score: 0 },
]

/** Plain `@feat`: `feat/…` branches lead `docs/features/`, which only starts with the query. */
export const PlainMixed: Story = { args: { query: 'feat', files: featuresFile } }

/** The same mix in a narrow composer. */
export const PlainMixedNarrow: Story = { args: { query: 'feat', width: 340, files: featuresFile } }

/**
 * `feat-flag.ts` is a whole segment and shorter than `feat/git-mention`, so
 * the file group still leads that pair. An equal key would put the branch first.
 */
export const PlainFileLeads: Story = {
  args: {
    query: 'feat',
    files: () => [{ kind: 'file', path: 'feat-flag.ts', isDirectory: false, matchIndices: [0, 1, 2, 3], score: 0 }],
  },
}

/** `@feat/` is not a directory here, so branches and an unscoped file search share the list. */
export const PlainSlashBranch: Story = {
  args: {
    query: 'feat/',
    files: (query) => query.startsWith('feat')
      ? [{ kind: 'file', path: 'docs/features/composer.md', isDirectory: false, matchIndices: [5, 6, 7, 8], score: 0 }]
      : [],
  },
}

/** `@git fix`: no kind, so branch, tag, worktree, and commit are searched together. */
export const GitMixedKinds: Story = { args: { query: 'git fix' } }

/** `@git br`: the Branch completion sits above the refs the mixed search already found. */
export const GitKindCompletion: Story = { args: { query: 'git br' } }

/** Refs that never arrive keep the loading line instead of an empty list. */
export const GitLoading: Story = { args: { query: 'git branch ', refs: () => new Promise<GitMentionRefsResult>(() => {}) } }

/** Entering `@git` outside a repository explains why, instead of listing kinds. */
export const GitInsideNotARepo: Story = { args: { query: 'git ', repo: false } }

/** The host could not answer — e.g. an older remote node — so the list explains instead of staying blank. */
export const GitUnsupportedNode: Story = {
  args: { query: 'git branch ', refs: () => ({ ok: false, reason: 'unsupported' }) },
}

/** Long labels and subjects truncate on one line; the sha stays readable. */
export const GitLongContent: Story = {
  args: {
    query: 'git branch ',
    refs: () => ({
      ok: true,
      refs: [{
        kind: 'branch',
        id: 'feature/extremely-long-branch-name-that-keeps-going-and-going-past-the-popup-width',
        label: 'feature/extremely-long-branch-name-that-keeps-going-and-going-past-the-popup-width',
        detail: 'feat: a subject line that is far longer than any popup row could reasonably show without truncating somewhere sensible',
        date: hoursAgo(5),
      }],
    }),
  },
}

/** Bare `@` in a session whose MCP servers declare `mentions/search`: one section per server, before files. */
export const McpServerItems: Story = { args: { query: '', mcp: answerWith({ sources: [PARTS, TICKETS] }) } }

/** Items stay in the server's own order and text; nothing is highlighted because the server did the matching. */
export const McpServerItemsFiltered: Story = {
  args: { query: 'hex', mcp: answerWith({ sources: [{ ...PARTS, items: PARTS.items.slice(0, 2) }, { ...TICKETS, items: [] }] }) },
}

/**
 * Typing after the first answer: sections the session is known to have show "Searching…" until
 * the server answers (here it never does).
 */
export const McpSearching: Story = {
  args: { query: '', typeAfter: 'hex', mcp: async (q) => q ? new Promise(() => {}) : { ok: true, value: { sources: [{ ...PARTS, items: [] }] } } },
}

/** One server failed and another is still starting: the failed one says so, the rest is flagged. */
export const McpFailedAndIncomplete: Story = {
  args: { query: 'bolt', mcp: answerWith({ incomplete: true, sources: [{ ...PARTS, items: [], failed: true }] }) },
}

/** The lookup itself failed (e.g. the harness could not start). */
export const McpUnavailable: Story = {
  args: { query: '', mcp: async () => ({ ok: false, error: { code: 'not_connected', message: 'Harness failed to start' } }) },
}

/**
 * No server declares `mentions/search` — every Claude session today, since its SDK withholds the
 * extension metadata — so the popup is exactly the usual one.
 */
export const McpNoServers: Story = { args: { query: '', mcp: answerWith({ sources: [] }) } }

/** Long titles and details truncate; a narrow popup moves the detail under the title. */
export const McpLongContentNarrow: Story = {
  args: {
    query: 'flange',
    width: 340,
    mcp: answerWith({ sources: [{
      ...PARTS,
      title: 'Bits & Bolts parts library with an unusually long server title',
      items: [
        { uri: 'cad://parts/flange', label: 'Weld-neck flange DN150 PN40 with raised face and a very long catalogue description', detail: 'weld-neck-flange-dn150-pn40-raised-face-extended.step' },
        { uri: 'cad://parts/flange-gasket', label: 'Spiral wound gasket', detail: 'spiral-wound-gasket.step' },
      ],
    }] }),
  },
}

/** The local project stays focused while a remote pane searches its own app catalog. */
export const RemotePaneApps: Story = { args: { remote: true, query: 'node', catalog: async () => ({
  capabilityIds: ['computer', 'widget'], apps: [
    { kind: 'miniapp', path: 'node-board', label: 'Node board' },
    { kind: 'desktop-app', path: 'com.node.editor', label: 'Node editor' },
  ], environments: [],
}) } }
export const RemoteCatalogLoading: Story = { args: { remote: true, query: '', catalog: () => new Promise(() => {}) } }
export const RemoteCatalogUnavailable: Story = { args: { remote: true, query: '', catalog: async () => { throw new Error('offline') } } }
