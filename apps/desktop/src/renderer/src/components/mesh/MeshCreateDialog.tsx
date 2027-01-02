import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import { Button } from '@superone/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@superone/ui/components/ui/dialog'
import { Input } from '@superone/ui/components/ui/input'
import { Label } from '@superone/ui/components/ui/label'

const MAX_NAME = 64

/** Name a new personal mesh. */
export function MeshCreateDialog(props: { open: boolean; onOpenChange: (open: boolean) => void; onCreate: (name: string) => Promise<void> }) {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Each opening starts from the default name, set while rendering.
  const [openFor, setOpenFor] = useState(false)
  if (openFor !== props.open) {
    setOpenFor(props.open)
    if (props.open) {
      setName(t('settings.remote.mesh.selector.defaultName'))
      setError(null)
    }
  }
  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      await props.onCreate(name.trim())
      props.onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={props.open} onOpenChange={(next) => !busy && props.onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <form className="contents" onSubmit={(event) => { event.preventDefault(); if (name.trim() && !busy) void submit() }}>
          <DialogHeader>
            <DialogTitle>{t('settings.remote.mesh.create.title')}</DialogTitle>
            <DialogDescription>{t('settings.remote.mesh.create.description')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="mesh-create-name">{t('settings.remote.mesh.create.name')}</Label>
            <Input id="mesh-create-name" value={name} maxLength={MAX_NAME} disabled={busy} autoFocus onChange={(event) => setName(event.target.value)} />
            {error && <p className="break-words text-xs text-destructive">{error}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => props.onOpenChange(false)}>{t('common.cancel')}</Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy && <Loader2 className="size-3.5 animate-spin" />}
              {t('settings.remote.mesh.create.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
