import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, Brain, ChevronRight, Code2, Folder, FolderGit2, FolderOpen, FolderTree, Globe, RefreshCw, Sparkles, Waypoints } from 'lucide-react'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { ScrollArea } from '@superone/ui/components/ui/scroll-area'
import { cn } from '@superone/ui/lib/utils'
import { BOT_PIPELINE_EVENT_TYPES, type BotBehaviorRunLog } from '@superone/shared/bot-program'
import { openFileTab } from '@/lib/activity/activity-panel-api'
import { useBotFileTreePref } from '@/stores/bot-file-tree-pref'
import { FileChipIcon } from '../chat/FileChipIcon'

interface TreeFileEntry {
  name: string
  path: string
  isDirectory: boolean
}

interface FriendlySection {
  id: string
  title: string
  icon: ReactNode
  emptyText: string
  items: FriendlyNode[]
}

interface FriendlyNode {
  path: string
  absPath: string
  label: string
  isDirectory: boolean
  status?: BotBehaviorRunLog['status']
  isBehavior?: boolean
  disabled?: boolean
  children?: FriendlyNode[]
}

function joinAbs(root: string, rel: string): string {
  const sep = root.includes('\\') ? '\\' : '/'
  return `${root.replace(/[\\/]+$/, '')}${sep}${rel.replace(/[\\/]+/g, sep)}`
}

async function safeListDir(root: string, rel: string): Promise<TreeFileEntry[]> {
  try {
    const entries = await window.app.listDir(root, rel)
    return Array.isArray(entries) ? entries : []
  } catch {
    return []
  }
}

async function readRecursive(
  root: string,
  rel: string,
  options: {
    depth: number
    ignoreNames?: Set<string>
  },
): Promise<FriendlyNode[]> {
  if (options.depth <= 0) return []
  const entries = await safeListDir(root, rel)
  const visible = entries
    .filter((entry) => !entry.name.startsWith('.') && !options.ignoreNames?.has(entry.name))
    .sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name))
  const out: FriendlyNode[] = []
  for (const entry of visible) {
    const node: FriendlyNode = {
      path: entry.path,
      absPath: joinAbs(root, entry.path),
      label: entry.name,
      isDirectory: entry.isDirectory,
    }
    if (entry.isDirectory) {
      node.children = await readRecursive(root, entry.path, {
        depth: options.depth - 1,
        ignoreNames: options.ignoreNames,
      })
    }
    out.push(node)
  }
  return out
}

function statusDotClass(status: BotBehaviorRunLog['status'] | undefined, disabled?: boolean): string {
  if (disabled) return 'bg-muted-foreground/35'
  if (status === 'failed') return 'bg-destructive'
  if (status === 'completed' || status === 'stopped') return 'bg-emerald-500'
  return 'bg-muted-foreground/50'
}

function FriendlyNodeRow({
  node,
  depth,
  openDirs,
  onToggleDir,
}: {
  node: FriendlyNode
  depth: number
  openDirs: Set<string>
  onToggleDir: (path: string) => void
}) {
  const isOpen = openDirs.has(node.path)
  if (node.isDirectory) {
    return (
      <div>
        <button
          type="button"
          onClick={() => onToggleDir(node.path)}
          style={{ paddingLeft: `${depth * 12 + 8}px` }}
          className="flex w-full min-w-0 cursor-pointer items-center gap-1 rounded-sm py-1 pr-2 text-left text-xs text-sidebar-foreground/85 transition-colors hover:bg-sidebar-accent"
        >
          <ChevronRight className={cn('size-3 shrink-0 text-sidebar-foreground/50 transition-transform', isOpen && 'rotate-90')} />
          {isOpen
            ? <FolderOpen className="size-3.5 shrink-0 text-sidebar-foreground/60" />
            : <Folder className="size-3.5 shrink-0 text-sidebar-foreground/60" />}
          <span className="min-w-0 flex-1 truncate">{node.label}</span>
        </button>
        {isOpen && node.children?.map((child) => (
          <FriendlyNodeRow key={child.path} node={child} depth={depth + 1} openDirs={openDirs} onToggleDir={onToggleDir} />
        ))}
      </div>
    )
  }
  return (
    <button
      type="button"
      title={node.path}
      onClick={() => openFileTab(node.absPath)}
      style={{ paddingLeft: `${depth * 12 + 24}px` }}
      className={cn(
        'flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm py-1 pr-2 text-left text-xs text-sidebar-foreground/90 transition-colors hover:bg-sidebar-accent',
        node.disabled && 'opacity-55',
      )}
    >
      {node.isBehavior ? (
        <span className={cn('size-1.5 shrink-0 rounded-full', statusDotClass(node.status, node.disabled))} />
      ) : (
        <FileChipIcon name={node.label} filePath={node.absPath} size={14} />
      )}
      <span className="min-w-0 flex-1 truncate">{node.label}</span>
    </button>
  )
}

export function BotFriendlyFileTree({
  botId,
  botName,
  fileRoot,
}: {
  botId: string
  botName: string
  fileRoot: string
}) {
  const { t } = useTranslation()
  const setShowBotRawFiles = useBotFileTreePref((s) => s.setShowBotRawFiles)
  const [sections, setSections] = useState<FriendlySection[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [openSections, setOpenSections] = useState<Set<string>>(() => new Set(['profile', 'shared', 'memory', 'behaviors', 'actions', 'skills']))
  const [openDirs, setOpenDirs] = useState<Set<string>>(() => new Set())

  const load = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true)
    else setLoading(true)
    try {
      const [rootEntries, botFiles, behaviorsView, memoryItems, skillItems, projectItems] = await Promise.all([
        safeListDir(fileRoot, ''),
        window.app.bots?.files?.(botId).catch(() => null) ?? Promise.resolve(null),
        window.app.bots?.behaviors?.(botId).catch(() => null) ?? Promise.resolve(null),
        readRecursive(fileRoot, 'memory', { depth: 4, ignoreNames: new Set(['index.md']) }),
        readRecursive(fileRoot, '.agents/skills', { depth: 3 }),
        safeListDir(fileRoot, 'projects').then((list) =>
          list
            .filter((entry) => entry.isDirectory && !entry.name.startsWith('.'))
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((entry): FriendlyNode => ({
              path: entry.path,
              absPath: joinAbs(fileRoot, entry.path),
              label: entry.name,
              isDirectory: true,
              children: [],
            })),
        ),
      ])

      const profileItems: FriendlyNode[] = rootEntries
        .filter((entry) => !entry.isDirectory && entry.name === 'SOUL.md')
        .map((entry) => ({
          path: entry.path,
          absPath: joinAbs(fileRoot, entry.path),
          label: entry.name,
          isDirectory: false,
        }))
      const sharedItems: FriendlyNode[] = []
      if (botFiles?.userPath) {
        sharedItems.push({
          path: botFiles.userPath,
          absPath: botFiles.userPath,
          label: botFiles.userPath.split(/[\\/]/).pop() || 'USER.md',
          isDirectory: false,
        })
      }
      if (botFiles?.machinePath) {
        sharedItems.push({
          path: botFiles.machinePath,
          absPath: botFiles.machinePath,
          label: botFiles.machinePath.split(/[\\/]/).pop() || 'MACHINE.md',
          isDirectory: false,
        })
      }

      const behaviorItems: FriendlyNode[] = []
      if (behaviorsView) {
        behaviorItems.push({
          path: 'behaviors/pipeline.json',
          absPath: behaviorsView.pipelinePath,
          label: 'pipeline.json',
          isDirectory: false,
        })
        for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
          const eventBehaviors = behaviorsView.behaviors.filter((item) => item.eventType === eventType)
          if (eventBehaviors.length === 0) continue
          behaviorItems.push({
            path: `behaviors:${eventType}`,
            absPath: behaviorsView.behaviorsDir,
            label: eventType,
            isDirectory: true,
            children: eventBehaviors.map((item) => ({
              path: `behaviors/${item.file}`,
              absPath: item.absPath,
              label: item.name || item.id,
              isDirectory: false,
              isBehavior: true,
              status: item.lastStatus,
              disabled: !item.enabled,
            })),
          })
        }
      }

      const actionItems: FriendlyNode[] = behaviorsView
        ? behaviorsView.actions.map((item) => ({
            path: `actions/${item.file}`,
            absPath: item.absPath,
            label: item.file,
            isDirectory: false,
          }))
        : []

      const next: FriendlySection[] = [
        ...(sharedItems.length > 0
          ? [{
              id: 'shared',
              title: t('bots.filesTree.shared'),
              icon: <Globe className="size-4 text-sidebar-foreground/65" />,
              emptyText: '',
              items: sharedItems,
            }]
          : []),
        {
          id: 'profile',
          title: t('bots.filesTree.profile'),
          icon: <Bot className="size-4 text-sidebar-foreground/65" />,
          emptyText: t('bots.filesTree.emptyProfile'),
          items: profileItems,
        },
        {
          id: 'memory',
          title: t('bots.filesTree.memory'),
          icon: <Brain className="size-4 text-sidebar-foreground/65" />,
          emptyText: t('bots.filesTree.emptyMemory'),
          items: memoryItems,
        },
        {
          id: 'behaviors',
          title: t('bots.filesTree.behaviors'),
          icon: <Waypoints className="size-4 text-sidebar-foreground/65" />,
          emptyText: t('bots.filesTree.emptyBehaviors'),
          items: behaviorItems,
        },
        {
          id: 'actions',
          title: t('bots.filesTree.actions'),
          icon: <Code2 className="size-4 text-sidebar-foreground/65" />,
          emptyText: t('bots.filesTree.emptyActions'),
          items: actionItems,
        },
        {
          id: 'skills',
          title: t('bots.filesTree.skills'),
          icon: <Sparkles className="size-4 text-sidebar-foreground/65" />,
          emptyText: t('bots.filesTree.emptySkills'),
          items: skillItems,
        },
      ]
      if (projectItems.length > 0) {
        next.push({
          id: 'projects',
          title: t('bots.filesTree.projects'),
          icon: <FolderGit2 className="size-4 text-sidebar-foreground/65" />,
          emptyText: '',
          items: projectItems,
        })
      }
      setSections(next)
      setOpenDirs((prev) => {
        if (prev.size > 0) return prev
        return new Set(['behaviors:message', 'behaviors:session_settled'])
      })
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [botId, fileRoot, t])

  useEffect(() => {
    let cancelled = false
    void Promise.resolve().then(() => { if (!cancelled) void load(false) })
    return () => { cancelled = true }
  }, [load])

  const toggleSection = (id: string) => {
    setOpenSections((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleDir = (path: string) => {
    setOpenDirs((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  return (
    <div className="flex h-full flex-col" data-bot-friendly-file-tree="">
      <div className="flex items-center gap-1 px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate text-md font-medium text-sidebar-foreground/70">
          {t('bots.sidebar.workspaceTitle', { name: botName })}
        </span>
        <IconButton
          size="sm"
          tooltip={t('bots.filesTree.showRaw')}
          aria-label={t('bots.filesTree.showRaw')}
          data-bot-file-tree-toggle-raw=""
          onClick={() => setShowBotRawFiles(true)}
        >
          <FolderTree className="size-3.5" />
        </IconButton>
        <IconButton
          size="sm"
          tooltip={t('common.refresh')}
          aria-label={t('common.refresh')}
          onClick={() => void load(true)}
        >
          <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
        </IconButton>
      </div>
      <ScrollArea className="min-h-0 flex-1 px-1.5 pb-3">
        {loading ? (
          <p className="px-2 py-3 text-xs text-sidebar-foreground/50">{t('common.loading')}</p>
        ) : (
          <div className="space-y-1.5">
            {sections.map((section) => {
              const isOpen = openSections.has(section.id)
              return (
                <section key={section.id} data-bot-file-section={section.id}>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggleSection(section.id)}
                    className="group/section flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm font-medium text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
                  >
                    <span className="relative flex size-4 shrink-0 items-center justify-center">
                      <span className="transition-opacity group-hover/section:opacity-0">
                        {section.icon}
                      </span>
                      <ChevronRight
                        className={cn(
                          'absolute size-4 text-sidebar-foreground/75 opacity-0 transition-[opacity,transform] group-hover/section:opacity-100',
                          isOpen && 'rotate-90',
                        )}
                      />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{section.title}</span>
                  </button>
                  {isOpen && (
                    <div className="mt-0.5 space-y-0.5">
                      {section.items.length > 0 ? (
                        section.items.map((node) => (
                          <FriendlyNodeRow
                            key={node.path}
                            node={node}
                            depth={0}
                            openDirs={openDirs}
                            onToggleDir={toggleDir}
                          />
                        ))
                      ) : (
                        <p className="py-1 pl-7 pr-2 text-xs text-sidebar-foreground/45">{section.emptyText}</p>
                      )}
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        )}
      </ScrollArea>
    </div>
  )
}
