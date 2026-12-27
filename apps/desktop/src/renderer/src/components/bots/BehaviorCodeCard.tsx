import { useEffect, useRef, useState } from 'react'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, drawSelection, highlightSpecialChars, lineNumbers } from '@codemirror/view'
import { ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@superone/ui/lib/utils'
import { FileChip } from '@/components/chat/FileChip'
import { createShikiExtension } from '@/components/coding/cm-shiki'
import { codeEditorTheme } from '@/components/coding/cm-theme'
import { SidebarCollapse } from '@/components/sidebar/SidebarCollapse'
import { useIsDark } from '@/hooks/use-is-dark'

const viewerTheme = EditorView.theme({
  '&': {
    fontSize: '12px',
  },
  '.cm-scroller': {
    lineHeight: '1.6',
  },
})

function ReadOnlyCodeEditor({
  value,
  language,
  className,
}: {
  value: string
  language: string
  className?: string
}) {
  const isDark = useIsDark()
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const shikiCompartmentRef = useRef(new Compartment())
  const initialValueRef = useRef(value)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const state = EditorState.create({
      doc: initialValueRef.current,
      extensions: [
        lineNumbers(),
        highlightSpecialChars(),
        drawSelection(),
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        codeEditorTheme,
        viewerTheme,
        shikiCompartmentRef.current.of([]),
      ],
    })
    const view = new EditorView({ state, parent: host })
    viewRef.current = view
    return () => {
      viewRef.current = null
      view.destroy()
    }
  }, [])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: shikiCompartmentRef.current.reconfigure(createShikiExtension(language, isDark)),
    })
  }, [isDark, language])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current === value) return
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
    })
  }, [value])

  return (
    <div
      ref={hostRef}
      data-behavior-code-editor=""
      className={className ?? 'h-[280px] w-full overflow-hidden border-t border-border/50 bg-muted/20'}
    />
  )
}

export function BehaviorCodeCard({
  fileName,
  filePath,
  isLocal,
  value,
  language = 'typescript',
  defaultOpen = true,
  emptyText,
  editorClassName,
}: {
  fileName: string
  filePath?: string
  isLocal: boolean
  value: string
  language?: string
  defaultOpen?: boolean
  emptyText?: string
  editorClassName?: string
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(defaultOpen)

  return (
    <div className="overflow-hidden rounded-lg border border-border/60" data-behavior-code-card="">
      <div
        className="group/header flex h-9 cursor-pointer items-center justify-between gap-2 px-2 select-none"
        onClick={() => setOpen((prev) => !prev)}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {isLocal && filePath ? (
            <span className="min-w-0 max-w-full overflow-hidden" onClick={(event) => event.stopPropagation()}>
              <FileChip name={fileName} title={fileName} filePath={filePath} className="text-xs leading-4" />
            </span>
          ) : (
            <span className="truncate font-mono text-xs leading-4 text-foreground" title={filePath ?? fileName}>
              {fileName}
            </span>
          )}
        </div>
        <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-[120ms] ease-out', open && 'rotate-90')} />
      </div>
      <SidebarCollapse open={open}>
        {value.trim() ? (
          <ReadOnlyCodeEditor value={value} language={language} className={editorClassName} />
        ) : (
          <div className="border-t border-border/50 px-3 py-2 text-[11px] text-muted-foreground">
            {emptyText ?? t('settings.bots.behaviors.noCodeAvailable')}
          </div>
        )}
      </SidebarCollapse>
    </div>
  )
}
