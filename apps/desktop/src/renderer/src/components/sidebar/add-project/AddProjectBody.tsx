import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, Folder, Link2, Loader2 } from 'lucide-react'
import { GithubIcon } from '@superone/ui/components/icons/github-icon'
import { parseGitHubRepoInput } from '@superone/shared/git-remote'
import type { AddProjectStep } from '@superone/shared/add-project-flow'
import { AddProjectGithubAvatar } from './AddProjectDestinationCard'
import { AddProjectList, type AddProjectListSection } from './AddProjectList'

function EmptyStatusPanel({
  icon,
  message,
  detail,
}: {
  icon: ReactNode
  message: ReactNode
  detail?: ReactNode
}) {
  return (
    <div className="flex h-full min-h-60 flex-col items-center justify-center gap-2 px-6 text-center">
      <span className="flex size-10 items-center justify-center rounded-full border border-border/60 bg-background text-muted-foreground dark:border-transparent dark:bg-muted/60">
        {icon}
      </span>
      <p className="max-w-md text-sm text-muted-foreground break-words">{message}</p>
      {detail ? <div className="max-w-md font-mono text-xs break-all text-muted-foreground/80">{detail}</div> : null}
    </div>
  )
}

function ResolvedGithubPreview({ query, repoName, remoteUrl }: { query: string; repoName: string; remoteUrl: string }) {
  const ref = parseGitHubRepoInput(query)
  const title = ref ? `${ref.owner}/${ref.repo}` : repoName
  return (
    <div className="flex h-full min-h-60 flex-col items-center justify-center gap-2 px-6 text-center">
      {ref ? (
        <span className="flex size-10 items-center justify-center overflow-hidden rounded-lg border border-border/60 bg-background dark:border-transparent dark:bg-muted/60">
          <AddProjectGithubAvatar owner={ref.owner} className="size-full rounded-lg" />
        </span>
      ) : (
        <span className="flex size-10 items-center justify-center rounded-full border border-border/60 bg-background text-muted-foreground dark:border-transparent dark:bg-muted/60">
          <GithubIcon className="size-4" />
        </span>
      )}
      <span className="text-sm font-medium text-foreground">{title}</span>
      <span className="max-w-md font-mono text-xs break-all text-muted-foreground">{remoteUrl}</span>
    </div>
  )
}

interface AddProjectBodyProps {
  step: AddProjectStep
  query: string
  listSections: AddProjectListSection[]
  selectedIndex: number
  itemCount: number
  onActivate: (index: number) => void
  onHover: (index: number) => void
  repoResolved: { remoteUrl: string; repoName: string } | null
  githubUrlQuery: boolean
  githubLoading: boolean
  githubLoadingMore: boolean
  githubHasMore: boolean
  isGithubMyReposMode: boolean
  githubSearchOwner: string
  githubError: string | null
  githubUnavailable: boolean
  onLoadMoreGithubRepos: () => void
  browseLoading: boolean
  browseError: string | null
}

export function AddProjectBody({
  step,
  query,
  listSections,
  selectedIndex,
  itemCount,
  onActivate,
  onHover,
  repoResolved,
  githubUrlQuery,
  githubLoading,
  githubLoadingMore,
  githubHasMore,
  isGithubMyReposMode,
  githubSearchOwner,
  githubError,
  githubUnavailable,
  onLoadMoreGithubRepos,
  browseLoading,
  browseError,
}: AddProjectBodyProps) {
  const { t } = useTranslation()

  const renderContent = () => {
    if (step.kind === 'repo' && step.source === 'url') {
      if (repoResolved) {
        return (
          <div className="flex h-full min-h-60 flex-col items-center justify-center gap-2 px-6 text-center">
            <span className="flex size-10 items-center justify-center rounded-full border border-border/60 bg-background text-muted-foreground dark:border-transparent dark:bg-muted/60">
              <Link2 className="size-4" />
            </span>
            <span className="text-sm font-medium text-foreground">{repoResolved.repoName}</span>
            <span className="max-w-md font-mono text-xs break-all text-muted-foreground">
              {repoResolved.remoteUrl}
            </span>
          </div>
        )
      }
      return (
        <EmptyStatusPanel
          icon={<Link2 className="size-4" />}
          message={t('sidebar.addProject.repoInvalidUrl')}
        />
      )
    }

    if (step.kind === 'repo' && step.source === 'github') {
      if (repoResolved && githubUrlQuery) {
        return (
          <ResolvedGithubPreview
            query={query}
            repoName={repoResolved.repoName}
            remoteUrl={repoResolved.remoteUrl}
          />
        )
      }
      if (listSections.length > 0) {
        return (
          <>
            <AddProjectList
              sections={listSections}
              selectedIndex={selectedIndex}
              onActivate={onActivate}
              onHover={onHover}
            />
            {githubLoadingMore ? (
              <div className="flex items-center justify-center gap-2 py-2.5 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" />
                {t('common.loading')}
              </div>
            ) : null}
          </>
        )
      }
      if (githubLoading) {
        return (
          <EmptyStatusPanel
            icon={<Loader2 className="size-4 animate-spin" />}
            message={t('common.loading')}
          />
        )
      }
      if (repoResolved) {
        return (
          <ResolvedGithubPreview
            query={query}
            repoName={repoResolved.repoName}
            remoteUrl={repoResolved.remoteUrl}
          />
        )
      }
      if (githubError) {
        return (
          <EmptyStatusPanel
            icon={<AlertCircle className="size-4" />}
            message={githubError}
          />
        )
      }
      if (githubUnavailable) {
        return (
          <EmptyStatusPanel
            icon={<GithubIcon className="size-4" />}
            message={t('sidebar.addProject.githubNeedCli')}
          />
        )
      }
      return (
        <EmptyStatusPanel
          icon={<GithubIcon className="size-4" />}
          message={
            githubSearchOwner || isGithubMyReposMode
              ? t('sidebar.addProject.githubNoRepos')
              : t('sidebar.addProject.repoInvalidGithub')
          }
        />
      )
    }

    if (browseLoading && itemCount === 0) {
      return (
        <EmptyStatusPanel
          icon={<Loader2 className="size-4 animate-spin" />}
          message={t('common.loading')}
        />
      )
    }
    if (listSections.length > 0) {
      return (
        <AddProjectList
          sections={listSections}
          selectedIndex={selectedIndex}
          onActivate={onActivate}
          onHover={onHover}
        />
      )
    }
    if (browseError && itemCount === 0) {
      return (
        <EmptyStatusPanel
          icon={<AlertCircle className="size-4" />}
          message={browseError}
        />
      )
    }
    return (
      <EmptyStatusPanel
        icon={<Folder className="size-4" />}
        message={t('sidebar.addProject.noDirectories')}
      />
    )
  }

  return (
    <div
      className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 py-2 [scrollbar-gutter:stable]"
      onScroll={(e) => {
        if (step.kind !== 'repo' || step.source !== 'github') return
        if (!isGithubMyReposMode || !githubHasMore) return
        const el = e.currentTarget
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 96) {
          onLoadMoreGithubRepos()
        }
      }}
    >
      {renderContent()}
    </div>
  )
}
