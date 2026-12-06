import { WorkspaceButton } from '../ui/workspace-button'
import { ArrowLeft, Bot, Folder, FolderPlus, MessageSquare, MonitorSmartphone, MoreHorizontal, X } from 'lucide-react-native'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { Text } from '../ui/text'
import { AnimatedSessionTitle } from '../ui/animated-session-title'
import type { HarnessId, SessionForkMode } from '@superone/shared/agent-types'
import { useMobileStyles, useMobileTheme } from '../theme/context'
import { IconButton } from '../ui'
import { AnchoredMenu, useMenuAnchor } from '../ui/anchored-menu'
import { SessionMetaRow, type MenuAnchor, type SessionMetaEnvironment } from '../ui/session-meta-row'
import type { DeviceStatus, ReconnectInfo } from '../device-status'
import type { SessionGitView } from '../session-git-status'
import type { MobileRoute } from './mobile-navigator'
import { TerminalMenuBody } from '../ui/terminal-menu'
import { FilesMenuBody } from '../ui/files-menu'
import { SessionMenuBody } from '../ui/session-menu'
import type { TerminalTabUi } from '../terminal-runtime'

const CONFIRM_SLOT_WIDTH = 76

export function showsMobileHeader(route: MobileRoute): boolean {
  return route !== 'pair' && route !== 'session-search'
}

export function mobileHeaderTitle(
  route: MobileRoute,
  projectName: string | undefined,
  sessionTitle: string,
  terminalTitle: string,
  translate: (source: string) => string = (source) => source,
): string {
  if (route === 'chat') return sessionTitle === 'New session' ? translate(sessionTitle) : sessionTitle
  if (route === 'terminal') return terminalTitle
  if (route === 'worktree') return translate('Worktree')
  if (route === 'branch') return translate('Branch')
  if (route === 'workspace-device') return translate('Workspace')
  if (route === 'add-dir') return translate('Additional folders')
  if (route === 'project-picker') return translate('Projects')
  if (route === 'add-project') return translate('Add project')
  if (route === 'settings') return translate('Settings')
  if (route === 'collab-request') return translate('Collaboration request')
  if (route === 'files') return projectName ?? translate('Files')
  return 'SuperOne'
}

export function MobileHeader(props: {
  route: MobileRoute
  pendingCount?: number
  title: string
  subtitle?: string
  provider: HarnessId
  hasSession?: boolean
  sessionId?: string | null
  deviceStatus: DeviceStatus
  reconnect?: ReconnectInfo | null
  sidebarVisible?: boolean
  git?: SessionGitView | null
  onOpenBranch?: () => void
  environment?: SessionMetaEnvironment | null
  multiHostVisible?: boolean
  onPressWorkspaceIndicator?: (anchor?: MenuAnchor | null) => void
  /** Before the first message: the device the new session will run on, and the menu that changes it. */
  newSessionDevice?: { environment: SessionMetaEnvironment; onPress: (anchor?: MenuAnchor | null) => void } | null
  onBack: () => void
  onSwitchSession: () => void
  onOpenTerminal: () => void
  onOpenFiles: () => void
  onFork?: (mode: SessionForkMode) => void
  conversationView?: 'realtime' | 'thread'
  onToggleConversationView?: () => void
  onOpenFilesRoot?: () => void
  files?: {
    kind: 'project' | 'computer'
    finderOpen: boolean
    onToggleFinder: () => void
    onUploadFile: () => void
    onNewFolder: () => void
  }
  onAddProject?: () => void
  launchCount?: number
  terminal?: {
    tabs: TerminalTabUi[]
    activeId: string
    onSelect: (terminalId: string) => void
    onCreate: () => void
    onClose: (terminalId: string) => void
  }
  mcpApp?: McpAppHeaderProps
  onConfirm?: () => void
  confirmLabel?: string
  confirmDisabled?: boolean
}) {
  const styles = useMobileStyles()
  const { tokens } = useMobileTheme()
  const menu = useMenuAnchor()
  const chat = props.route === 'chat'
  const files = props.route === 'files' ? props.files : undefined
  const terminal = props.route === 'terminal' ? props.terminal : undefined
  const showMeta = Boolean(chat && props.hasSession)
  if (!showsMobileHeader(props.route)) return null
  if (chat && props.mcpApp) return <McpAppHeader {...props.mcpApp} />
  return (
    <View style={chat ? [styles.top, styles.topBorderless] : styles.top}>
      <View style={props.onConfirm ? { minWidth: CONFIRM_SLOT_WIDTH, alignItems: 'flex-start' } : undefined}>
        {chat
          ? props.sidebarVisible ? <View style={styles.headerTrailingSpacer} />
            : <WorkspaceButton pendingCount={props.pendingCount} onPress={props.onSwitchSession} />
          : <IconButton icon={ArrowLeft} label="Back" onPress={props.onBack} />}
      </View>
      <View style={styles.headerTitleGroup}>
        {props.route === 'files' ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Go to ${props.title}`}
            onPress={props.onOpenFilesRoot}
            style={({ pressed }) => [styles.headerTitleRow, { gap: 6, opacity: pressed ? 0.6 : 1 }]}
          >
            {files?.kind === 'computer'
              ? <MonitorSmartphone size={15} color={tokens.colors.mutedForeground} />
              : <Folder size={15} color={tokens.colors.mutedForeground} />}
            <Text numberOfLines={1} style={styles.title}>{props.title}</Text>
          </Pressable>
        ) : (
          <View style={styles.headerTitleRow}>
            {chat && props.hasSession
              ? <AnimatedSessionTitle key={props.sessionId} title={props.title} style={[styles.title, { fontSize: 15, textAlign: 'center' }]} />
              : <Text numberOfLines={1} style={styles.title}>{props.title}</Text>}
          </View>
        )}
        {showMeta ? (
          <SessionMetaRow
            git={props.git}
            onOpenBranch={props.onOpenBranch}
            environment={props.environment}
            multiHostVisible={props.multiHostVisible}
            onPressWorkspaceIndicator={props.onPressWorkspaceIndicator}
          />
        ) : chat && props.newSessionDevice ? (
          <SessionMetaRow
            environment={props.newSessionDevice.environment}
            multiHostVisible
            onPressWorkspaceIndicator={props.newSessionDevice.onPress}
          />
        ) : null}
      </View>
      {props.onConfirm ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.confirmLabel ?? 'Confirm'}
          accessibilityState={{ disabled: props.confirmDisabled }}
          disabled={props.confirmDisabled}
          onPress={props.onConfirm}
          style={({ pressed }) => ({
            minWidth: CONFIRM_SLOT_WIDTH,
            minHeight: 44,
            paddingHorizontal: 8,
            alignItems: 'flex-end',
            justifyContent: 'center',
            opacity: props.confirmDisabled ? 0.35 : pressed ? 0.6 : 1,
          })}
        >
          <Text style={{ fontSize: 16, fontWeight: '600', color: tokens.colors.primary }}>
            {props.confirmLabel ?? 'Confirm'}
          </Text>
        </Pressable>
      ) : props.onAddProject ? (
        <IconButton icon={FolderPlus} label="Add project" onPress={props.onAddProject} />
      ) : props.launchCount != null ? (
        <View
          accessible
          accessibilityLabel={`${props.launchCount} requested launch${props.launchCount === 1 ? '' : 'es'}`}
          style={[styles.headerTrailingSpacer, { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4 }]}
        >
          <Bot size={16} color={tokens.colors.mutedForeground} />
          <Text style={{ fontSize: 13, color: tokens.colors.mutedForeground, fontVariant: ['tabular-nums'] }}>{props.launchCount}</Text>
        </View>
      ) : chat ? (
        <IconButton buttonRef={menu.ref} icon={MoreHorizontal} label="Session actions" onPress={menu.open} />
      ) : terminal ? (
        <IconButton buttonRef={menu.ref} icon={MoreHorizontal} label="Terminal actions" onPress={menu.open} />
      ) : files ? (
        files.finderOpen ? (
          <IconButton
            icon={X}
            label={files.kind === 'computer' ? 'Close go to folder' : 'Close search'}
            onPress={files.onToggleFinder}
          />
        ) : (
          <IconButton buttonRef={menu.ref} icon={MoreHorizontal} label="File actions" onPress={menu.open} />
        )
      ) : (
        <View style={styles.headerTrailingSpacer} />
      )}
      <AnchoredMenu anchor={menu.anchor} title={files ? 'Files' : terminal ? 'Terminal' : 'Session'} onDismiss={menu.close} width={260}>
        {files ? (
          <FilesMenuBody
            kind={files.kind}
            onSearch={() => { menu.close(); files.onToggleFinder() }}
            onUploadFile={() => { menu.close(); files.onUploadFile() }}
            onNewFolder={() => { menu.close(); files.onNewFolder() }}
          />
        ) : terminal ? (
          <TerminalMenuBody
            tabs={terminal.tabs}
            activeId={terminal.activeId}
            onSelect={(terminalId) => { menu.close(); terminal.onSelect(terminalId) }}
            onCreate={() => { menu.close(); terminal.onCreate() }}
            onClose={terminal.onClose}
          />
        ) : (
          <SessionMenuBody
            conversationView={props.conversationView}
            onToggleConversationView={props.onToggleConversationView ? () => { menu.close(); props.onToggleConversationView?.() } : undefined}
            onOpenTerminal={() => { menu.close(); props.onOpenTerminal() }}
            onOpenFiles={() => { menu.close(); props.onOpenFiles() }}
            onFork={props.onFork ? (mode) => { menu.close(); props.onFork?.(mode) } : undefined}
          />
        )}
      </AnchoredMenu>
    </View>
  )
}

export interface McpAppHeaderProps {
  title: string
  composerOpen: boolean
  streaming: boolean
  unread: boolean
  onExit: () => void
  onToggleComposer: () => void
}

function McpAppHeader(props: McpAppHeaderProps) {
  const styles = useMobileStyles()
  const { tokens } = useMobileTheme()
  const label = props.composerOpen ? 'Hide composer'
    : props.streaming ? 'Show composer, agent is working'
      : props.unread ? 'Show composer, new reply' : 'Show composer'
  return (
    <View testID="mcp-app-header" style={[styles.top, styles.topBorderless]}>
      <IconButton icon={ArrowLeft} label="Exit full screen" onPress={props.onExit} />
      <View style={styles.headerTitleGroup}>
        <View style={styles.headerTitleRow}>
          <Text numberOfLines={1} style={styles.title}>{props.title}</Text>
        </View>
      </View>
      <View style={{ overflow: 'visible' }}>
        <IconButton icon={MessageSquare} label={label} active={props.composerOpen} onPress={props.onToggleComposer} />
        {props.streaming && !props.composerOpen ? (
          <ActivityIndicator
            testID="mcp-app-header-running"
            size="small"
            color={tokens.colors.mutedForeground}
            pointerEvents="none"
            style={{ position: 'absolute', right: 2, top: 2, transform: [{ scale: 0.6 }] }}
          />
        ) : props.unread && !props.composerOpen ? (
          <View
            testID="mcp-app-header-unread"
            pointerEvents="none"
            accessible={false}
            style={{
              position: 'absolute',
              right: 10,
              top: 10,
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: tokens.colors.error,
            }}
          />
        ) : null}
      </View>
    </View>
  )
}
