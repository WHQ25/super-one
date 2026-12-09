import i18n from 'i18next'
import type { AiEditChange } from './image-ai-editor-prompt'

/** What a change's chip says: the verb and the target's name, e.g. "Move Buildings". */
export function changeLabel(change: Pick<AiEditChange, 'kind' | 'name' | 'number'>, instruction = ''): string {
  const name = change.name || i18n.t('chat.imageAiEditor.unnamedTarget', { number: change.number })
  switch (change.kind) {
    case 'move': return i18n.t('chat.imageAiEditor.changeMove', { name })
    case 'resize': return i18n.t('chat.imageAiEditor.changeResize', { name })
    case 'rotate': return i18n.t('chat.imageAiEditor.changeRotate', { name })
    case 'transform': return i18n.t('chat.imageAiEditor.changeTransform', { name })
    case 'recolor': return i18n.t('chat.imageAiEditor.changeRecolor', { name })
    case 'describe': return i18n.t('chat.imageAiEditor.changeDescribe', { name })
    case 'remove': return i18n.t('chat.imageAiEditor.changeRemove', { name })
    case 'extract': return i18n.t('chat.imageAiEditor.changeExtract', { name })
    case 'target': return name
    case 'mask': return i18n.t('chat.imageAiEditor.changeMask')
    case 'removeBackground': return i18n.t('chat.imageAiEditor.removeBackground')
    case 'instruction': return instruction.trim()
  }
}
