import type { HarnessId } from '@superone/shared/agent-types'
import type { BotAvatar, BotState } from '@superone/shared/bot'
import type { NodeLinkPath } from '@superone/shared/environment/node-route'
import type { SettingsTab } from '@/stores/app'

export type GlobalSearchScope = 'all' | 'sessions' | 'files' | 'settings' | 'bots'

export type EnvironmentFilterValue = 'all' | string[]
export type ProjectFilterValue = 'default' | 'current' | 'all' | string[]

export interface GlobalSearchEnvironmentOption {
  connectionId: string
  label: string
  kind: 'local' | 'cli-node' | 'remote-desktop'
  connected: boolean
  /** How a connected remote is reached; picks the sidebar's device icon. */
  path?: NodeLinkPath
}

export interface GlobalSearchProjectOption {
  pathKey: string
  hostPath: string
  name: string
  connectionId: string
  environmentLabel: string
  projectId?: string
  missing?: boolean
}

export interface GlobalSearchOpenOptions {
  scope?: GlobalSearchScope
  environmentId?: 'all' | string | string[]
  projectPath?: 'default' | 'current' | 'all' | string | string[]
  query?: string
}

export type GlobalSearchResultItem =
  | {
      kind: 'setting'
      key: string
      tab: SettingsTab
      sectionId?: string
      title: string
      parentLabel?: string
      description?: string
      iconKey: SettingsIconKey
    }
  | {
      kind: 'session-title'
      key: string
      sessionId: string
      title: string
      folderPath: string
      folderName: string
      connectionId: string
      environmentLabel: string
      environmentKind?: GlobalSearchEnvironmentOption['kind']
      environmentPath?: NodeLinkPath
      provider: HarnessId
      acpAgentId?: string
      lastActiveAt: string
      isPinned?: boolean
      isSettled?: boolean
      tags?: string[]
    }
  | {
      kind: 'session-content'
      key: string
      sessionId: string
      title: string
      folderPath: string
      folderName: string
      connectionId: string
      environmentLabel: string
      provider: HarnessId
      acpAgentId?: string
      messageId: string
      role: 'user' | 'assistant'
      snippet: string
      createdAt: string
      score?: number
    }
  | {
      kind: 'file'
      key: string
      path: string
      name: string
      parentDir: string
      isDirectory: boolean
      matchIndices: number[]
      projectPath: string
      projectName: string
      connectionId: string
      environmentLabel: string
      projectId?: string
    }
  | {
      kind: 'bot'
      key: string
      botId: string
      name: string
      description: string
      avatar?: BotAvatar
      isMain?: boolean
      state?: BotState
    }
  | {
      kind: 'bot-room'
      key: string
      roomId: string
      name: string
      memberNames: string[]
      lastMessagePreview?: string
    }
  | {
      kind: 'bot-message'
      key: string
      targetKind: 'bot' | 'room'
      messageId?: string
      botId?: string
      botName?: string
      botAvatar?: BotAvatar
      botIsMain?: boolean
      botState?: BotState
      sessionId?: string
      projectPath?: string
      roomId?: string
      roomName?: string
      snippet: string
      createdAt: string
      score?: number
    }

export type SettingsIconKey =
  | 'general'
  | 'appearance'
  | 'storage'
  | 'usage'
  | 'providers'
  | 'harnesses'
  | 'bots'
  | 'browser'
  | 'computer-use'
  | 'terminal'
  | 'editor'
  | 'apps'
  | 'remote'
