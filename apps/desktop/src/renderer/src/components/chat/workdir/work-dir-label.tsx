import { GitBranch, GitCommit, Monitor, Server } from 'lucide-react'
import { Trans, useTranslation } from 'react-i18next'

/**
 * Every way SuperOne can describe where a session runs. `active*` is a worktree that already
 * exists; the rest are worktrees that will be created when the session starts. This is the
 * single source for prompts that preview a session before it exists
 * (`SessionAgentsConfirmPrompt`). The status-bar chip uses the short
 * environment · location label instead of these sentences.
 *
 * `local` = primary checkout (not a SuperOne worktree).
 */
export type WorkDirState =
  | { kind: 'local'; host?: 'machine' | 'remote' }
  | { kind: 'activeBranch'; name: string }
  | { kind: 'activeDetached'; hash: string }
  | { kind: 'createBranch'; name: string }
  | { kind: 'attachTo'; base: string }
  | { kind: 'createFrom'; base: string }

/** Detached HEAD is a commit, everything else on a worktree is a branch, main checkout is host-scoped. */
export function WorkDirIcon({ state, className }: { state: WorkDirState; className?: string }) {
  if (state.kind === 'local') {
    return state.host === 'remote' ? <Server className={className} /> : <Monitor className={className} />
  }
  if (state.kind === 'activeDetached' || state.kind === 'createFrom') return <GitCommit className={className} />
  return <GitBranch className={className} />
}

export function workDirTitle(state: WorkDirState, t: (key: string, options?: Record<string, unknown>) => string): string {
  switch (state.kind) {
    case 'activeDetached': return t('chat.worktree.titleActiveDetached', { hash: state.hash })
    case 'activeBranch': return t('chat.worktree.titleActiveBranch', { name: state.name })
    case 'createFrom': return t('chat.worktree.titleCreateFrom', { base: state.base })
    case 'attachTo': return t('chat.worktree.titleAttachTo', { base: state.base })
    case 'createBranch': return t('chat.worktree.titleCreateBranch', { name: state.name || '…' })
    case 'local': return t('tooltips.local')
  }
}

const inlineBranch = <GitBranch className="inline size-3 align-middle" />
const inlineCommit = <GitCommit className="inline size-3 align-middle" />

/** The full inline label — icon rendered inside the sentence, exactly as the status bar shows it. */
export function WorkDirLabel({ state }: { state: WorkDirState }) {
  const { t } = useTranslation()
  switch (state.kind) {
    case 'activeDetached':
      return <Trans i18nKey="chat.worktree.triggerActiveDetached" values={{ hash: state.hash }} components={{ commit: inlineCommit }} />
    case 'activeBranch':
      return <Trans i18nKey="chat.worktree.triggerActiveBranch" values={{ name: state.name }} components={{ branch: inlineBranch }} />
    case 'createFrom':
      return <Trans i18nKey="chat.worktree.triggerCreateFrom" values={{ base: state.base }} components={{ branch: inlineBranch }} />
    case 'attachTo':
      return <Trans i18nKey="chat.worktree.triggerAttachTo" values={{ base: state.base }} components={{ branch: inlineBranch }} />
    case 'createBranch':
      return <Trans i18nKey="chat.worktree.triggerCreateBranch" values={{ name: state.name || '…' }} components={{ branch: inlineBranch }} />
    case 'local': {
      const Icon = state.host === 'remote' ? Server : Monitor
      return (
        <>
          <Icon className="inline size-3 align-middle" />
          <span className="ml-1">{t('tooltips.local')}</span>
        </>
      )
    }
  }
}
