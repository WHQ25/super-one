import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderGit2, Loader2, TriangleAlert } from 'lucide-react'
import { Button } from '@superone/ui/components/ui/button'
import { Checkbox } from '@superone/ui/components/ui/checkbox'
import { Input } from '@superone/ui/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@superone/ui/components/ui/dialog'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { botPermissionMode, type BotSpec } from '@superone/shared/bot'
import type { BotImportChoices, BotImportExclusions, BotImportPreview } from '@superone/shared/bot-management'
import { BotAvatar } from '../sidebar/BotRow'
import { computerDisplayLabel } from '../chat/prompts/bot-confirm/BotConfirmComputer'

const P = 'settings.bots.import'
const F = 'settings.bots'

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-2 text-xs">
      <span className="w-28 shrink-0 text-muted-foreground">{label}</span>
      <div className="min-w-0 flex-1 break-words">{children}</div>
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-xs font-medium text-muted-foreground">{title}</legend>
      {children}
    </fieldset>
  )
}

/** One thing the archive installs that the user can leave out. */
function Pick({ name, checked, onChange, children }: { name: string; checked: boolean; onChange: (checked: boolean) => void; children?: ReactNode }) {
  return (
    <label className="flex min-w-0 cursor-pointer items-start gap-2 rounded-md border border-border/60 px-2 py-1.5">
      <Checkbox className="mt-0.5" checked={checked} onCheckedChange={(next) => onChange(next === true)} aria-label={name} />
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="block truncate text-xs font-medium">{name}</span>
        {children}
      </span>
    </label>
  )
}

/**
 * The confirm card of an import: the bot's definition from its folder, where it
 * runs and in which mode, what the folder installs (the MCP servers and skills
 * can be left out one by one), the files it holds besides (left behind unless
 * the user asks for them), and where each of its repositories lives on this
 * machine.
 */
export function BotImportDialog({ preview, onImport, onCancel }: {
  preview: BotImportPreview
  onImport: (spec: BotSpec, choices: Required<BotImportChoices> & { exclude: Required<BotImportExclusions> }) => Promise<void>
  onCancel: () => void
}) {
  const { t } = useTranslation()
  const [paths, setPaths] = useState(() => (preview.spec?.projects ?? []).map((project) => project.path))
  const [excluded, setExcluded] = useState<Required<BotImportExclusions>>({ servers: [], skills: [], programs: [] })
  const [includePrograms, setIncludePrograms] = useState(false)
  const [copyRest, setCopyRest] = useState(false)
  const [busy, setBusy] = useState(false)
  const spec = preview.spec
  const contents = preview.contents
  const valid = !!spec && paths.every((path) => path.trim().startsWith('/') || /^[A-Za-z]:[\\/]/.test(path.trim()))
  const toggle = (kind: keyof BotImportExclusions, name: string, checked: boolean) =>
    setExcluded((current) => ({ ...current, [kind]: checked ? current[kind].filter((item) => item !== name) : [...current[kind], name] }))
  const confirm = async () => {
    if (!spec || !valid) return
    setBusy(true)
    try {
      await onImport(
        { ...spec, ...(spec.projects ? { projects: spec.projects.map((project, index) => ({ ...project, path: paths[index]!.trim() })) } : {}) },
        { exclude: excluded, copyRest, includePrograms },
      )
    } finally {
      setBusy(false)
    }
  }
  const remoteId = spec?.computer.kind === 'remote' ? spec.computer.environmentId : null
  // Unknown, not unpaired, when the machines could not be listed.
  const unpaired = !!remoteId && !!preview.environments && !preview.environments.some((env) => env.environmentId === remoteId)
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onCancel() }}>
      <DialogContent showCloseButton={!busy} className="flex max-h-[85vh] flex-col">
        <DialogHeader>
          <DialogTitle>{t(`${P}.title`)}</DialogTitle>
          <DialogDescription>{t(spec ? `${P}.hint` : `${P}.invalid`, { error: preview.error })}</DialogDescription>
        </DialogHeader>
        {spec && (
          <div className="-mx-1 min-h-0 flex-1 space-y-3 overflow-y-auto px-1 text-sm">
            <div className="flex min-w-0 items-center gap-2">
              <BotAvatar bot={spec} className="size-7 text-lg" />
              <div className="min-w-0">
                <p className="truncate font-medium">{spec.name}</p>
                <p className="truncate text-xs text-muted-foreground">{HARNESS_CAPABILITIES[spec.runtime.harnessId]?.displayName ?? spec.runtime.harnessId}</p>
              </div>
            </div>
            <p className="text-muted-foreground">{spec.description}</p>
            <div className="space-y-1">
              <Row label={t(`${F}.fields.computer`)}>
                <span data-import-computer>{computerDisplayLabel(spec.computer, preview.environments ?? [], t)}</span>
                {unpaired && (
                  <p className="mt-0.5 flex items-start gap-1 text-amber-600 dark:text-amber-400" data-import-unpaired>
                    <TriangleAlert className="mt-0.5 size-3 shrink-0" />
                    <span>{t(`${P}.unpaired`)}</span>
                  </p>
                )}
                {spec.computer.kind === 'sandbox' && <p className="mt-0.5 text-muted-foreground">{t(`${P}.sandboxNew`)}</p>}
              </Row>
              <Row label={t(`${F}.fields.permissionMode`)}>
                <span data-import-mode>{botPermissionMode(spec.runtime) ?? t(`${F}.harnessDefault`)}</span>
              </Row>
            </div>
            {contents?.soul && (
              <Section title={t(`${P}.soul`)}>
                {/* Text from a file anyone could have written: shown as it is, never rendered. */}
                <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/60 bg-muted/40 p-2 font-sans text-xs" data-import-soul>{contents.soul}</pre>
                {contents.soulCut && <p className="text-xs text-muted-foreground">{t(`${P}.soulCut`)}</p>}
              </Section>
            )}
            {contents?.servers.length ? (
              <Section title={t(`${P}.servers`)}>
                {contents.servers.map((server) => (
                  <Pick key={server.name} name={server.name} checked={!excluded.servers.includes(server.name)} onChange={(checked) => toggle('servers', server.name, checked)}>
                    {server.launches.map((launch) => (
                      <code key={launch} className="block break-all font-mono text-[11px] text-muted-foreground">{launch}</code>
                    ))}
                    {(server.env.length > 0 || server.headers.length > 0) && (
                      <span className="block break-words text-[11px] text-muted-foreground">{t(`${P}.serverGiven`, { names: [...server.env, ...server.headers].join(', ') })}</span>
                    )}
                  </Pick>
                ))}
              </Section>
            ) : null}
            {contents?.skills.length ? (
              <Section title={t(`${P}.skills`)}>
                {contents.skills.map((skill) => (
                  <Pick key={skill.name} name={skill.name} checked={!excluded.skills.includes(skill.name)} onChange={(checked) => toggle('skills', skill.name, checked)}>
                    {skill.description && <span className="block break-words text-[11px] text-muted-foreground">{skill.description}</span>}
                  </Pick>
                ))}
              </Section>
            ) : null}
            {contents?.programs?.length ? (
              <Section title={t(`${P}.programs`)}>
                <p className="text-xs text-muted-foreground" data-import-programs-notice>
                  {t(`${P}.programsNotice`)}
                </p>
                <Pick
                  name={t(`${P}.includePrograms`, { count: contents.programs.length })}
                  checked={includePrograms}
                  onChange={setIncludePrograms}
                >
                  {contents.programs.map((program) => (
                    <code key={program.path} className="block break-all font-mono text-[11px] text-muted-foreground">
                      {program.path} ({program.kind})
                    </code>
                  ))}
                </Pick>
              </Section>
            ) : null}
            {contents?.apps.length ? (
              <Section title={t(`${P}.apps`)}>
                <p className="break-words text-xs" data-import-apps>{contents.apps.join(', ')}</p>
              </Section>
            ) : null}
            {contents?.memory ? (
              <Section title={t(`${P}.memory`)}>
                <p className="text-xs" data-import-memory>{t(`${P}.memoryFiles`, { count: contents.memory })}</p>
              </Section>
            ) : null}
            {contents?.rest.count ? (
              <Section title={t(`${P}.rest`)}>
                <p className="text-xs text-muted-foreground" data-import-rest>{t(`${P}.restHint`, { count: contents.rest.count })}</p>
                <Pick name={t(`${P}.restCopy`, { count: contents.rest.count })} checked={copyRest} onChange={setCopyRest}>
                  {contents.rest.sample.map((path) => (
                    <code key={path} className="block break-all font-mono text-[11px] text-muted-foreground">{path}</code>
                  ))}
                  {contents.rest.count > contents.rest.sample.length && (
                    <span className="block text-[11px] text-muted-foreground">{t(`${P}.restMore`, { count: contents.rest.count - contents.rest.sample.length })}</span>
                  )}
                </Pick>
              </Section>
            ) : null}
            {spec.projects?.length ? (
              <Section title={t(`${P}.repositories`)}>
                {spec.projects.map((project, index) => (
                  <label key={project.remote} className="block space-y-1">
                    <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground"><FolderGit2 className="size-3" /><span className="truncate">{project.remote}</span></span>
                    <Input aria-label={project.remote} value={paths[index] ?? ''} onChange={(e) => setPaths((current) => current.map((value, i) => (i === index ? e.target.value : value)))} />
                  </label>
                ))}
              </Section>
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
