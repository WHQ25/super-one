import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

export interface PromptSuggestionStorage {
  suggestion: string | null
  /** A mod's composer hint, shown as a second line under the suggestion; Tab does not take it. */
  hint: string | null
  onAccept: ((suggestion: string) => void) | null
  clickLabel: string
}

export const PromptSuggestion = Extension.create<object, PromptSuggestionStorage>({
  name: 'promptSuggestion',

  addStorage() {
    return { suggestion: null, hint: null, onAccept: null, clickLabel: 'Click' }
  },

  addProseMirrorPlugins() {
    const storage = this.storage

    return [
      new Plugin({
        key: new PluginKey('promptSuggestion'),
        props: {
          decorations(state) {
            const suggestion = storage.suggestion
            if (!suggestion) return DecorationSet.empty

            const doc = state.doc
            const firstChild = doc.firstChild
            if (doc.childCount !== 1 || firstChild == null || firstChild.content.size > 0) {
              return DecorationSet.empty
            }

            let insertPos = 1
            doc.descendants((node, pos) => {
              if (node.isBlock && node.childCount === 0) {
                insertPos = pos + 1
                return false
              }
              return true
            })

            const widget = Decoration.widget(
              insertPos,
              () => {
                const container = document.createElement('span')
                container.className = 'prompt-suggestion-ghost'

                const accept = document.createElement('span')
                accept.className = storage.onAccept
                  ? 'prompt-suggestion-accept is-interactive'
                  : 'prompt-suggestion-accept'
                if (storage.onAccept) {
                  accept.setAttribute('role', 'button')
                  accept.setAttribute('aria-label', suggestion)
                }

                const text = document.createElement('span')
                text.textContent = suggestion
                accept.appendChild(text)

                const badge = document.createElement('kbd')
                badge.className = 'prompt-suggestion-badge'
                badge.setAttribute('aria-hidden', 'true')

                const tabLabel = document.createElement('span')
                tabLabel.className = 'prompt-suggestion-badge-label prompt-suggestion-badge-tab'
                tabLabel.textContent = 'Tab'

                const clickLabel = document.createElement('span')
                clickLabel.className = 'prompt-suggestion-badge-label prompt-suggestion-badge-click'
                clickLabel.textContent = storage.clickLabel

                badge.append(tabLabel, clickLabel)
                accept.appendChild(badge)

                accept.addEventListener('mousedown', (event) => {
                  if (event.button !== 0 || !storage.onAccept) return
                  event.preventDefault()
                  event.stopPropagation()
                })
                accept.addEventListener('click', (event) => {
                  if (event.button !== 0 || !storage.onAccept) return
                  event.preventDefault()
                  event.stopPropagation()
                  storage.onAccept(suggestion)
                })

                container.appendChild(accept)

                const hint = storage.hint
                if (hint) {
                  const line = document.createElement('span')
                  line.className = 'prompt-suggestion-hint'
                  line.textContent = hint
                  container.appendChild(line)
                }

                return container
              },
              {
                side: 1,
                stopEvent: (event) => {
                  if (!storage.onAccept || !(event.target instanceof Element)) return false
                  if (!event.target.closest('.prompt-suggestion-accept')) return false
                  return (
                    (event.type === 'mousedown' || event.type === 'mouseup' || event.type === 'click')
                    && (!(event instanceof MouseEvent) || event.button === 0)
                  )
                },
              },
            )

            return DecorationSet.create(doc, [widget])
          },
        },
      }),
    ]
  },
})
