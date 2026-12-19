import { useEffect, useEffectEvent, useRef } from 'react'
import { Compartment, EditorState } from '@codemirror/state'
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, indentOnInput } from '@codemirror/language'
import { autocompletion, closeBrackets, closeBracketsKeymap, type CompletionContext } from '@codemirror/autocomplete'
import type { Automation, WebhookTarget } from '@superone/shared/agent-types'
import { createShikiExtension } from '@/components/coding/cm-shiki'
import { codeEditorTheme } from '@/components/coding/cm-theme'
import { useIsDark } from '@/hooks/use-is-dark'

const webhookEditorTheme = EditorView.theme({
  '&': {
    fontSize: '12px',
  },
  '.cm-scroller': {
    lineHeight: '1.6',
  },
})

export function WebhookScriptEditor({
  value,
  onChange,
  targets = [],
  automations = [],
  secretNames = [],
  className,
}: {
  value: string
  onChange: (next: string) => void
  targets?: readonly WebhookTarget[]
  automations?: readonly Automation[]
  secretNames?: readonly string[]
  className?: string
}) {
  const isDark = useIsDark()
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const shikiCompartmentRef = useRef(new Compartment())
  const applyingExternalRef = useRef(false)
  const initialValueRef = useRef(value)

  const handleDocChange = useEffectEvent((next: string) => {
    onChange(next)
  })

  const completionSource = useEffectEvent((context: CompletionContext) => {
    const secretsMatch = context.matchBefore(/ctx\.secrets\.[A-Z0-9_]*$/)
    if (secretsMatch) {
      const dotIdx = secretsMatch.text.lastIndexOf('.')
      return {
        from: secretsMatch.from + dotIdx + 1,
        options: secretNames.map((name) => ({ label: name, type: 'property', detail: 'secret' })),
      }
    }

    const triggerMatch = context.matchBefore(/ctx\.trigger\(['"]?[a-zA-Z0-9_-]*$/)
    if (triggerMatch) {
      const parenIdx = triggerMatch.text.indexOf('(')
      const automationById = new Map(automations.map((a) => [a.id, a]))
      return {
        from: triggerMatch.from + parenIdx + 1,
        options: targets.map((t) => ({
          label: JSON.stringify(t.automationId),
          type: 'text',
          detail: automationById.get(t.automationId)?.name ?? t.key,
        })),
      }
    }

    return null
  })

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const state = EditorState.create({
      doc: initialValueRef.current,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ override: [completionSource] }),
        highlightActiveLine(),
        keymap.of([
          indentWithTab,
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        codeEditorTheme,
        webhookEditorTheme,
        shikiCompartmentRef.current.of([]),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged || applyingExternalRef.current) return
          handleDocChange(update.state.doc.toString())
        }),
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
      effects: shikiCompartmentRef.current.reconfigure(createShikiExtension('javascript', isDark)),
    })
  }, [isDark])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current === value) return
    applyingExternalRef.current = true
    try {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      })
    } finally {
      applyingExternalRef.current = false
    }
  }, [value])

  return (
    <div
      ref={hostRef}
      data-testid="webhook-script-editor"
      className={className ?? 'h-[340px] w-full overflow-hidden rounded-lg border border-border/60 bg-muted/20'}
    />
  )
}
