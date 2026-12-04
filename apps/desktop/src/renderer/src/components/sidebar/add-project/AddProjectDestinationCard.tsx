import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { CloneSource } from '@superone/shared/add-project-flow'
import { githubOwnerAvatarUrl, parseGitHubRepoInput } from '@superone/shared/git-remote'
import { Checkbox } from '@superone/ui/components/ui/checkbox'
import { cn } from '@superone/ui/lib/utils'
import { CloneDestinationLine } from './CloneDestinationLine'

export function AddProjectGithubAvatar({ owner, className }: { owner: string; className?: string }) {
  return (
    <img
      src={githubOwnerAvatarUrl(owner, 80)}
      alt=""
      className={cn('size-4 rounded-sm object-cover', className)}
      loading="lazy"
      referrerPolicy="no-referrer"
    />
  )
}

interface AddProjectDestinationCardProps {
  source: CloneSource
  sourceIcon: ReactNode
  repoInput: string
  remoteUrl: string
  clonePreviewPath: string
  busy: boolean
  cloneProgress: number | null
  destinationStatus: 'available' | 'same-origin-registered' | 'same-origin-unregistered' | 'conflict'
  destinationWarning: string
  shallowClone: boolean
  onShallowCloneChange: (checked: boolean) => void
  canSaveAsDefault: boolean
  saveAsDefault: boolean
  onSaveAsDefaultChange: (checked: boolean) => void
}

export function AddProjectDestinationCard({
  source,
  sourceIcon,
  repoInput,
  remoteUrl,
  clonePreviewPath,
  busy,
  cloneProgress,
  destinationStatus,
  destinationWarning,
  shallowClone,
  onShallowCloneChange,
  canSaveAsDefault,
  saveAsDefault,
  onSaveAsDefaultChange,
}: AddProjectDestinationCardProps) {
  const { t } = useTranslation()
  const ref = source === 'github' ? parseGitHubRepoInput(repoInput) : null
  const displayName = ref ? `${ref.owner}/${ref.repo}` : repoInput

  return (
    <div className="shrink-0 border-b border-border/60 bg-background/55 px-4 py-2.5 dark:bg-muted/20">
      <div className="pb-1.5 text-[11px] font-medium text-muted-foreground">
        {t('sidebar.addProject.repository')}
      </div>
      <div className="flex items-center gap-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/55 bg-background/85 text-muted-foreground dark:border-transparent dark:bg-muted/70">
          {ref ? (
            <AddProjectGithubAvatar owner={ref.owner} className="size-full rounded-md" />
          ) : (
            sourceIcon
          )}
        </span>
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-[13px] font-medium text-foreground">{displayName}</span>
          <span className="truncate font-mono text-[11px] text-muted-foreground">{remoteUrl}</span>
        </div>
      </div>
      {clonePreviewPath && (
        <CloneDestinationLine
          path={clonePreviewPath}
          cloning={busy}
          progress={cloneProgress}
          warning={destinationWarning || undefined}
        />
      )}
      {destinationStatus === 'available' && (
        <div className="mt-2 flex flex-col gap-1.5">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
            <Checkbox
              checked={shallowClone}
              disabled={busy}
              onCheckedChange={(value) => onShallowCloneChange(value === true)}
            />
            <span className="min-w-0 leading-snug">{t('sidebar.addProject.shallowClone')}</span>
          </label>
          {canSaveAsDefault && (
            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <Checkbox
                checked={saveAsDefault}
                disabled={busy}
                onCheckedChange={(value) => onSaveAsDefaultChange(value === true)}
              />
              <span className="min-w-0 leading-snug">
                {t('sidebar.addProject.saveAsDefaultClonePath')}
              </span>
            </label>
          )}
        </div>
      )}
    </div>
  )
}
