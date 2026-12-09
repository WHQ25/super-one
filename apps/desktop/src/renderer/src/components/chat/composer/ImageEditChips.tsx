import { ImageEditChip } from '@superone/chat-view/presenters/MessageContextChips'
import type { ImageEditDraft } from '@/stores/chat'

interface ImageEditChipsProps {
  edits: ImageEditDraft[]
  onRemove: (editId: string, changeId: string) => void
}

/** The edits the AI image editor handed over, one chip per change. */
export function ImageEditChips({ edits, onRemove }: ImageEditChipsProps) {
  if (edits.length === 0) return null
  return (
    <div className="mb-2 flex flex-wrap gap-1.5" data-testid="image-edit-chips">
      {edits.flatMap((edit) => edit.changes.map((change) => (
        <ImageEditChip
          key={`${edit.id}:${change.id}`}
          kind={change.kind}
          label={change.label}
          imageName={edit.imageName}
          content={change.text}
          onRemove={() => onRemove(edit.id, change.id)}
        />
      )))}
    </div>
  )
}
