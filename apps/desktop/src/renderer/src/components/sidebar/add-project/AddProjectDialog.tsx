import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowLeft,
  Folder,
  FolderPlus,
  Link2,
  Loader2,
  Search,
  X,
} from 'lucide-react'
import { GithubIcon } from '@superone/ui/components/icons/github-icon'
import { Button } from '@superone/ui/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@superone/ui/components/ui/dialog'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { cn } from '@superone/ui/lib/utils'
import {
  confirmActionKey,
  enterLabelKey,
  stepTitleKey,
  type AddProjectSource,
} from '@superone/shared/add-project-flow'
import { AddProjectBody } from './AddProjectBody'
import { AddProjectDestinationCard } from './AddProjectDestinationCard'
import { AddProjectFooter } from './AddProjectFooter'
import { NativeBrowseControl } from './AddProjectNativeBrowse'
import { useAddProjectDialog } from './use-add-project-dialog'

interface AddProjectDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  connectionId: string
  hostLabel: string
  onOpened: (project: { projectId: string; path: string; name: string }) => void
}

const SOURCE_ICONS: Record<AddProjectSource, ReactNode> = {
  local: <FolderPlus className="size-4" />,
  github: <GithubIcon className="size-4" />,
  url: <Link2 className="size-4" />,
}
const DIRECTORY_ICON = <Folder className="size-3.5" />
const CREATE_DIRECTORY_ICON = <FolderPlus className="size-3.5" />

export function AddProjectDialog({
  open,
  onOpenChange,
  connectionId,
  hostLabel,
  onOpened,
}: AddProjectDialogProps) {
  const { t } = useTranslation()
  const { inputRef, ...flow } = useAddProjectDialog({
    open,
    connectionId,
    onOpenChange,
    onOpened,
    sourceIcons: SOURCE_ICONS,
    directoryIcon: DIRECTORY_ICON,
    createDirectoryIcon: CREATE_DIRECTORY_ICON,
  })
  const { step } = flow
  const imeComposingRef = useRef(false)
  const [caretAtEnd, setCaretAtEnd] = useState(true)
  const [inputScrollLeft, setInputScrollLeft] = useState(0)

  const scrollPathInputToEnd = useCallback(() => {
    const el = inputRef.current
    if (!el) return
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        el.scrollLeft = el.scrollWidth
        setInputScrollLeft(el.scrollLeft)
      })
    })
  }, [inputRef])

  useEffect(() => {
    if (!flow.isPathStep || !caretAtEnd) return
    scrollPathInputToEnd()
  }, [flow.query, flow.pathInlineGhost, flow.isPathStep, caretAtEnd, scrollPathInputToEnd])

  const placeholder = useMemo(() => {
    switch (step.kind) {
      case 'source':
        return t('sidebar.addProject.sources.searchPlaceholder')
      case 'repo':
        return t(
          step.source === 'github'
            ? 'sidebar.addProject.repoPlaceholderGithub'
            : 'sidebar.addProject.repoPlaceholderUrl',
        )
      case 'destination':
        return t('sidebar.addProject.destinationPlaceholder')
      case 'browse':
        return t(
          flow.isLocal
            ? 'sidebar.addProject.pathPlaceholderLocal'
            : 'sidebar.addProject.pathPlaceholderRemote',
        )
    }
  }, [step, flow.isLocal, t])

  const selectedKey = flow.items[flow.selectedIndex]?.key
  const enterHintKey = enterLabelKey(step, selectedKey)
  const enterHint =
    flow.busy && step.kind === 'destination'
      ? t('sidebar.addProject.cloning')
      : enterHintKey
        ? t(enterHintKey)
        : null
  const confirmHintKey =
    step.kind === 'destination' && flow.destinationStatus === 'same-origin-unregistered'
      ? 'sidebar.addProject.actions.add'
      : step.kind === 'destination' && flow.destinationStatus === 'same-origin-registered'
        ? null
        : confirmActionKey(step, Boolean(flow.willCreatePath))
  const confirmLabel = confirmHintKey ? t(confirmHintKey) : ''

  const { pickNativeFolder } = flow
  const listSections = useMemo(() => {
    if (!flow.isPathStep || !flow.isLocal) return flow.listSections
    const browseWith = t('sidebar.addProject.browseWith')
    const browseAria =
      window.app?.platform === 'win32'
        ? t('sidebar.addProject.browseWithExplorer')
        : t('sidebar.addProject.browseWithFinder')
    return flow.listSections.map((section) =>
      section.key === 'directories'
        ? {
            ...section,
            headerAction: (
              <NativeBrowseControl
                label={browseWith}
                ariaLabel={browseAria}
                disabled={flow.busy}
                onClick={() => void pickNativeFolder()}
              />
            ),
          }
        : section,
    )
  }, [flow.isPathStep, flow.isLocal, flow.listSections, flow.busy, pickNativeFolder, t])

  const canClose = !flow.busy || flow.canRunInBackground

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && flow.canRunInBackground) {
          flow.runInBackground()
          return
        }
        if (!flow.busy) onOpenChange(next)
      }}
    >
      <DialogContent
        className="top-[12%] flex h-[min(540px,74vh)] w-[min(680px,calc(100vw-2rem))] max-w-[min(680px,calc(100vw-2rem))] translate-y-0 flex-col gap-0 overflow-hidden rounded-xl border border-border/75 bg-popover p-0 shadow-[0_24px_60px_-14px_rgba(0,0,0,0.16),0_4px_16px_-4px_rgba(0,0,0,0.06)] sm:max-w-[680px] dark:border-border/80 dark:shadow-2xl"
        showCloseButton={canClose}
      >
        <DialogHeader className="shrink-0 space-y-0 px-4 pt-3.5 pb-1 pr-12">
          <DialogTitle className="flex items-center gap-2 text-sm font-medium">
            <span className="flex size-4 shrink-0 items-center justify-center">
              <FolderPlus className="size-4 text-muted-foreground" aria-hidden />
            </span>
            {t(
              (step.kind === 'destination' && flow.destinationStatus !== 'available') ||
                (step.kind === 'browse' && flow.browseProjectExists)
                ? 'sidebar.addProject.stepTitle.source'
                : stepTitleKey(step),
            )}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t('sidebar.addProject.description', { host: hostLabel })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border/60 px-4">
          {step.kind === 'repo' || step.kind === 'destination' ? (
            <IconButton
              size="sm"
              variant="ghost"
              tabIndex={-1}
              disabled={flow.busy}
              className="size-4 [&_svg:not([class*='size-'])]:size-4"
              onMouseDown={(e) => e.preventDefault()}
              onClick={flow.goBack}
            >
              <ArrowLeft />
            </IconButton>
          ) : (
            <Search className="size-4 shrink-0 text-muted-foreground/70" aria-hidden />
          )}

          <div className="relative min-w-0 flex-1 overflow-hidden">
            {flow.isPathStep && flow.pathInlineGhost && caretAtEnd ? (
              <div
                aria-hidden
                className="pointer-events-none absolute inset-y-0 left-0 flex items-center font-mono text-[15px] whitespace-nowrap"
                style={{ transform: `translateX(-${inputScrollLeft}px)` }}
              >
                <span className="whitespace-pre text-foreground">{flow.query}</span>
                <span className="h-4 w-px shrink-0 self-center bg-foreground" />
                <span
                  data-testid="path-inline-ghost"
                  className="whitespace-pre text-muted-foreground/40"
                >
                  {flow.pathInlineGhost.text}
                </span>
              </div>
            ) : null}
            <input
              ref={inputRef}
              value={flow.query}
              onChange={(e) => {
                flow.setQuery(e.target.value)
                const el = e.target
                setCaretAtEnd(el.selectionStart === el.value.length)
              }}
              onScroll={(e) => {
                setInputScrollLeft(e.currentTarget.scrollLeft)
              }}
              onPaste={flow.notePastedInput}
              placeholder={placeholder}
              disabled={flow.busy}
              spellCheck={false}
              autoComplete="off"
              className={cn(
                'relative h-12 w-full min-w-0 bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-foreground/60 disabled:opacity-60',
                step.kind !== 'source' && 'font-mono',
                flow.isPathStep &&
                  flow.pathInlineGhost &&
                  caretAtEnd &&
                  'text-transparent caret-transparent',
              )}
              onSelect={(e) => {
                const el = e.currentTarget
                setCaretAtEnd(el.selectionStart === el.value.length)
              }}
              onClick={(e) => {
                const el = e.currentTarget
                setCaretAtEnd(el.selectionStart === el.value.length)
              }}
              onKeyUp={(e) => {
                const el = e.currentTarget
                setCaretAtEnd(el.selectionStart === el.value.length)
              }}
              onCompositionStart={() => {
                imeComposingRef.current = true
              }}
              onCompositionEnd={() => {
                requestAnimationFrame(() => {
                  imeComposingRef.current = false
                })
              }}
              onKeyDown={(e) => {
                if (
                  imeComposingRef.current ||
                  e.nativeEvent.isComposing ||
                  e.keyCode === 229
                ) {
                  return
                }

                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  flow.moveSelection(1)
                  return
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  flow.moveSelection(-1)
                  return
                }
                if (e.key === 'Tab' && flow.isPathStep) {
                  e.preventDefault()
                  flow.completePath()
                  return
                }
                if (e.key === 'Enter') {
                  e.preventDefault()
                  if (e.shiftKey && flow.isPathStep) {
                    if (!flow.busy && flow.canSubmit) flow.commitCurrentPath()
                    return
                  }
                  if (flow.canSubmit) flow.submit()
                  return
                }
                if (e.key === 'Backspace' && flow.query === '' && step.kind !== 'source') {
                  e.preventDefault()
                  flow.goBack()
                }
              }}
            />
          </div>

          {flow.query && !flow.busy && (
            <IconButton
              size="sm"
              tabIndex={-1}
              aria-label={t('sidebar.addProject.clear')}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => flow.setQuery('')}
            >
              <X />
            </IconButton>
          )}

          {flow.isPathStep && (
            flow.canRunInBackground ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 shrink-0 gap-1.5 rounded-md px-2.5 text-xs"
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={flow.runInBackground}
              >
                <Loader2 className="size-3.5 animate-spin" />
                <span>{t('sidebar.addProject.runInBackground')}</span>
              </Button>
            ) : (step.kind === 'destination' && flow.destinationStatus === 'same-origin-registered') ||
              (step.kind === 'browse' && flow.browseProjectExists) ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 shrink-0 rounded-md px-2.5 text-xs"
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onOpenChange(false)}
              >
                {t('common.cancel')}
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                className="h-7 shrink-0 gap-1.5 rounded-md px-2.5 text-xs"
                tabIndex={-1}
                disabled={flow.busy || !flow.canSubmit}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => flow.commitCurrentPath()}
              >
                {flow.busy ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <>
                    <span className="capitalize">{confirmLabel}</span>
                    <span className="rounded bg-primary-foreground/20 px-1 py-px text-[10px] font-medium leading-none">
                      ⇧↵
                    </span>
                  </>
                )}
              </Button>
            )
          )}

          {!flow.isPathStep && flow.busy ? (
            <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
          ) : null}
        </div>

        {step.kind === 'destination' && (
          <AddProjectDestinationCard
            source={step.source}
            sourceIcon={SOURCE_ICONS[step.source]}
            repoInput={step.repoInput}
            remoteUrl={step.remoteUrl}
            clonePreviewPath={flow.clonePreviewPath}
            busy={flow.busy}
            cloneProgress={flow.cloneProgress}
            destinationStatus={flow.destinationStatus}
            destinationWarning={flow.destinationWarning}
            shallowClone={flow.shallowClone}
            onShallowCloneChange={flow.setShallowClone}
            canSaveAsDefault={flow.canSaveAsDefault}
            saveAsDefault={flow.saveAsDefault}
            onSaveAsDefaultChange={flow.setSaveAsDefault}
          />
        )}

        {step.kind === 'browse' && flow.browseProjectExists && (
          <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 bg-amber-500/8 px-4 py-2 text-xs text-amber-600 dark:text-amber-400">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
            <span>{t('sidebar.addProject.destinationProjectExists')}</span>
          </div>
        )}

        <AddProjectBody
          step={step}
          query={flow.query}
          listSections={listSections}
          selectedIndex={flow.selectedIndex}
          itemCount={flow.itemCount}
          onActivate={flow.activateItem}
          onHover={flow.setSelectedIndex}
          repoResolved={flow.repoResolved}
          githubUrlQuery={flow.githubUrlQuery}
          githubLoading={flow.githubLoading}
          githubLoadingMore={flow.githubLoadingMore}
          githubHasMore={flow.githubHasMore}
          isGithubMyReposMode={flow.isGithubMyReposMode}
          githubSearchOwner={flow.githubSearchOwner}
          githubError={flow.githubError}
          githubUnavailable={flow.githubUnavailable}
          onLoadMoreGithubRepos={flow.loadMoreGithubRepos}
          browseLoading={flow.browseLoading}
          browseError={flow.browseError}
        />

        {flow.submitError && (
          <div className="shrink-0 border-t border-border/60 bg-destructive/5 px-4 py-2 text-xs break-words text-destructive">
            {flow.submitError}
          </div>
        )}

        <AddProjectFooter
          isPathStep={flow.isPathStep}
          enterHint={enterHint}
          itemCount={flow.itemCount}
          selectedIndex={flow.selectedIndex}
          showBackHint={step.kind === 'repo' || step.kind === 'destination'}
          confirmHintKey={confirmHintKey}
          canClose={canClose}
        />
      </DialogContent>
    </Dialog>
  )
}
