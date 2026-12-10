import { applyPromptItems, promptTokenIds, type RemovedByPrompt } from '../composer/media-composer/prompt-tokens'
import type { AiEditDocument, AiSelection } from './image-ai-editor-model'

/** The id of the brushed mask, which is one mark however many strokes it has. */
export const MASK_MARK = 'mask'

/** Marks the prompt deleted, by id, with what restores them. */
export interface RemovedMarks {
  selections: RemovedByPrompt<{ index: number; item: AiSelection }>
  strokes?: AiEditDocument['strokes']
}

export const emptyRemovedMarks = (): RemovedMarks => ({ selections: new Map() })

/**
 * The document after a prompt edit: a mark whose chip was deleted goes (and is kept in `removed`),
 * and one whose chip the prompt brings back, by its own undo, returns where it was. Unchanged
 * marks return the same document.
 */
export function applyPromptMarks(document: AiEditDocument, prompt: string, next: string, removed: RemovedMarks): AiEditDocument {
  let result = document
  const selections = applyPromptItems(document.selections, prompt, next, removed.selections)
  if (selections !== document.selections) result = { ...result, selections }
  const hadMask = promptTokenIds(prompt).includes(MASK_MARK)
  const hasMaskNow = promptTokenIds(next).includes(MASK_MARK)
  if (hadMask && !hasMaskNow && result.strokes.length) {
    removed.strokes = result.strokes
    result = { ...result, strokes: [] }
  } else if (!hadMask && hasMaskNow && removed.strokes) {
    if (!result.strokes.length) result = { ...result, strokes: removed.strokes }
    removed.strokes = undefined
  }
  return result
}
