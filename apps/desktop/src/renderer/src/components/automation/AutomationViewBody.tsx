import { useMemo } from 'react'
import { format } from 'date-fns'
import { CalendarClock, Loader2, PenLine, Play } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ChatMessage as ChatMessageModel } from '@superone/shared/agent-types'
import { computeNextRunAt } from '@superone/runtime/automations/schedule'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { ChatMessage } from '@/components/chat/transcript/ChatMessage'
import {
  enterAutomationEditMode,
  isAutomationTargetUnavailable,
  runActiveAutomationNow,
} from '@/lib/automation-composer-actions'
import { useAutomationComposerStore } from '@/stores/automation-composer'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import { AutomationStatusBanner } from './AutomationScheduleControl'

function formatNextRunTime(iso: string | undefined): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return format(date, 'yyyy-MM-dd HH:mm')
}

export function AutomationViewBody() {
  const { t } = useTranslation()
  const draft = useAutomationComposerStore((state) => state.active)
  const environments = useMultiHostSidebarStore((state) => state.environments)

  const promptMessage = useMemo<ChatMessageModel | null>(() => {
    if (!draft?.editAutomation) return null
    return {
      id: `automation-prompt:${draft.editAutomation.id}`,
      role: 'user',
      status: 'complete',
      content: [{ type: 'text', text: draft.prompt, isPaste: false }],
      createdAt: draft.editAutomation.updatedAt,
      providerId: draft.agent.harnessId,
    }
  }, [draft?.editAutomation, draft?.prompt, draft?.agent.harnessId])

  if (!draft || !draft.editAutomation || !promptMessage) return null

  const unavailable = isAutomationTargetUnavailable(draft.projectPath, environments)
  const nextRunIso = computeNextRunAt(draft.schedule) ?? draft.editAutomation.nextRunAt
  const nextRunFormatted = formatNextRunTime(nextRunIso)
  const nextRunLabel = !draft.enabled
    ? t('resources.automation.enabledOff')
    : nextRunFormatted
      ? t('resources.automation.nextRun', { time: nextRunFormatted })
      : null

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-3 pt-6 pb-4 @lg:px-7">
        <AutomationStatusBanner />
        <div className="group/queued chat-message-wrapper relative" data-testid="automation-queued-prompt">
          <div className={draft.enabled ? 'opacity-75' : 'opacity-45'}>
            <ChatMessage
              message={promptMessage}
              sessionStatus="idle"
              isLastAssistant={false}
              hideUserActions
            />
          </div>
          <div className="mt-1 flex items-center justify-end gap-2 pr-1">
            {nextRunLabel && (
              <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <CalendarClock className="size-3 shrink-0" />
                <span className="truncate" data-testid="automation-next-run">{nextRunLabel}</span>
              </div>
            )}
            <div className="flex shrink-0 items-center gap-0.5">
              <IconButton
                size="xs"
                variant="nested"
                aria-label={t('sidebar.contextMenu.runNow')}
                tooltip={t('sidebar.contextMenu.runNow')}
                disabled={draft.running || unavailable}
                onClick={() => void runActiveAutomationNow()}
              >
                {draft.running ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
              </IconButton>
              <IconButton
                size="xs"
                variant="nested"
                aria-label={t('sidebar.contextMenu.edit')}
                tooltip={t('sidebar.contextMenu.edit')}
                disabled={draft.busy}
                onClick={() => enterAutomationEditMode()}
              >
                <PenLine className="size-3" />
              </IconButton>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
