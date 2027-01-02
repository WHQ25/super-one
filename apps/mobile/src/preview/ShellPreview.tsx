import { MobileVoiceGallery } from '../voice/voice-preview'
import { Empty as EmptyLedger, TrafficAndReset, Narrow as NarrowLedger } from '../ui/network-ledger-panel.stories'
import { networkLedger } from '../network-ledger'
import { DraftsPreview } from '../navigation/workspace-drafts.stories'
import { useComposerSend } from '../navigation/use-composer-send'
import { useComposerDraft } from '../navigation/use-composer-draft'
import { extractMentionQuery, insertMention } from '../mentions'
import type { MentionEditorSnapshot } from '../mention-editor-state'
import { MentionEditorPreview } from './MentionEditorPreview'
import { PasteChipComposerPreview } from './PasteChipComposerPreview'
import { CommentsGallery } from './CommentsGallery'
import { ComposerSuggestionsGallery } from './ComposerSuggestionsGallery'
import { previewAgentProfiles, previewCapabilityIds, previewMentionItems, previewSlashCatalog } from './composer-fixtures'
import { filterSlashCommands } from '../slash'
import type { SlashCatalogStatus } from '../slash-catalog'
import { replaceFirstLine } from '../composer-first-line'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Alert, ScrollView, useWindowDimensions, View } from 'react-native'
import { Text } from '../ui/text'
import { SafeAreaView } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { WebView } from 'react-native-webview'
import type { AskUserQuestionRequest, ChatMessage, HarnessId, ImageAttachment, ModelOption, RemoteHarnessOption, RemoteSystemInfo, SandboxInfo, SessionGoal, TodoItem } from '@superone/shared/agent-types'
import { resolveGoalCapability } from '@superone/shared/harness/harness-capabilities'
import { MobileHeader, mobileHeaderTitle } from '../navigation/mobile-header'
import { useMobileLocale } from '../i18n/context'
import { MobileKeyboardFrame } from '../navigation/mobile-keyboard-frame'
import { WorkspaceDrawer } from '../navigation/workspace-drawer'
import { applyMutedEnvironments } from '../multi-device-state'
import type { AnchorRect } from '../ui/popover-layout'
import { WorkspaceDeviceMenu } from '../ui/workspace-device-menu'
import { previewInitiallyMutedHosts, previewMultiHostBuckets, previewRemoteProjects } from './multi-host-fixtures'
import type { SidebarFocus } from '../sidebar-focus-state'
import { WorkspaceSidebar } from '../navigation/workspace-sidebar'
import { WorkspaceListCache } from '../workspace-list-cache'
import { ChatScreen } from '../screens/chat-screen'
import { previewMcpMentions, readPreviewMcpMention } from './mcp-app-fixtures'
import { PermissionSheet } from '../prompts/PermissionSheet'
import { ordinaryPermission } from './permissions'
import { FilesScreen } from '../screens/files-screen'
import { FileFinderView } from '../screens/file-finder-view'
import { buildMentionRows, type MentionRow } from '../mention-rows'
import { buildGitToneMap } from '../navigation/use-project-git-status'
import type { FileBrowserMode } from '../shell-state'
import { PairingsScreen } from '../screens/pairings-screen'
import type { StoredPhoneMesh } from '../mesh-channel'
import { meshLabel } from '../mesh-list'
import type { SavedPairing } from '@superone/relay-client'
import type { DeviceStatus } from '../device-status'
import { describeSessionGit } from '../session-git-status'
import { SessionStatusGallery } from './SessionStatusGallery'
import { BranchScreen } from '../screens/branch-screen'
import { WorktreeScreen } from '../screens/worktree-screen'
import { WorkspaceDeviceScreen } from '../screens/workspace-device-screen'
import { ProjectPickerScreen } from '../screens/project-picker-screen'
import { AddProjectScreen } from '../screens/add-project-screen'
import { useAddProject } from '../navigation/use-add-project'
import { previewAddProjectRequest } from './add-project-fixtures'
import { previewAppContext } from './context-attachment-fixtures'
import { suggestionHarnessKey } from '@superone/shared/suggestion-harness-order'
import { AppSettingsScreen } from '../screens/app-settings-screen'
import { SessionHandoffComposer } from '../prompts/SessionHandoffComposer'
import { UpdatePromptGallery } from './UpdatePromptGallery'
import type { NewSessionWorktreeSelection } from '../worktree-state'
import { TerminalScreen } from '../screens/terminal-screen'
import { isFullBleedScreen, shouldUseTabletMultiPane } from '../layout-state'
import { worktreeSelectionError } from '../worktree-state'
import { useMobileStyles, useMobileTheme } from '../theme/context'
import { mobileWebViewTheme } from '../theme/tokens'
import { injectHostMessage, parseMcpAppFullscreen } from '../native-actions'
import { useMcpAppFullscreen } from '../navigation/use-mcp-app-fullscreen'
import { Button, SelectionField } from '../ui'
import { StatusBanner } from '../ui/status-banner'
import { GitIndicatorGallery } from './GitIndicatorGallery'
import { FilePreviewGallery } from './FilePreviewGallery'

/** Two folders, one of them long enough to prove the hint row scrolls. */
const PREVIEW_QUESTION: AskUserQuestionRequest = {
  requestId: 'preview-question', previewFormat: 'markdown',
  questions: [{
    header: 'Layout', question: 'Which layout should we use?', multiSelect: false,
    options: [
      { label: 'Compact', description: 'Keep the conversation visible above the input.', preview: '### Compact\n\nTighter rows; more transcript on screen.' },
      { label: 'Comfortable', description: 'Use more spacing between controls.', preview: '### Comfortable\n\nRoomier rows; easier to tap.' },
    ],
  }],
}
const PREVIEW_COMMAND_OUTPUT = { command: 'cost', content: 'Total cost:            $0.42\nTotal duration (API):  1m 12s\nTotal code changes:    48 lines added, 9 removed' }

const PREVIEW_ADDITIONAL_DIRS = [
  '/Users/dev/Developer/Projects/super-one-design-system',
  '/Users/dev/Developer/Projects/shared-protocol-schemas',
]

/** What the folder browser lists offline, so both steps are reviewable. */
const PREVIEW_FOLDER_ENTRIES = ['super-one', 'super-one-flutter', 'shared-protocol-schemas', 'scratch']
  .map((name) => ({ name, path: `/Users/dev/Developer/Projects/${name}` }))

import {
  PREVIEW_BRANCHES,
  PREVIEW_CHECKED_OUT,
  PREVIEW_GIT_INFO,
  PREVIEW_WORKTREE_DIRTY,
  PREVIEW_WORKTREE_INFO,
  previewSwitchBranch,
  previewWorktreeSession,
} from './git-fixtures'
import { IconGallery } from './IconGallery'
import { LoadingStateGallery } from './LoadingStateGallery'
import { UsageGallery } from './UsageGallery'
import { ComposerModeGallery } from './ComposerModeGallery'
import { ScheduledSendPreview } from '../ui/scheduled-send-panel.stories'
import { answerTranscriptRequest, transcriptProjection, transcriptStates, type TranscriptState } from './transcript-fixtures'
import { sandboxInfoFromMode } from '@superone/shared/harness/harness-sandbox'
import { AddDirScreen } from '../screens/add-dir-screen'
import { CollabRequestScreen } from '../screens/collab-request-screen'
import { permissionExamples } from './permissions'
import type { AddDirScope, AddDirStep } from '../add-dir-state'
import { appendBrowsePathSegment } from '@superone/shared/path-browse'
import { LanBrowserPreview } from './LanBrowserPreview'
import { effortOptionsForModel, resolveSelectedEffort } from '../model-selection-state'
import { codexServiceTierFromSpeedParam } from '@superone/shared/codex-fast-mode'
import { optionParamsForModel } from '../model-picker-state'
import { HARNESS_LAUNCH_OPTIONS } from '@superone/shared/launch-options'
import { shellPreviewPages, type ShellPreviewPage as Page } from './preview-route'
import { previewRelayClient } from './preview-relay-client'
import { SessionSearchScreen, SessionSearchView } from '../screens/session-search-screen'
import { previewSearchGroups } from '../ui/global-search-result-row.stories'

// The tool catalog is its own screen, not a page of this shell — see ToolCatalogPreview.
const pages = shellPreviewPages.filter((page) => page !== 'Tool catalog' && page !== 'QR scanner')

const PREVIEW_PROJECT_FILES = [
  { name: 'screens', isDirectory: true },
  { name: 'chat-screen.tsx', isDirectory: false },
  { name: 'files-screen.tsx', isDirectory: false },
  { name: 'runtime.ts', isDirectory: false },
  { name: 'mobile-review.png', isDirectory: false },
]
const PREVIEW_COMPUTER_FILES = [
  { name: 'Projects', isDirectory: true },
  { name: 'Github', isDirectory: true },
  { name: 'notes.md', isDirectory: false },
]
const PREVIEW_COMPLETIONS = [
  { name: 'Developer', isDirectory: true },
  { name: 'Devtools', isDirectory: true },
]
const PREVIEW_SEARCH_GROUPS = previewSearchGroups()
const PREVIEW_SEARCH_RESULTS = [
  { path: 'apps/mobile/src/screens/chat-screen.tsx', isDirectory: false, matchIndices: [24, 25, 26, 27], score: 1 },
  { path: 'apps/mobile/src/screens/chat-composer.tsx', isDirectory: false, matchIndices: [24, 25, 26, 27], score: 0.9 },
  { path: 'packages/chat-view/src/index.ts', isDirectory: false, matchIndices: [9, 10, 11, 12], score: 0.7 },
]
// One of each tone, so the palette can be read at a glance in both schemes.
const PREVIEW_GIT_TONES = buildGitToneMap([
  // Unstaged: coloured but dimmed.
  { path: 'apps/mobile/src/chat-screen.tsx', index: null, worktree: 'M' },
  // Staged addition: full strength.
  { path: 'apps/mobile/src/files-screen.tsx', index: 'A', worktree: null },
  { path: 'apps/mobile/src/runtime.ts', index: 'M', worktree: 'M' },
  // Only inside `screens/`, so the folder row is what carries it.
  { path: 'apps/mobile/src/screens/gone.ts', index: 'D', worktree: null },
])
import { dynamicMentionArtworkSnapshot } from '../ui/mention-dynamic-artwork'

const previewModels: ModelOption[] = [
  { id: 'preview-model', name: 'Preview model', description: 'Balanced model · offline fixture', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportedReasoningEfforts: [{ value: 'low', description: 'Quickest answers' }, { value: 'medium', description: 'Balanced reasoning' }, { value: 'high', description: 'Deeper reasoning' }, { value: 'max', description: 'Longest thinking budget' }],
    serviceTiers: [{ id: 'priority', name: 'Fast', description: 'Faster responses' }],
    parameters: [
      { id: 'thinking', values: [{ value: 'true' }, { value: 'false' }] },
      { id: 'optimize_for', values: [{ value: 'balanced' }, { value: 'speed', displayName: 'Speed' }, { value: 'quality', displayName: 'Quality' }] },
    ] },
  { id: 'preview-fast', name: 'Preview fast', description: 'Quick replies · offline fixture' },
  ...Array.from({ length: 12 }, (_, index) => ({
    id: `preview-catalog-${index + 1}`, name: `Catalog model ${index + 1}`,
    description: 'Extended offline catalog for search, scrolling and large-text checks',
  })),
]
type PreviewCatalog = Partial<Pick<RemoteSystemInfo, 'agents' | 'selectedAgentId' | 'modes' | 'selectedModeId' | 'modeLabel' | 'modesLocked' | 'providers' | 'selectedProviderId'>>

const PREVIEW_CATALOGS: Partial<Record<HarnessId, PreviewCatalog>> = {
  claude: {
    providers: [
      { id: null, name: 'Claude', brand: 'claude' },
      { id: 'cred-kimi', name: 'Kimi · work key', brand: 'kimi', keyName: 'work key' },
    ],
    selectedProviderId: null,
  },
  opencode: {
    agents: [
      { id: 'build', name: 'Build', description: 'Write and run code' },
      { id: 'plan', name: 'Plan', description: 'Read-only planning' },
      { id: 'team/reviewer', name: 'Team Reviewer', description: 'Review project changes using the configured permissions.' },
      { id: 'long', name: 'A Very Long Custom Agent Name for Narrow Chat Panes', description: 'A long project agent description wraps below its name without drifting to the icon column.' },
    ],
    selectedAgentId: null,
  },
  'acp-grok': {
    modes: [{ id: 'ask', name: 'Ask', description: 'Answer without editing' }, { id: 'code', name: 'Code', description: 'Edit files directly' }],
    selectedModeId: 'code',
    modeLabel: 'Mode',
  },
  'acp-antigravity': {
    modes: [{ id: 'ask', name: 'Ask', description: 'Answer without editing' }, { id: 'code', name: 'Code', description: 'Edit files directly' }],
    selectedModeId: 'code',
    modeLabel: 'Mode',
  },
  dsh: {
    modes: [
      { id: 'default', name: 'Default', description: 'Shipped composition' },
      { id: 'research', name: 'Research', description: 'Reads more before writing' },
    ],
    selectedModeId: 'default',
    modeLabel: 'Preset',
  },
}

/** Every row shape the strip has to survive: done, running with live commentary,
 *  a delegated row, and one gated by two unfinished todos. */
const previewTodos: Record<string, TodoItem> = Object.fromEntries(([
  { id: '1', subject: 'chat-view: drop the duplicated Tasks card', description: '', status: 'completed' },
  { id: '2', subject: 'Port the Flutter todo strip', activeForm: 'Porting the Flutter todo strip', description: 'Row chrome, blockers and the 140 pt scroll cap', status: 'in_progress' },
  { id: '3', subject: 'Give the tablet the desktop card', description: 'Inset, rounded, hairlined', status: 'pending' },
  { id: '4', subject: 'Hand the sub-plan to a worker', description: '', status: 'pending', owner: 'codex-worker', blockedBy: ['2'] },
  { id: '5', subject: 'typecheck + scoped tests', description: '', status: 'pending', blockedBy: ['3', '4'] },
] satisfies TodoItem[]).map((item) => [item.id, item]))

const project = { name: 'super-one', path: '/workspace/super-one' }
/**
 * What a real host answers `list_harness_options` with: ordered, labelled, and
 * with the ACP harness expanded into one row per agent.
 */
const PREVIEW_GOAL: SessionGoal = {
  objective: 'Ship the login flow end to end, including the reset email',
  status: 'active',
}

const PREVIEW_HARNESS_OPTIONS: RemoteHarnessOption[] = [
  { key: 'claude', provider: 'claude', acpAgentId: null, label: 'Claude Code' },
  { key: 'codex', provider: 'codex', acpAgentId: null, label: 'Codex' },
  { key: 'acp-grok', provider: 'acp-grok', acpAgentId: 'grok-build', label: 'Grok Build' },
  { key: 'acp-antigravity', provider: 'acp-antigravity', acpAgentId: 'antigravity', label: 'Antigravity' },
  { key: 'opencode', provider: 'opencode', acpAgentId: null, label: 'OpenCode' },
  { key: 'cursor', provider: 'cursor', acpAgentId: null, label: 'Cursor' },
  { key: 'dsh', provider: 'dsh', acpAgentId: null, label: 'DeepSeek' },
]

const previewProjects = [
  project,
  { name: 'design-system', path: '/workspace/design-system' },
  // The field is sized by the selected name, so keep one that has to truncate.
  { name: 'internal-platform-observability', path: '/workspace/internal-platform-observability' },
]

/** One saved device per connection state, so the whole status vocabulary is reviewable. */
const previewDevices: { pairing: SavedPairing; status: DeviceStatus }[] = [
  { pairing: device('desk-lan-connected', 'Studio iMac', '192.168.1.9:8123'), status: 'connectedLan' },
  { pairing: device('desk-search', 'MacBook Pro', '192.168.1.18:8123'), status: 'searchingLan' },
  { pairing: device('desk-lan', 'Workshop mini', '192.168.1.24:8123'), status: 'onlineLan' },
  { pairing: device('desk-cloud', 'Office MacBook Pro'), status: 'onlineCloud' },
  { pairing: device('desk-retry', 'Loft desktop'), status: 'connecting' },
  { pairing: device('desk-offline', 'Old laptop'), status: 'offline' },
]

const initialPreviewMeshes: StoredPhoneMesh[] = [
  { meshId: 'mesh-home', meshName: 'Home', primaryTargetId: 'desk-lan-connected', targetIds: ['desk-lan-connected', 'desk-lan'] },
  { meshId: 'mesh-office', ownerName: 'Office', primaryTargetId: 'desk-cloud', targetIds: ['desk-cloud'] },
  { meshId: 'mesh-loft', meshName: 'Loft Lab', primaryTargetId: 'desk-retry', targetIds: ['desk-retry'] },
  { meshId: 'mesh-archive', meshName: 'Old Setup', primaryTargetId: 'desk-offline', targetIds: ['desk-offline'] },
]

function device(id: string, hostName: string, lan?: string): SavedPairing {
  return { id, hostName, lan, relayUrl: 'wss://relay.super-one.dev', secret: 'a'.repeat(64) }
}
const sessions = [
  { sessionId: 'preview-1', title: 'Review the mobile interface and accessibility', provider: 'claude' as const, gitBranch: 'feat/mobile-ui', status: 'streaming' },
  { sessionId: 'preview-1-child', title: 'Port the tool rows to chat-view', provider: 'codex' as const, parentSessionId: 'preview-1' },
  { sessionId: 'preview-2', title: '检查长标题与中文输入', provider: 'codex' as const, tags: ['mobile', 'review'], isPinned: true, projectName: 'super-one' },
  { sessionId: 'preview-3', title: 'Audit theme tokens for the light scheme', provider: 'opencode' as const },
  // Long enough that an expanded project scrolls inside its own cap.
  { sessionId: 'preview-4', title: 'Wire the terminal resize handshake', provider: 'claude' as const },
  { sessionId: 'preview-5', title: 'Relay ACK buffer GC', provider: 'codex' as const },
  { sessionId: 'preview-6', title: 'Pinch-to-zoom in the image viewer', provider: 'claude' as const },
  { sessionId: 'preview-7', title: 'Android edge-to-edge insets', provider: 'opencode' as const },
  { sessionId: 'preview-8', title: 'Ship the tablet split view', provider: 'claude' as const, isSettled: true },
  { sessionId: 'preview-9', title: 'Retire the legacy pairing flow', provider: 'codex' as const, isSettled: true },
]
const previewClient = previewRelayClient(sessions, { localEnvironmentId: previewMultiHostBuckets[0].environmentId, remoteProjects: previewRemoteProjects })
// One cache per connection, as in the shell; the preview's connection is this module.
const previewWorkspaceCache = new WorkspaceListCache()
/** Offline fixtures never reach a host, so nothing is ever confirmed applied. */
const previewSessionOp = () => Promise.resolve(false)
const initialMessages: ChatMessage[] = [
  { id: 'user', role: 'user', status: 'complete', content: [{ type: 'text', text: 'Review <superone-miniapp><appname>Board</appname><appid>board</appid></superone-miniapp> and <superone-miniapp><appname>Default app</appname><appid>missing-logo</appid></superone-miniapp> with <superone-desktop-app><name>Editor</name><bundleId>com.example.Editor</bundleId></superone-desktop-app>.' }], providerId: 'claude', createdAt: '2026-09-05T08:00:00Z' },
  { id: 'assistant', role: 'assistant', status: 'complete', content: [{ type: 'text', text: 'The native shell now shares one visual language.\n\n- Compact navigation\n- Contextual model selection\n- Keyboard-safe approval sheets\n\n`apps/mobile/src/screens/chat-screen.tsx`' }], providerId: 'claude', createdAt: '2026-09-05T08:00:01Z' },
  { id: 'probe', role: 'assistant', status: 'complete', content: [{ type: 'text', text: '```ts\nexport function add(a: number, b: number): string {\n  // highlight probe\n  return `${a + b}`\n}\n```\n\n```python\ndef add(a: int, b: int) -> str:\n    return f"{a + b}"\n```' }], providerId: 'claude', createdAt: '2026-09-05T08:00:02Z' },
]

/** Offline visual review of production pages; callbacks never contact a desktop. */
export function ShellPreview({ initialPage = 'New session', initialHarness = 'claude', initialEffort, onClose, onTheme }: { initialPage?: Page; initialHarness?: HarnessId; initialEffort?: string; onClose: () => void; onTheme: () => void }) {
  const styles = useMobileStyles()
  const { tokens, setHarness } = useMobileTheme()
  const { t } = useMobileLocale()
  const { width, height, fontScale } = useWindowDimensions()
  const [page, setPage] = useState<Page>(initialPage)
  // Stop spins until the host reports the turn ended, as on a slow mesh route.
  const [stopping, setStopping] = useState(false)
  const [devicesRefreshing, setDevicesRefreshing] = useState(false)
  const [provider, setProvider] = useState<HarnessId>(initialHarness)
  const [acpAgentId, setAcpAgentId] = useState<string | null>(null)
  const chatDraft = useComposerDraft()
  const [mentionRows, setMentionRows] = useState<MentionRow[]>([])
  const [editorError, setEditorError] = useState('')
  /** Both editors feed this, so the fallback is not silently hit-free. */
  const updateMentionHits = (text: string, cursorEnd: number, composing = false) => {
    const query = !composing && extractMentionQuery(text, cursorEnd)
    setMentionRows(query
      ? buildMentionRows(query.query, { remote: previewMentionItems, agentProfiles: previewAgentProfiles, capabilityIds: previewCapabilityIds, mcp: previewMcpMentions.sources })
      : [])
  }
  const acceptDraft = (snapshot: MentionEditorSnapshot) => {
    chatDraft.accept(snapshot)
    setSlashDismissed(false)
    updateMentionHits(snapshot.text, snapshot.end, snapshot.composing || snapshot.start !== snapshot.end)
  }
  const changeDraft = (text: string) => {
    chatDraft.changeText(text)
    setSlashDismissed(false)
    updateMentionHits(text, text.length)
  }
  // The composer has two runtimes — the native chip editor and the plain
  // TextInput fallback — and they insert, serialise and send differently.
  // Reviewing only one of them is how a fallback-only regression ships.
  const [nativeEditor, setNativeEditor] = useState(true)
  // The catalog is a fixture here, so the loading and error states have to be
  // reachable on purpose — a healthy preview never produces them.
  const [slashStatus, setSlashStatus] = useState<SlashCatalogStatus>('ready')
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [attachments, setAttachments] = useState<ImageAttachment[]>([])
  const [mode, setMode] = useState('default')
  const [sandbox, setSandbox] = useState<SandboxInfo | null>({ enabled: true, autoAllowBash: false })
  // A goal the chip can actually be driven against: the menu's rows move it
  // through its states here rather than reaching a harness.
  const [goal, setGoal] = useState<SessionGoal | null>(PREVIEW_GOAL)
  const [appContext, setAppContext] = useState(true)
  const goalCapability = resolveGoalCapability(provider, acpAgentId)
  // `/add-dir` and the folder chips open the same page; its two steps are their
  // own preview pages so both are reachable without a live host to browse.
  const [previewDirs, setPreviewDirs] = useState<string[]>(PREVIEW_ADDITIONAL_DIRS)
  const [previewSessionDirs, setPreviewSessionDirs] = useState<string[]>(['/Users/dev/scratch'])
  const [previewAddDirScope, setPreviewAddDirScope] = useState<AddDirScope>('project')
  const [previewAddDirQuery, setPreviewAddDirQuery] = useState('~/Developer/Projects/')
  const addDirStep: AddDirStep = page === 'Browse folders'
    ? { kind: 'browse', scope: previewAddDirScope }
    : { kind: 'overview' }
  const previewBrowserMode: FileBrowserMode = page === 'Computer files' || page === 'Go to folder'
    ? { kind: 'computer', name: 'studio-mbp' }
    : { kind: 'project', root: '/workspace/super-one', name: 'super-one' }
  const [drawer, setDrawer] = useState(false)
  // Mesh mode: the environment swipe (incl. phone-only Turn off) and the device chip under the new-session title.
  const [mesh, setMesh] = useState(false)
  const [activeMeshId, setActiveMeshId] = useState('mesh-home')
  const [previewMeshes, setPreviewMeshes] = useState<StoredPhoneMesh[]>(initialPreviewMeshes)
  const [mutedHosts, setMutedHosts] = useState(previewInitiallyMutedHosts)
  const [meshEnvironmentId, setMeshEnvironmentId] = useState('env-local')
  const [meshFocus, setMeshFocus] = useState<SidebarFocus | null>(null)
  const [deviceAnchor, setDeviceAnchor] = useState<AnchorRect | null>(null)
  const meshBuckets = applyMutedEnvironments(previewMultiHostBuckets, mutedHosts)
  const meshEnvironment = meshBuckets.find((bucket) => bucket.environmentId === meshEnvironmentId) ?? meshBuckets[0]
  const [branch, setBranch] = useState(PREVIEW_GIT_INFO.branch ?? 'main')
  // Runs the real describer over the preview repo, so the header chip cannot
  // drift from the shape the shell actually feeds it.
  const previewSessionGit = describeSessionGit({
    isWorktree: false, worktreePath: null, worktreeRemoved: false, sessionBranch: null,
    projectBranch: branch, projectHead: PREVIEW_GIT_INFO.head ?? null,
    projectDirtyFiles: PREVIEW_GIT_INFO.dirty?.files ?? 0, worktree: PREVIEW_WORKTREE_INFO,
  })
  const [projectPath, setProjectPath] = useState(project.path)
  // Added projects join the list, the same way the shell inserts them, so the
  // landing can name what the picker just cloned.
  const [projectList, setProjectList] = useState(previewProjects)
  const addProject = useAddProject({
    rpc: previewAddProjectRequest,
    onAdded: (path) => {
      const name = path.split('/').filter(Boolean).pop() ?? path
      setProjectList((current) => current.some((item) => item.path === path)
        ? current : [{ path, name }, ...current])
      setProjectPath(path)
      setPage('New session')
    },
  })
  const [selection, setSelection] = useState<NewSessionWorktreeSelection>({ kind: 'local' })
  const [worktreeDraft, setWorktreeDraft] = useState<NewSessionWorktreeSelection>({ kind: 'local' })
  const [model, setModel] = useState('preview-model')
  const [effort, setEffort] = useState(initialEffort ?? 'medium')
  const catalogs: PreviewCatalog = PREVIEW_CATALOGS[provider] ?? {}
  const [agent, setAgent] = useState<string | null>(null)
  const [sessionMode, setSessionMode] = useState<string | null>(null)
  const [providerId, setProviderId] = useState<string | null>(null)
  const [serviceTier, setServiceTier] = useState<string | null>(null)
  const [modelParams, setModelParams] = useState<Record<string, string>>({})
  const optionParams = optionParamsForModel(provider, previewModels.find((item) => item.id === model), { serviceTier, params: modelParams })
  const setOptionParam = (id: string, value: string) => {
    const tier = codexServiceTierFromSpeedParam(previewModels.find((item) => item.id === model), id, value)
    if (provider === 'codex' && tier !== undefined) { setServiceTier(tier); return }
    setModelParams((current) => ({ ...current, [id]: value }))
  }
  const pickerCatalogs = {
    agents: catalogs.agents, agent: agent ?? catalogs.selectedAgentId ?? null, onAgent: setAgent,
    modes: catalogs.modes, mode: sessionMode ?? catalogs.selectedModeId ?? null,
    modeLabel: catalogs.modeLabel, onMode: setSessionMode,
    optionParams, onOptionParam: setOptionParam,
    providers: catalogs.providers, providerId: providerId ?? catalogs.selectedProviderId ?? null,
    onProvider: setProviderId,
  }
  const catalog = { models: previewModels, efforts: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }] }
  const efforts = effortOptionsForModel(provider, catalog, model)
  const chooseModel = (value: string) => { setModel(value); setEffort(resolveSelectedEffort(effortOptionsForModel(provider, catalog, value), effort)) }
  const [writable, setWritable] = useState(false)
  const [terminalTab, setTerminalTab] = useState('dev')
  const previewTerminalTabs = [
    { terminalId: 'dev', title: 'npm run dev', status: 'running' as const },
    { terminalId: 'vim', title: 'vim', status: 'running' as const },
    { terminalId: 'git', title: 'git status', status: 'running' as const },
  ]
  const [messages, setMessages] = useState(initialMessages)
  // Which transient state the document is held in: history paging, pending
  // turn, retry / compaction banners, or the native restore cover.
  const [transcript, setTranscript] = useState<TranscriptState>('live')
  // A permission the agent is blocked on, in its three states: nothing, the
  // sheet, and put away as the strip above the todos — the last is the one
  // worth seeing against the real composer and status row.
  const [pending, setPending] = useState<'none' | 'sheet' | 'collapsed'>('none')
  const [continuationHint, setContinuationHint] = useState(false)
  // What the document draws above the composer: the pending question, a command's output, both.
  const [dock, setDock] = useState<{ question: boolean; output: boolean }>({ question: false, output: false })
  const [documentInputFocused, setDocumentInputFocused] = useState(false)
  const web = useRef<WebView>(null)
  const terminal = useRef<WebView>(null)
  const mcpApp = useMcpAppFullscreen(page === 'Chat')
  const exitMcpApp = () => injectHostMessage(web, { type: 'exitMcpAppFullscreen' })
  const chooseAgent = (option: RemoteHarnessOption) => {
    const value = option.provider
    setAcpAgentId(option.acpAgentId)
    setProvider(value); setHarness(value); setMode(HARNESS_LAUNCH_OPTIONS[value].defaultPermissionMode) }
  const paintChat = () => {
    injectHostMessage(web, mobileWebViewTheme(tokens))
    injectHostMessage(web, { type: 'setViewport', fontScale, locale: 'en' })
    injectHostMessage(web, { type: 'hydrate', ...transcriptProjection(transcript, messages), mentionArtwork: dynamicMentionArtworkSnapshot(),
      pendingQuestion: dock.question ? PREVIEW_QUESTION : null, slashCommandOutput: dock.output ? PREVIEW_COMMAND_OUTPUT : null })
  }
  const repaintChat = useEffectEvent(paintChat)
  useEffect(() => { repaintChat(); injectHostMessage(terminal, mobileWebViewTheme(tokens)) }, [tokens, fontScale, messages, transcript, dock])
  /** The document's history requests, answered (slowly, or not at all) per transcript state. */
  const onChatMessage = (raw: string) => {
    const message = JSON.parse(raw)
    if (message.type === 'ready') { mcpApp.show(null); paintChat() }
    if (message.type !== 'requestNative') return
    if (message.action === 'documentInputFocus') {
      setDocumentInputFocused(message.payload?.focused === true)
      injectHostMessage(web, { type: 'nativeActionResult', requestId: message.requestId, result: { ok: true } })
      return
    }
    if (message.action === 'answerQuestion' || message.action === 'dismissQuestion' || message.action === 'dismissSlashOutput') {
      console.info('[preview]', message.action, JSON.stringify(message.payload ?? {}))
      setDock((current) => message.action === 'dismissSlashOutput' ? { ...current, output: false } : { ...current, question: false })
      injectHostMessage(web, { type: 'nativeActionResult', requestId: message.requestId, result: { ok: true } })
      return
    }
    if (message.action === 'mcpAppFullscreen') {
      mcpApp.show(parseMcpAppFullscreen(message.payload))
      injectHostMessage(web, { type: 'nativeActionResult', requestId: message.requestId, result: { ok: true } })
      return
    }
    answerTranscriptRequest(transcript, message.action, message.payload)
      .then((result) => injectHostMessage(web, { type: 'nativeActionResult', requestId: message.requestId, result }))
      .catch((error: Error) => injectHostMessage(web, { type: 'nativeActionResult', requestId: message.requestId, error: error.message }))
  }
  const send = useComposerSend(chatDraft.editorRef, page, () => {
    const captured = chatDraft.capture()
    if (!captured.text.trim() && !attachments.length) return
    setMessages((current) => [...current, { ...initialMessages[0], id: `preview-${current.length}`, content: [{ type: 'text', text: captured.text }], attachments }])
    chatDraft.clearSent(captured.revision); setAttachments([]); setPage('Chat')
    mcpApp.closeComposer()
  }, (message) => Alert.alert('Could not send', message))
  const chat = page === 'New session' || page === 'Chat' || page === 'Workspace'
  // Standalone galleries share the catch-all 'files' route but draw themselves.
  const gallery = page === 'Network ledger' || page === 'Drafts' || page === 'Icons' || page === 'Git indicators' || page === 'Session status' || page === 'Composer suggestions' || page === 'Composer modes' || page === 'Scheduled send' || page === 'Chip editor' || page === 'Comments' || page === 'LAN browser' || page === 'Loading states' || page === 'Usage' || page === 'Voice'
  const route = chat ? 'chat' : page === 'Project' ? 'project-picker' : page === 'Add project' ? 'add-project' : page === 'Worktree' ? 'worktree' : page === 'Branch' ? 'branch' : page === 'Work directory' || page === 'Started work directory' || page === 'Worktree session' || page === 'Detached worktree session' ? 'workspace-device' : page === 'Additional folders' || page === 'Browse folders' ? 'add-dir' : page === 'Collaboration request' ? 'collab-request' : page === 'Devices' || page === 'Pairing' ? 'pair' : page === 'Terminal' ? 'terminal' : page === 'Session search' || page === 'Search results' ? 'session-search' : page === 'Settings' ? 'settings' : 'files'
  /** One workspace, two mounts: the drawer below and the sidebar in the row. */
  const previewWorkspace = {
    client: previewClient, projects: previewProjects, activeProject: project,
    activeSessionId: 'preview-1', sessions, cache: previewWorkspaceCache, listRevision: 0,
    onNewSession: () => setPage('New session'), onOpenSession: () => setPage('Chat'),
    onPinSession: previewSessionOp, onSettleSession: previewSessionOp, onDeleteSession: previewSessionOp,
    onSearch: () => setPage('Session search'), onAddProject: () => setPage('Add project'),
    ...(mesh ? {
      mesh: {
        name: meshLabel(previewMeshes.find((row) => row.meshId === activeMeshId) ?? initialPreviewMeshes[0], []),
        meshes: previewMeshes.map((row) => ({ meshId: row.meshId, label: meshLabel(row, []), current: row.meshId === activeMeshId,
          status: row.meshId === activeMeshId ? 'connectedLan' as const : row.meshId === 'mesh-archive' ? 'offline' as const : 'onlineCloud' as const })),
        onSelect: setActiveMeshId,
      },
      environments: meshBuckets, activeEnvironmentId: meshEnvironment.environmentId,
      focusTarget: meshFocus, onFocusChange: setMeshFocus,
      onSearchEnvironment: () => setPage('Session search'), onSearchProject: () => setPage('Session search'),
      onNewSessionOnEnvironment: () => setPage('New session'), onNewSessionInEnvironment: () => setPage('New session'),
      onAddProjectForEnvironment: () => setPage('Add project'),
      onSetEnvironmentMuted: (environmentId: string, muted: boolean) => setMutedHosts((current) => {
        const next = new Set(current)
        if (muted) next.add(environmentId)
        else next.delete(environmentId)
        return next
      }),
    } : {}),
  }
  const tabletSidebar = shouldUseTabletMultiPane(width, height, route, true)
  return <SafeAreaView style={styles.root}>
    <StatusBar style={tokens.scheme === 'dark' ? 'light' : 'dark'} />
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8 }}>
      <Button variant="ghost" label="Close preview" onPress={onClose} />
      <View style={styles.flex}><SelectionField compact label="Preview page" value={page} options={pages.map((value) => ({ value, label: value }))} onChange={(value) => setPage(value as Page)} /></View>
      <Button variant="ghost" label={tokens.scheme === 'dark' ? 'Light' : 'Dark'} onPress={onTheme} />
    </View>
    <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: tokens.colors.surface, paddingRight: 8 }}>
      <Text style={[styles.meta, { flex: 1 }]}>Offline preview · {Math.round(width)} px · font {fontScale.toFixed(2)}</Text>
      <Button variant="ghost" label={`Hosts: ${mesh ? 'mesh' : 'one'}`} onPress={() => setMesh((value) => !value)} />
      {chat ? <Button variant="ghost" label={nativeEditor ? 'Editor: native' : 'Editor: fallback'}
        onPress={() => setNativeEditor((value) => !value)} /> : null}
      {page === 'Chat' ? <Button variant="ghost" label={`Dock: ${dock.question ? (dock.output ? 'both' : 'question') : dock.output ? 'output' : 'none'}`}
        onPress={() => setDock((d) => !d.question && !d.output ? { question: true, output: false } : d.question && !d.output ? { question: false, output: true } : !d.question ? { question: true, output: true } : { question: false, output: false })} /> : null}
      {page === 'Chat' ? <Button variant="ghost" label={`Continue: ${continuationHint ? 'on' : 'off'}`}
        onPress={() => setContinuationHint((value) => !value)} /> : null}
      {page === 'Chat' ? <Button variant="ghost" label={`Pending: ${pending}`}
        onPress={() => setPending((value) => value === 'none' ? 'sheet' : value === 'sheet' ? 'collapsed' : 'none')} /> : null}
      {page === 'Chat' && goalCapability ? <Button variant="ghost" label={`Goal: ${goal?.status ?? 'none'}`}
        onPress={() => setGoal((current) => current?.status === 'active'
          ? { ...current, status: 'complete' }
          : current
            ? null
            : PREVIEW_GOAL)} /> : null}
      {chat ? <Button variant="ghost" label={`Catalog: ${slashStatus}`}
        onPress={() => setSlashStatus((value) => value === 'ready' ? 'loading' : value === 'loading' ? 'error' : 'ready')} /> : null}
    </View>
    {page === 'Chat' ? <View style={{ paddingHorizontal: 8, backgroundColor: tokens.colors.surface }}>
      <SelectionField compact label="Transcript" value={transcript}
        options={transcriptStates.map((value) => ({ value, label: value }))} onChange={(value) => setTranscript(value as TranscriptState)} />
    </View> : null}
    <MobileKeyboardFrame documentKeyboard={documentInputFocused}>
      <View style={styles.contentRow}>
        {tabletSidebar ? <WorkspaceSidebar {...previewWorkspace} deviceName="Preview desktop" deviceStatus="connectedLan" onDisconnect={() => setPage('Devices')} onOpenSettings={() => setPage('Settings')} /> : null}
        <View style={styles.mainPane}>
      <MobileHeader route={route} title={page === 'Add project' ? addProject.title : page === 'Project' ? 'Projects' : page === 'Terminal' ? (previewTerminalTabs.find((tab) => tab.terminalId === terminalTab)?.title ?? 'Terminal') : route === 'files' ? previewBrowserMode.name : route === 'collab-request' ? mobileHeaderTitle(route, undefined, '', '', t) : page} subtitle="super-one" provider={provider} hasSession={page === 'Chat'} launchCount={page === 'Collaboration request' ? 3 : undefined} deviceStatus="connectedLan" sidebarVisible={tabletSidebar} git={page === 'Chat' ? previewSessionGit : null}
        newSessionDevice={mesh && page === 'New session' ? { environment: meshEnvironment, onPress: (anchor) => setDeviceAnchor(anchor ?? { x: 0, y: 0, width: 0, height: 0 }) } : null} terminal={page === 'Terminal' ? {
          tabs: previewTerminalTabs,
          activeId: terminalTab,
          onSelect: setTerminalTab,
          onCreate: () => {},
          onClose: () => {},
        } : undefined} onOpenBranch={() => setPage('Branch')} onBack={() => {
          if (page === 'Add project' && addProject.canGoBack) addProject.goBack()
          else if (page === 'Add project') setPage('Project')
          // Browsing unwinds to the overview before the page itself leaves,
          // which is the step the shipping `back` walks too.
          else if (page === 'Browse folders') setPage('Additional folders')
          else setPage('New session')
        }} onSwitchSession={() => setDrawer(true)} onOpenTerminal={() => setPage('Terminal')} onOpenFiles={() => setPage('Files')}
          onFork={page === 'Chat' ? () => {} : undefined}
          mcpApp={chat && mcpApp.view ? { title: mcpApp.view.title, composerOpen: mcpApp.composerOpen, streaming: page === 'Chat',
            unread: mcpApp.unread, onExit: exitMcpApp, onToggleComposer: mcpApp.toggleComposer } : undefined}
          files={route === 'files' ? { kind: previewBrowserMode.kind,
            finderOpen: page === 'File search' || page === 'Go to folder',
            onToggleFinder: () => setPage(page === 'File search' ? 'Files'
              : page === 'Go to folder' ? 'Computer files'
                : previewBrowserMode.kind === 'computer' ? 'Go to folder' : 'File search'),
            onUploadFile: () => {},
            onNewFolder: () => {},
          } : undefined}
        onConfirm={page === 'Worktree' ? () => { setSelection(worktreeDraft); setPage('New session') }
          : page === 'Add project' && addProject.confirmLabel ? addProject.confirm : undefined}
        confirmLabel={page === 'Add project' ? addProject.confirmLabel ?? undefined : undefined}
        onAddProject={page === 'Project' ? () => setPage('Add project') : undefined}
        confirmDisabled={page === 'Add project' ? addProject.busy
          : !!worktreeSelectionError(worktreeDraft, PREVIEW_BRANCHES, PREVIEW_CHECKED_OUT)} />
        <StatusBanner message={editorError} onDismiss={() => setEditorError('')} />
        <View style={isFullBleedScreen(route) ? styles.flex : styles.page}>
          {chat ? <ChatScreen provider={provider} onEdgeSwipe={mcpApp.view ? exitMcpApp : () => setDrawer(true)}
            composerHidden={!!mcpApp.view && !mcpApp.composerOpen} loadingConversation={page === 'Chat' && transcript === 'restoring'} landing={page === 'New session' ? {
              provider, harnessOptions: PREVIEW_HARNESS_OPTIONS,
              activeHarnessKey: suggestionHarnessKey(provider, acpAgentId), onHarness: chooseAgent,
              projectName: projectList.find((item) => item.path === projectPath)?.name,
              onOpenProject: () => setPage('Project'),
              worktreeSelection: selection, worktreeInfo: PREVIEW_WORKTREE_INFO,
              branch, dirtyFiles: PREVIEW_GIT_INFO.dirty?.files,
              onWorkDir: () => setPage('Work directory'),
            } : undefined}
            selection={{ ...pickerCatalogs, model, models: previewModels, effort, efforts, onModel: chooseModel, onEffort: setEffort }}
            webRef={web} permissionModes={HARNESS_LAUNCH_OPTIONS[provider].permissionModes} permissionMode={mode} slashHits={slashDismissed ? [] : filterSlashCommands(chatDraft.draft, previewSlashCatalog, provider)} slashCatalogStatus={!slashDismissed && chatDraft.draft.startsWith('/') ? slashStatus : 'ready'} mentionRows={mentionRows} attachments={attachments} projectDirs={page === 'New session' ? previewDirs : []} sessionDirs={page === 'New session' ? previewSessionDirs : []} onManageDirectories={() => setPage('Additional folders')}
todos={page === 'Chat' ? previewTodos : {}} draft={chatDraft.draft} streaming={page === 'Chat'} stopping={stopping}
            contextAttachments={page === 'Chat' && appContext ? [previewAppContext] : []} onRemoveContext={() => setAppContext(false)}
            focused={documentInputFocused ? false : undefined}
            collapsedPrompts={page === 'Chat' && pending === 'collapsed' ? [{ kind: 'permission', request: ordinaryPermission }] : undefined}
            onExpandPrompt={() => setPending('sheet')}
            sandboxInfo={sandbox} contextTokens={82_400} contextWindow={200_000} totalCostUsd={0.4213}
            inputComposer={page === 'Chat' && continuationHint
              ? <SessionHandoffComposer onApprove={() => { setContinuationHint(false); setPage('New session') }}
                onDismiss={() => setContinuationHint(false)} /> : undefined}
            goal={page === 'Chat' ? goal : null} goalCapability={goalCapability}
            onGoalEdit={() => changeDraft(`/goal ${goal?.objective ?? ''}`)}
            onGoalClear={() => setGoal(null)}
            onGoalPause={() => setGoal((current) => current && { ...current, status: 'paused', lastReason: 'paused by you' })}
            onGoalResume={() => setGoal((current) => current && { ...current, status: 'active' })}
            onGoalDismiss={() => setGoal(null)}
            onWebMessage={onChatMessage} onWebProcessError={() => {}} onPermissionMode={setMode}
            onSandboxMode={(next) => setSandbox(sandboxInfoFromMode(next))} onSlash={(command) => {
              // Mirror the shipping handler: with the fallback editor mounted there
              // is no controller to call, and dropping the else branch leaves the
              // draft untouched and the overlay stuck open. Only the command line
              // is rewritten, so later lines and their chips survive.
              const line = `/${command} `
              if (chatDraft.editorRef.current) chatDraft.editorRef.current.replaceFirstLine(line)
              else changeDraft(replaceFirstLine(chatDraft.draft, line))
              setSlashDismissed(true)
            }} onSlashDismiss={() => setSlashDismissed(true)} onMention={(item) => {
              if (nativeEditor) { chatDraft.editorRef.current?.insertMention(item); return }
              // Fallback inserts plain `@path` text — deliberately not the typed
              // chip the native editor produces. The difference is the point.
              const query = extractMentionQuery(chatDraft.draft, chatDraft.draft.length)
              if (query) changeDraft(insertMention(chatDraft.draft, query, item))
            }}
            onRemoveAttachment={(item) => setAttachments((current) => current.filter((entry) => entry !== item))}
            onAttachmentMenu={() => setAttachments([{ id: 'pdf', name: 'mobile-design-review.pdf', mimeType: 'application/pdf', base64: '' }])}
            onAttachImage={() => setAttachments((current) => [...current, { id: 'img', name: 'shot.png', mimeType: 'image/png', base64: '' }])}
            onAttachPdf={() => setAttachments((current) => [...current, { id: 'pdf', name: 'mobile-design-review.pdf', mimeType: 'application/pdf', base64: '' }])}
            onInsertSnippet={(snippet) => changeDraft(`${chatDraft.draft}${snippet}`)}
            mcpMentions={previewMcpMentions} previewMcpMention={readPreviewMcpMention}
            nativeDraft={nativeEditor ? { controller: chatDraft.editorRef, document: chatDraft.document.current, generation: chatDraft.generation, onChange: acceptDraft, onError: setEditorError } : undefined}
            onDraft={changeDraft} onSubmitFromKeyboard={send} onSend={send} onStop={() => { setStopping(true); setTimeout(() => { setStopping(false); setPage('New session') }, 2_000) }} /> : null}
          {page === 'Devices' || page === 'Pairing' ? <PairingsScreen scannerOpen={false} paste="" lan=""
            code={page === 'Pairing' ? '123456' : null}
            pairings={previewDevices.map((item) => item.pairing)}
            meshEnabled={mesh}
            meshes={previewMeshes}
            statusOf={(item) => previewDevices.find((row) => row.pairing.id === item.id)?.status ?? 'offline'}
            // eslint-disable-next-line react-hooks/purity -- the fixture countdown restarts on every render of the preview
            reconnect={{ attempting: false, waiting: true, delayMs: 16_000, nextAtMs: Date.now() + 9_000 }}
            activePairingId="desk-retry" connectingPairingId={null} activeMeshId="mesh-loft"
            refreshing={devicesRefreshing} onRefresh={() => setDevicesRefreshing((value) => !value)}
            onBarcodeScanned={() => {}} onCancelScanner={() => {}} onPasteChange={() => {}} onLanChange={() => {}}
            onPair={() => {}} onCancelPairing={() => setPage('Devices')} onOpenSettings={() => setPage('Settings')} onOpenScanner={() => setPage('Pairing')} onConnect={() => {}} onRename={() => {}} onForget={() => {}}
            onConnectMesh={() => setPage('New session')}
            onRenameMesh={(item, nextName) => setPreviewMeshes((current) => current.map((row) => (row.meshId === item.meshId ? { ...row, name: nextName } : row)))}
            onForgetMesh={(item) => setPreviewMeshes((current) => current.filter((row) => row.meshId !== item.meshId))} /> : null}
          {page === 'Session search' ? <SessionSearchScreen client={previewClient} onOpenSession={() => setPage('Chat')} onCancel={() => setPage('Chat')} /> : null}
          {page === 'Search results' ? <SessionSearchView query="relay" onQuery={() => {}} busy={false} error="" results={[]}
            groups={PREVIEW_SEARCH_GROUPS} showEnvironment onSelectResult={() => setPage('Chat')}
            onOpenSession={() => setPage('Chat')} onCancel={() => setPage('Chat')} /> : null}
          {page === 'Network ledger' ? <ScrollView><TrafficAndReset /><NarrowLedger /><EmptyLedger /></ScrollView> : null}
          {page === 'Settings' ? <AppSettingsScreen meshEnabled={mesh} onMeshEnabledChange={setMesh} update={{ version: '1.0.0', buildCode: 42, onCheckForUpdates: () => {} }} ledger={networkLedger} /> : null}
          {page === 'Update' ? <UpdatePromptGallery /> : null}
          {page === 'Project' ? <ProjectPickerScreen projects={projectList} activePath={projectPath}
            {...(mesh ? { buckets: meshBuckets, activeEnvironmentId: meshEnvironment.environmentId, environmentId: meshEnvironment.environmentId,
              onSelectEnvironmentProject: () => setPage('New session') } : {})}
            onSelect={(item) => { setProjectPath(item.path); setPage('New session') }} /> : null}
          {page === 'Add project' ? <AddProjectScreen flow={addProject} /> : null}
          {page === 'Additional folders' || page === 'Browse folders' ? <AddDirScreen
            step={addDirStep} projectDirs={previewDirs} sessionDirs={previewSessionDirs}
            entries={PREVIEW_FOLDER_ENTRIES} query={previewAddDirQuery}
            loading={false} busy={false}
            error={previewAddDirQuery.endsWith('/nope') ? 'No folder at that path' : ''}
            onQuery={setPreviewAddDirQuery}
            onEnter={(name) => setPreviewAddDirQuery((current) => appendBrowsePathSegment(current, name))}
            onBrowse={(scope) => { setPreviewAddDirScope(scope); setPage('Browse folders') }}
            onRemove={(dir, scope) => (scope === 'session' ? setPreviewSessionDirs : setPreviewDirs)(
              (current) => current.filter((entry) => entry !== dir))} /> : null}
          {page === 'Collaboration request' ? <CollabRequestScreen
            payload={permissionExamples.session_agents_confirm.sessionAgentsConfirm}
            hostLabel="Studio Mac"
            onApprove={() => setPage('Chat')} onReject={() => setPage('Chat')} /> : null}
          {page === 'Worktree' ? <WorktreeScreen selection={worktreeDraft} onSelectionChange={setWorktreeDraft}
            gitInfo={{ ...PREVIEW_GIT_INFO, branch }} worktreeInfo={PREVIEW_WORKTREE_INFO}
            worktreeDirty={PREVIEW_WORKTREE_DIRTY} branches={PREVIEW_BRANCHES}
            checkedOutBranches={PREVIEW_CHECKED_OUT} /> : null}
          {page === 'Branch' ? <BranchScreen branches={PREVIEW_BRANCHES} currentBranch={branch}
            dirty={PREVIEW_GIT_INFO.dirty}
            onSwitch={async (next) => { await previewSwitchBranch(next); setBranch(next) }}
            onCreate={async (next) => { setBranch(next) }}
            onDone={() => setPage('New session')} /> : null}
          {page === 'Work directory' ? <WorkspaceDeviceScreen isGitRepo branches={PREVIEW_BRANCHES} currentBranch={branch}
            initialTab={selection.kind === 'local' ? 'local' : 'worktree'} dirty={PREVIEW_GIT_INFO.dirty}
            onSwitchBranch={async (next) => { await previewSwitchBranch(next); setBranch(next) }}
            onCreateBranch={async (next) => { setBranch(next) }}
            worktreeSelection={selection} onWorktreeSelectionChange={setSelection}
            gitInfo={{ ...PREVIEW_GIT_INFO, branch }} worktreeInfo={PREVIEW_WORKTREE_INFO}
            worktreeDirty={PREVIEW_WORKTREE_DIRTY} checkedOutBranches={PREVIEW_CHECKED_OUT}
            onClose={() => setPage('New session')} /> : null}
          {page === 'Started work directory' ? <WorkspaceDeviceScreen isGitRepo branches={PREVIEW_BRANCHES} currentBranch={branch}
            dirty={PREVIEW_GIT_INFO.dirty} sessionStarted onForkToWorktree={() => setPage('Chat')}
            onSwitchBranch={async (next) => { await previewSwitchBranch(next); setBranch(next) }}
            onCreateBranch={async (next) => { setBranch(next) }}
            onClose={() => setPage('Chat')} /> : null}
          {page === 'Worktree session' || page === 'Detached worktree session' ? <WorkspaceDeviceScreen isGitRepo
            branches={PREVIEW_BRANCHES} checkedOutBranches={PREVIEW_CHECKED_OUT} sessionStarted
            worktreeSession={previewWorktreeSession(page === 'Detached worktree session')}
            onClose={() => setPage('Chat')} /> : null}
          {page === 'File preview' ? <FilePreviewGallery /> : null}
          {page === 'Icons' ? <IconGallery /> : null}
          {page === 'Drafts' ? <DraftsPreview /> : null}
          {page === 'Git indicators' ? <GitIndicatorGallery
            onOpen={(next) => { setSelection(next); setPage('Work directory') }} /> : null}
          {page === 'Session status' ? <SessionStatusGallery onOpenBranch={() => setPage('Branch')} /> : null}
          {page === 'LAN browser' ? <LanBrowserPreview /> : null}
          {page === 'Composer suggestions' ? <ComposerSuggestionsGallery /> : null}
          {page === 'Composer modes' ? <ComposerModeGallery /> : null}
          {page === 'Scheduled send' ? <ScheduledSendPreview armed source="rate_limit" /> : null}
          {page === 'Loading states' ? <LoadingStateGallery /> : null}
          {page === 'Usage' ? <UsageGallery /> : null}
          {page === 'Voice' ? <MobileVoiceGallery /> : null}
          {page === 'Chip editor' ? <><PasteChipComposerPreview /><MentionEditorPreview /></> : null}
          {page === 'Comments' ? <CommentsGallery /> : null}
          {route === 'files' && !gallery ? (page === 'File search' ? <FileFinderView
            query="chat" busy={false} onQuery={() => {}}
            finder={{ kind: 'search', root: '/workspace/super-one', results: PREVIEW_SEARCH_RESULTS, searched: true,
              onOpenDirectory: () => {}, onOpenFile: () => {} }} />
            : page === 'Go to folder' ? <FileFinderView
              query="/Users/dev/Dev" busy={false} onQuery={() => {}}
              finder={{ kind: 'goto', suggestions: PREVIEW_COMPLETIONS, onComplete: () => {}, onSubmit: () => {} }} />
            : <FilesScreen
              mode={previewBrowserMode}
              path={page === 'Computer files' ? '/Users/dev/Developer' : '/workspace/super-one/apps/mobile/src'}
              items={page === 'Files' ? PREVIEW_PROJECT_FILES : page === 'Computer files' ? PREVIEW_COMPUTER_FILES : []}
              gitTones={PREVIEW_GIT_TONES}
              onRefresh={() => {}}
              error={page === 'Folder error' ? 'Could not read this folder. Check the desktop connection.' : undefined}
              onOpenDirectory={() => setPage('Empty folder')} onOpenFile={() => {}} />) : null}
          {page === 'Terminal' ? <TerminalScreen webRef={terminal} writable={writable} onClaim={() => { setWritable(true); injectHostMessage(terminal, { kind: 'meta', writableByMe: true }) }} onKey={(data) => { if (writable) injectHostMessage(terminal, { kind: 'append', data }) }} onWebMessage={(raw) => {
            const message = JSON.parse(raw)
            if (message.type === 'terminalInput' && writable) injectHostMessage(terminal, { kind: 'append', data: message.data })
            if (message.type !== 'terminalReady') return
            injectHostMessage(terminal, mobileWebViewTheme(tokens))
            injectHostMessage(terminal, { kind: 'replace', ansi: '$ pwd\r\n/workspace/super-one\r\n$ ', snapshot: { writableByMe: writable } })
          }} /> : null}
        </View>
        </View>
      </View>
    </MobileKeyboardFrame>
    {page === 'Chat' && pending !== 'none' ? <PermissionSheet perm={ordinaryPermission} collapsed={pending === 'collapsed'}
      onCollapse={() => setPending('collapsed')} onAllow={() => setPending('none')} onDeny={() => setPending('none')} /> : null}
    {deviceAnchor ? <WorkspaceDeviceMenu anchor={deviceAnchor} onDismiss={() => setDeviceAnchor(null)}
      buckets={meshBuckets} currentEnvironmentId={meshEnvironment.environmentId}
      currentProject={previewMultiHostBuckets[0].projects[0].project} isGitRepo
      onSelectEnvironmentCheckout={(bucket) => setMeshEnvironmentId(bucket.environmentId)}
      onCloneToEnvironment={(bucket) => setMeshEnvironmentId(bucket.environmentId)}
      onBrowseEnvironmentProjects={(bucket) => { setMeshEnvironmentId(bucket.environmentId); setPage('Project') }} /> : null}
    <WorkspaceDrawer {...previewWorkspace} visible={drawer || page === 'Workspace'} onDismiss={() => { setDrawer(false); if (page === 'Workspace') setPage('Chat') }} deviceName="Preview desktop" deviceStatus="connectedLan" onDisconnect={() => setPage('Devices')} onOpenAppSettings={() => setPage('Settings')} />
  </SafeAreaView>
}
