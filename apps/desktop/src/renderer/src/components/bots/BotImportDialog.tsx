import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderGit2, Loader2 } from 'lucide-react'
import { Button } from '@superone/ui/components/ui/button'
import { Input } from '@superone/ui/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@superone/ui/components/ui/dialog'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import type { BotSpec } from '@superone/shared/bot'
import type { BotImportPreview } from '@superone/shared/bot-management'
import { BotAvatar } from '../sidebar/BotRow'

const P = 'settings.bots.import'

/**
 * The confirm card of an import: the bot's definition from its folder, and
 * where each of its repositories lives on this machine (the only thing a move
 * asks again).
 */
export function BotImportDialog({ preview, onImport, onCancel }: {
  preview: BotImportPreview
  onImport: (spec: BotSpec) => Promise<void>
  onCancel: () => void
}) {
  const { t } = useTranslation()
  const [paths, setPaths] = useState(() => (preview.spec?.projects ?? []).map((project) => project.path))
  const [busy, setBusy] = useState(false)
  const spec = preview.spec
  const valid = !!spec && paths.every((path) => path.trim().startsWith('/') || /^[A-Za-z]:[\\/]/.test(path.trim()))
  const confirm = async () => {
    if (!spec || !valid) return
    setBusy(true)
    try {
      await onImport({ ...spec, ...(spec.projects ? { projects: spec.projects.map((project, index) => ({ ...project, path: paths[index]!.trim() })) } : {}) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onCancel() }}>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{t(`${P}.title`)}</DialogTitle>
          <DialogDescription>{t(spec ? `${P}.hint` : `${P}.invalid`, { error: preview.error })}</DialogDescription>
        </DialogHeader>
        {spec && (
          <div className="space-y-3 text-sm">
            <div className="flex min-w-0 items-center gap-2">
              <BotAvatar bot={spec} className="size-7 text-lg" />
              <div className="min-w-0">
                <p className="truncate font-medium">{spec.name}</p>
                <p className="truncate text-xs text-muted-foreground">{HARNESS_CAPABILITIES[spec.runtime.harnessId]?.displayName ?? spec.runtime.harnessId}{spec.runtime.permissionMode ? ` · ${spec.runtime.permissionMode}` : ''}</p>
              </div>
            </div>
            <p className="text-muted-foreground">{spec.description}</p>
            {spec.projects?.length ? (
              <fieldset className="space-y-2">
                <legend className="text-xs font-medium text-muted-foreground">{t(`${P}.repositories`)}</legend>
                {spec.projects.map((project, index) => (
                  <label key={project.remote} className="block space-y-1">
                    <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground"><FolderGit2 className="size-3" /><span className="truncate">{project.remote}</span></span>
                    <Input aria-label={project.remote} value={paths[index] ?? ''} onChange={(e) => setPaths((current) => current.map((value, i) => (i === index ? e.target.value : value)))} />
                  </label>
                ))}
              </fieldset>
            ) : null}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={busy}>{t('common.cancel')}</Button>
          <Button onClick={() => void confirm()} disabled={busy || !valid}>{busy && <Loader2 className="size-4 animate-spin" />}{t(`${P}.confirm`)}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
