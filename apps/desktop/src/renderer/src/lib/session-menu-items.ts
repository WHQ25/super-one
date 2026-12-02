import { AppWindow, CircleCheck, Copy, FolderOpen, GitFork, Mail, MailOpen, MessageCirclePlus, MessageSquarePlus, PanelLeft, PanelRight, Pencil, PictureInPicture2, Pin, Settings, Tag, Trash2, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import type { TFunction } from 'i18next'
import type { AgentStatus, SessionForkMode, SessionHistoryEntry } from '@superone/shared/agent-types'
import { acpAgentIdForHarness, isAcpProtocolHarness, isAntigravityAcpAgent, isGrokAcpAgent, resolveLegacyHarnessId } from '@superone/shared/acp-brand'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { providerSessionIdFromResume } from '@superone/shared/environment'
import type { AdaptiveMenuEntry } from '@/lib/native-context-menu'
import type { ResolvedMenuItem } from '@superone/client-kernel'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { enterMiniWindow } from '@/stores/window-mini-mode'

export interface SessionMenuHandlers {
  onRename: () => void
  onPin: () => void
  onFork: (mode: SessionForkMode) => void
  /** Settle or unsettle. The chat header and the sidebar row both pass this. */
  onSettle?: () => void
  /** Sidebar-list affordance. `unread` picks Mark as Read versus Mark as Unread. */
  onMarkRead?: () => void
  onDelete?: () => void
  /** Insert a `@session` mention chip into the active chat composer. */
  onAddToChat?: () => void
  /** Chat-header affordance — opens an ephemeral side chat forked off this session. */
  onNewSideChat?: () => void
  /** Chat-header affordance — float the chat over the activity panel, or dock it back. */
  chatView?: { floating: boolean; side?: 'left' | 'right'; onToggle: () => void }
}

/**
 * Settle is for a session that is not working, and for a parent whose spawn
 * children are idle too. A running turn, a background task, a live voice call,
 * or a spawn child in one of those states hides it. Unsettle stays on a row
 * that is already settled. A missing status has never been opened in this
 * process, so it is idle.
 */
export function canSettleSession(
  status: AgentStatus | undefined,
  opts: { realtimeVoice?: boolean; isSettled?: boolean; childTurnOpen?: boolean } = {},
): boolean {
  if (opts.isSettled) return true
  if (opts.realtimeVoice || opts.childTurnOpen) return false
  return status !== 'streaming' && status !== 'background'
}

export interface SessionMenuOptions {
  /**
   * `open` spawns a separate mini window for the session (sidebar rows, which
   * point at *other* sessions). `convert` turns the window the menu lives in
   * into a mini window for the session it is already showing (chat header).
   */
  miniWindow?: 'open' | 'convert'
  /**
   * Sidebar rows show tags on the hover card, so they pass false. The chat
   * header has no card and keeps the submenu.
   */
  includeTags?: boolean
  /** Whether the sidebar currently shows this session's unread dot. */
  unread?: boolean
  /**
   * Sidebar settle is only offered when this session and its spawn children
   * are idle. Unsettle stays available when the row is already settled.
   * Omitted means allow.
   */
  allowSettle?: boolean
  menuContributions?: readonly ResolvedMenuItem[]
}

export function resolvedMenuItemsToAdaptiveEntries(items: readonly ResolvedMenuItem[]): AdaptiveMenuEntry[] {
  return items.map((entry) => {
    if (entry.submenu && entry.submenu.length > 0) {
      return {
        kind: 'submenu',
        id: entry.id,
        label: entry.label,
        ...(entry.icon ? { icon: entry.icon as AdaptiveMenuEntry & { icon?: never } extends never ? never : any } : {}),
        items: resolvedMenuItemsToAdaptiveEntries(entry.submenu),
      }
    }
    return {
      kind: 'item',
      id: entry.id,
      label: entry.label,
      ...(entry.icon ? { icon: entry.icon as any } : {}),
      ...(entry.disabled ? { disabled: true } : {}),
      ...(entry.destructive ? { destructive: true } : {}),
      onSelect: entry.onSelect,
    }
  })
}

/**
 * Whether this row's harness can clone a conversation the agent still remembers.
 *
 * A row whose harness is unknown (legacy list entries omit `provider`) is treated
 * as forkable: the entry has been offered there for as long as the feature has
 * existed, and hiding it on a missing field would be a silent regression.
 */
export function sessionSupportsFork(session: SessionHistoryEntry): boolean {
  if (!session.provider) return true
  const provider = resolveLegacyHarnessId(session.provider, { acpAgentId: session.acpAgentId })
  if (!provider) return true
  return HARNESS_CAPABILITIES[provider].supportsFork
}

export function providerLabelFor(session: SessionHistoryEntry): string {
  const provider = session.provider
    ? resolveLegacyHarnessId(session.provider, { acpAgentId: session.acpAgentId })
    : null
  if (provider === 'codex') return 'Codex'
  if (isAcpProtocolHarness(provider)) {
    const agent = session.acpAgentId ?? acpAgentIdForHarness(provider)
    if (isGrokAcpAgent(agent)) return 'Grok (ACP)'
    if (isAntigravityAcpAgent(agent)) return 'Antigravity'
    return 'ACP'
  }
  if (provider === 'opencode') return 'OpenCode'
  if (provider === 'cursor') return 'Cursor'
  if (provider === 'dsh') return 'DeepSeek'
  return 'Claude Code'
}

/**
 * Resolve the harness-native session id for clipboard (Claude SDK / Codex thread / …).
 * Local rows carry `providerSessionId`; remote list may omit it until refreshed —
 * fall back to session.get `providerResume` / `providerSessionId` on the node.
 * Falls back to SuperOne `sessionId` only when no harness id is available yet.
 */
export async function resolveSessionIdForCopy(
  session: SessionHistoryEntry,
  folderPath: string,
): Promise<{ id: string; isHarnessId: boolean }> {
  if (session.providerSessionId?.trim()) {
    return { id: session.providerSessionId.trim(), isHarnessId: true }
  }
  const remote = parseRemoteProjectKey(folderPath)
  if (remote && typeof window.environment?.getSession === 'function') {
    try {
      const snap = (await window.environment.getSession(
        remote.connectionId,
        session.sessionId,
      )) as {
        providerSessionId?: string | null
        providerResume?: string | null
      } | null
      const bare =
        (typeof snap?.providerSessionId === 'string' && snap.providerSessionId.trim()
          ? snap.providerSessionId.trim()
          : null) ?? providerSessionIdFromResume(snap?.providerResume)
      if (bare) return { id: bare, isHarnessId: true }
    } catch {
      /* fall through to SuperOne session id */
    }
  }
  return { id: session.sessionId, isHarnessId: false }
}

/**
 * How this chat is shown: floated/docked over the activity panel, or as a mini
 * window. The only entries that make sense before a session has a first message.
 */
export function buildChatFormItems(
  session: Pick<SessionHistoryEntry, 'sessionId' | 'title'>,
  folderPath: string,
  t: TFunction,
  chatView: SessionMenuHandlers['chatView'],
  options: SessionMenuOptions = {},
): AdaptiveMenuEntry[] {
  const miniMode = options.miniWindow ?? 'open'
  return [
    ...(chatView
      ? [{
          kind: 'item' as const,
          id: 'chatView',
          label: t(chatView.floating ? 'sidebar.contextMenu.dockChat' : 'sidebar.contextMenu.floatChat'),
          icon: chatView.floating ? (chatView.side === 'right' ? PanelLeft : PanelRight) : AppWindow,
          onSelect: chatView.onToggle,
        }]
      : []),
    // Mini window is a desktop shell around the same chat store; remote: project keys work via selectProject/switchSession.
    {
      kind: 'item',
      id: 'mini',
      label: t(miniMode === 'convert' ? 'sidebar.contextMenu.convertToMiniWindow' : 'sidebar.contextMenu.openInMiniWindow'),
      icon: PictureInPicture2,
      onSelect: () => {
        if (miniMode === 'convert') {
          enterMiniWindow({ projectPath: folderPath, sessionId: session.sessionId, title: session.title })
        } else {
          void window.app.openSessionWindow(folderPath, session.sessionId, session.title)
        }
      },
    },
  ]
}

export function buildBotDmMenuItems(
  input: {
    sessionId: string
    title: string
    folderPath: string
    homePath?: string
  },
  t: TFunction,
  handlers: {
    onOpenBotSettings: () => void
    chatView: SessionMenuHandlers['chatView']
  },
): AdaptiveMenuEntry[] {
  const targetFolder = input.homePath || input.folderPath
  return [
    {
      kind: 'item',
      id: 'botSettings',
      label: t('activity.launcher.botSettings'),
      icon: Settings,
      onSelect: handlers.onOpenBotSettings,
    },
    { kind: 'separator' },
    ...buildChatFormItems(
      { sessionId: input.sessionId, title: input.title },
      input.folderPath,
      t,
      handlers.chatView,
      { miniWindow: 'convert' },
    ),
    ...(targetFolder
      ? [
          { kind: 'separator' as const },
          {
            kind: 'item' as const,
            id: 'openFolder',
            label: t('sidebar.contextMenu.openFolder'),
            icon: FolderOpen,
            onSelect: () => {
              void window.app.openFolder(targetFolder)
            },
          },
        ]
      : []),
  ]
}

export function buildSessionMenuItems(
  session: SessionHistoryEntry,
  folderPath: string,
  t: TFunction,
  handlers: SessionMenuHandlers,
  options: SessionMenuOptions = {},
): AdaptiveMenuEntry[] {
  const isRemoteHost = folderPath.startsWith('remote:')
  // Host absolute path for clipboard when project is keyed as remote:<conn>:<path>
  const hostPath = isRemoteHost
    ? folderPath.slice(folderPath.indexOf(':', 'remote:'.length) + 1) || folderPath
    : folderPath
  const onSettle = handlers.onSettle
  const showSettle = Boolean(onSettle) && (session.isSettled === true || options.allowSettle !== false)
  const tags = options.includeTags === false ? [] : (session.tags ?? [])
  const tagsSubmenu: AdaptiveMenuEntry[] = options.includeTags === false
    ? []
    : [{
        kind: 'submenu',
        id: 'tags',
        label: t('sidebar.contextMenu.tags'),
        icon: Tag,
        items: tags.length
          ? tags.map((tag) => ({
              kind: 'item' as const,
              id: `tag:${tag}`,
              label: tag,
              onSelect: () => {
                void navigator.clipboard.writeText(tag)
                toast.success(t('sidebar.contextMenu.tagCopiedToast'))
              },
            }))
          : [{
              kind: 'item' as const,
              id: 'tags-empty',
              label: t('sidebar.contextMenu.noTags'),
              disabled: true,
              onSelect: () => undefined,
            }],
      }]

  const items: AdaptiveMenuEntry[] = [
    { kind: 'item', id: 'rename', label: t('sidebar.contextMenu.rename'), icon: Pencil, onSelect: handlers.onRename },
    // A settled session already left the pin strip. Offering pin here would
    // write a flag the list refuses to show.
    ...(session.isSettled
      ? []
      : [{ kind: 'item' as const, id: 'pin', label: session.isPinned ? t('sidebar.contextMenu.unpin') : t('sidebar.contextMenu.pin'), icon: Pin, onSelect: handlers.onPin }]),
    ...(handlers.onMarkRead
      ? [{
          kind: 'item' as const,
          id: 'read',
          label: options.unread ? t('sidebar.contextMenu.markAsRead') : t('sidebar.contextMenu.markAsUnread'),
          icon: options.unread ? MailOpen : Mail,
          onSelect: handlers.onMarkRead,
        }]
      : []),
    ...(showSettle && onSettle
      ? [{ kind: 'item' as const, id: 'settle', label: session.isSettled ? t('sidebar.contextMenu.unsettle') : t('sidebar.contextMenu.settle'), icon: session.isSettled ? Undo2 : CircleCheck, onSelect: onSettle }]
      : []),
    ...tagsSubmenu,
    { kind: 'separator' },
    ...buildChatFormItems(session, folderPath, t, handlers.chatView, options),
    { kind: 'separator' },
  ]

  if (handlers.onAddToChat) {
    items.push({
      kind: 'item',
      id: 'addToChat',
      label: t('sidebar.contextMenu.addToChat'),
      icon: MessageSquarePlus,
      onSelect: handlers.onAddToChat,
    })
  }

  items.push(
    {
      kind: 'item',
      id: 'copyId',
      // Provider / harness session id (Claude SDK, Codex thread, …) — what users paste into CLI tools.
      label: t('sidebar.contextMenu.copySessionId'),
      icon: Copy,
      onSelect: () => {
        const providerLabel = providerLabelFor(session)
        void resolveSessionIdForCopy(session, folderPath).then(({ id, isHarnessId }) => {
          navigator.clipboard.writeText(id)
          toast.success(
            isHarnessId
              ? `${providerLabel} ${t('sidebar.contextMenu.sessionIdCopiedToast')}`
              : `${providerLabel} ${t('sidebar.contextMenu.sessionIdNotReadyToast')}`,
          )
        })
      },
    },
    {
      kind: 'item',
      id: 'copyDir',
      label: t('sidebar.contextMenu.copyWorkingDirectory'),
      icon: Copy,
      onSelect: () => {
        const dir = session.worktreePath ?? hostPath
        navigator.clipboard.writeText(dir)
        toast.success(t('sidebar.contextMenu.workingDirCopiedToast'))
      },
    },
  )

  // Local disk only — remote host paths are not this machine's Finder/Explorer.
  if (!isRemoteHost) {
    items.push({
      kind: 'item',
      id: 'openFolder',
      label: t('sidebar.contextMenu.openFolder'),
      icon: FolderOpen,
      onSelect: () => window.app.showInFolder(session.worktreePath ?? folderPath, ''),
    })
  }

  // Fork to new worktree vs same directory (mode: worktree | local). Label is
  // shared for local and remote — "Same Worktree" avoids implying the
  // controlling desktop host on remote projects.
  //
  // Absent rather than disabled on a harness without `supportsFork`: its adapter
  // hands back a session the agent never saw, so the entry would look like it
  // worked while silently dropping the whole conversation.
  const canFork = sessionSupportsFork(session)
  if (!session.isWorktree && canFork) {
    items.push(
      { kind: 'separator' },
      { kind: 'item', id: 'forkWorktree', label: t('sidebar.contextMenu.forkToWorktree'), icon: GitFork, onSelect: () => handlers.onFork('worktree') },
      {
        kind: 'item',
        id: 'forkLocal',
        label: t('sidebar.contextMenu.forkToSameWorktree'),
        icon: GitFork,
        onSelect: () => handlers.onFork('local'),
      },
    )
  }

  // Side chat is a fork that never touches the session list, so it rides the
  // same capability gate. Only the chat header passes the handler — a sidebar
  // row points at a session that is not on screen to put the panel beside.
  if (handlers.onNewSideChat && canFork) {
    items.push(
      { kind: 'separator' },
      {
        kind: 'item',
        id: 'newSideChat',
        label: t('sidebar.contextMenu.newSideChat'),
        icon: MessageCirclePlus,
        onSelect: handlers.onNewSideChat,
      },
    )
  }

  if (options.menuContributions && options.menuContributions.length > 0) {
    items.push(
      { kind: 'separator' },
      ...resolvedMenuItemsToAdaptiveEntries(options.menuContributions),
    )
  }

  if (handlers.onDelete) {
    items.push(
      { kind: 'separator' },
      { kind: 'item', id: 'delete', label: t('sidebar.contextMenu.delete'), icon: Trash2, destructive: true, onSelect: handlers.onDelete },
    )
  }

  return items
}
