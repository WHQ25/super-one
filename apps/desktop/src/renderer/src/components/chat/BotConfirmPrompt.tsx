/**
 * HITL card for bot_apply / bot_delete. Create shows the full definition and
 * lets the user change how the bot runs with the composer's launch controls;
 * update shows the fields that change; delete lists the bots. A change that
 * lets the bot reach more (a new repository, a new computer, a higher
 * permission mode) is highlighted. The card has no deadline.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Bot, FolderGit2, Monitor, Pencil, Trash2 } from 'lucide-react'
import type { AgentProfileDraft, PermissionRequest } from '@superone/shared/agent-types'
import { BOT_DRAFT_FIELD, botPermissionMode, type BotConfirmPayload, type BotSpec, type BotSpecChange, type BotWidening } from '@superone/shared/bot'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { cn } from '@superone/ui/lib/utils'
import { useScopedSessionActions } from '@/stores/chat'
import { hasOpenRadixOverlay } from '@/lib/radix-overlay'
import { LaunchRuntimeEditor } from '../launch-runtime/LaunchRuntimeEditor'
import { BotAvatar } from '../sidebar/BotRow'
import { ExpandablePrompt } from './AutomationConfirmPrompt'
import { ApproveRejectBar } from './PermissionActionBar'
import { canAutofocusInChatRoot, isFocusInChat, useChatRootRef } from './is-focus-in-chat'
import { shouldSuppressDecisionShortcut, wasChatInputFocusedRecently } from './composer-slot/decision-composer-policy'

const P = 'chat.permission.bot'

function Row({ label, children, highlight }: { label: string; children: ReactNode; highlight?: boolean }) {
  return (
    <div className={cn('flex min-w-0 items-start gap-2 rounded px-1.5 py-1 text-xs', highlight && 'bg-amber-500/10')}>
      <span className="w-24 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 break-words text-foreground">{children}</span>
    </div>
  )
}

function harnessName(spec: BotSpec): string {
  return HARNESS_CAPABILITIES[spec.runtime.harnessId]?.displayName ?? spec.runtime.harnessId
}

function computerLabel(spec: BotSpec, t: (key: string) => string): string {
  return spec.computer.kind === 'host' ? t(`${P}.computer.host`) : `${t(`${P}.computer.${spec.computer.kind}`)} · ${spec.computer.environmentId}`
}

function Widenings({ widenings }: { widenings: readonly BotWidening[] }) {
  const { t } = useTranslation()
  if (!widenings.length) return null
  return (
    <div role="note" className="mb-2 flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs text-amber-800 dark:text-amber-200">
      <AlertTriangle className="mt-px size-3.5 shrink-0" />
      <div className="space-y-0.5">
        {widenings.map((widening) => <p key={widening}>{t(`${P}.widening.${widening}`)}</p>)}
      </div>
    </div>
  )
}

function Definition({ spec, widenings, soul }: { spec: BotSpec; widenings: readonly BotWidening[]; soul?: string }) {
  const { t } = useTranslation()
  const mode = botPermissionMode(spec.runtime)
  return (
    <div className="space-y-0.5">
      <Row label={t(`${P}.fields.description`)}>{spec.description}</Row>
      <Row label={t(`${P}.fields.harnessId`)}>{harnessName(spec)}</Row>
      <Row label={t(`${P}.fields.permissionMode`)} highlight={widenings.includes('permissionMode')}>
        {mode ? t(`${P}.modes.${mode}`, { defaultValue: mode }) : t(`${P}.harnessDefault`)}
        {mode === 'bypassPermissions' && spec.computer.kind === 'host' && (
          <span className="ml-1 text-amber-700 dark:text-amber-300">{t(`${P}.bypassWarning`)}</span>
        )}
      </Row>
      <Row label={t(`${P}.fields.computer`)} highlight={widenings.includes('computer')}>
        <span className="inline-flex items-center gap-1"><Monitor className="size-3" />{computerLabel(spec, t)}</span>
      </Row>
      <Row label={t(`${P}.fields.projects`)} highlight={widenings.includes('projects')}>
        {spec.projects?.length
          ? (
              <ul className="space-y-0.5">
                {spec.projects.map((project) => (
                  <li key={project.path} className="flex min-w-0 items-center gap-1">
                    <FolderGit2 className="size-3 shrink-0" />
                    <span className="truncate" title={`${project.remote}\n${project.path}`}>{project.path}</span>
                  </li>
                ))}
              </ul>
            )
          : <span className="text-muted-foreground">{t(`${P}.noProjects`)}</span>}
      </Row>
      {soul && (
        <Row label={t(`${P}.fields.soul`)}>
          <ExpandablePrompt prompt={soul} expandTitle={t(`${P}.fields.soul`)} collapseTitle={t(`${P}.fields.soul`)} />
        </Row>
      )}
    </div>
  )
}

function ChangeRow({ change }: { change: BotSpecChange }) {
  const { t } = useTranslation()
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-xs">
      <span className="shrink-0 text-muted-foreground">{t(`${P}.fields.${change.field}`)}</span>
      <span className="min-w-0 break-words text-muted-foreground line-through">{change.from ?? '—'}</span>
      <span className="text-muted-foreground">→</span>
      <span className="min-w-0 break-words text-foreground">{change.to ?? '—'}</span>
    </div>
  )
}

export function BotConfirmPrompt({
  payload,
  onConfirm,
  onReject,
}: {
  payload: BotConfirmPayload
  onConfirm: (draft?: AgentProfileDraft) => void
  onReject: (feedback?: string) => void
}) {
  const { t } = useTranslation()
  const chatRootRef = useChatRootRef()
  const approveRef = useRef<HTMLButtonElement>(null)
  const rejectRef = useRef<HTMLButtonElement>(null)
  const feedbackRef = useRef<HTMLTextAreaElement>(null)
  const [feedback, setFeedback] = useState('')
  const [feedbackFocused, setFeedbackFocused] = useState(false)
  const { operation, bots, editor } = payload
  const subject = bots[0]
  const [draft, setDraft] = useState(editor?.draft)
  const [edited, setEdited] = useState(false)
  const widenings = payload.widenings ?? []

  useEffect(() => {
    requestAnimationFrame(() => {
      if (!canAutofocusInChatRoot(chatRootRef?.current) || wasChatInputFocusedRecently(chatRootRef?.current)) return
      approveRef.current?.focus()
    })
  }, [chatRootRef, operation])

  const confirm = useCallback(() => onConfirm(edited ? draft : undefined), [draft, edited, onConfirm])
  const reject = useCallback(() => onReject(feedback.trim() || undefined), [feedback, onReject])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isFocusInChat(document.activeElement, chatRootRef?.current)) return
      if (shouldSuppressDecisionShortcut(e, chatRootRef?.current)) return
      if (hasOpenRadixOverlay()) return
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault()
        if (feedbackFocused) reject()
        else confirm()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        reject()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [chatRootRef, feedbackFocused, confirm, reject])

  const Icon = operation === 'delete' ? Trash2 : operation === 'update' ? Pencil : Bot
  const title = operation === 'delete'
    ? t(`${P}.deleteTitle`, { count: bots.length })
    : t(operation === 'update' ? `${P}.updateTitle` : `${P}.createTitle`)

  return (
    <div className="mx-3 mb-1 flex min-h-0 flex-col" data-bot-confirm={operation}>
      <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card p-3">
        <div className="mb-2 flex min-w-0 shrink-0 items-center gap-1.5 text-xs">
          <Icon className={cn('size-3.5 shrink-0', operation === 'delete' ? 'text-destructive' : 'text-foreground')} />
          <span className="min-w-0 truncate font-medium text-foreground">{title}</span>
        </div>
        <div className="-mx-3 min-h-0 max-h-[min(60vh,32rem)] overflow-y-auto px-3">
          {operation === 'delete' ? (
            <div className="mb-3 space-y-1.5">
              <div className="max-h-48 space-y-0.5 overflow-y-auto rounded border border-border/50 bg-muted/20 p-1.5">
                {bots.map((bot, index) => (
                  <div key={bot.id ?? index} className="flex min-w-0 items-center gap-1.5 rounded px-2 py-1.5 text-xs">
                    <BotAvatar bot={bot.spec} />
                    <span className="truncate font-medium text-foreground">{bot.spec.name}</span>
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">{t(`${P}.deleteNote`)}</p>
            </div>
          ) : subject ? (
            <div className="mb-2 space-y-2">
              <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
                <BotAvatar bot={subject.spec} />
                <span className="min-w-0 truncate">{subject.spec.name}</span>
              </div>
              <Widenings widenings={widenings} />
              {operation === 'update' && (
                <div className="space-y-1 rounded-md border border-border/50 bg-muted/20 px-2 py-1.5">
                  {(payload.changes ?? []).map((change) => <ChangeRow key={change.field} change={change} />)}
                </div>
              )}
              <Definition spec={subject.spec} widenings={widenings} soul={subject.soul} />
              {editor && draft && (
                <div className="rounded-md border border-border/50 p-1.5">
                  <p className="mb-1 px-0.5 text-[11px] text-muted-foreground">{t(`${P}.runtime`)}</p>
                  <LaunchRuntimeEditor
                    harnessId={subject.spec.runtime.harnessId}
                    acpAgentId={subject.spec.runtime.acpAgentId}
                    editor={editor}
                    draft={draft}
                    onChange={(patch) => {
                      setEdited(true)
                      setDraft((current) => current && { ...current, ...patch })
                    }}
                  />
                </div>
              )}
            </div>
          ) : null}
        </div>
        <div className="shrink-0">
          <ApproveRejectBar
            approveRef={approveRef}
            rejectRef={rejectRef}
            feedbackRef={feedbackRef}
            onApprove={confirm}
            onReject={reject}
            approveLabel={t('chat.permission.allow')}
            rejectLabel={t('chat.permission.deny')}
            feedback={{ value: feedback, onChange: setFeedback, focused: feedbackFocused, onFocusChange: setFeedbackFocused }}
          />
        </div>
      </div>
    </div>
  )
}

export function BotConfirmPromptContainer({ request }: { request: PermissionRequest }) {
  const { respondToPermission } = useScopedSessionActions()
  const payload = request.botConfirm
  const handleConfirm = useCallback((draft?: AgentProfileDraft) => {
    const content = draft ? { [BOT_DRAFT_FIELD]: JSON.stringify(draft) } : {}
    void respondToPermission(request.requestId, true, undefined, undefined, undefined, undefined, content)
  }, [request.requestId, respondToPermission])
  const handleReject = useCallback((feedback?: string) => {
    void respondToPermission(request.requestId, false, undefined, feedback, undefined, undefined, feedback ? { feedback } : {})
  }, [request.requestId, respondToPermission])
  if (!payload) return null
  return <BotConfirmPrompt payload={payload} onConfirm={handleConfirm} onReject={handleReject} />
}
