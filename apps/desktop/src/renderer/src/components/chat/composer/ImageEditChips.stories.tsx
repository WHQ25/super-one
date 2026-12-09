import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import type { ImageEditDraft } from '@/stores/chat'
import { removeImageEditChange } from '@/stores/chat-store/helpers/image-edit'
import { ImageEditChips } from './ImageEditChips'

const text = (label: string) => `Target: ${label}\n- What the agent reads for this change.`

const SINGLE: ImageEditDraft[] = [{
  id: 'e1',
  imageName: 'street.jpg',
  intro: 'Edit "street.jpg" (1024×1536 px).',
  changes: [{ id: '0', kind: 'move', label: 'Move Buildings', text: text('Buildings') }],
  ignored: [],
}]

/** Every kind of change the editor can hand over, from two edits. */
const EVERY_KIND: ImageEditDraft[] = [
  {
    id: 'e1',
    imageName: 'street.jpg',
    intro: 'Edit "street.jpg" (1024×1536 px).',
    changes: [
      { id: '0', kind: 'move', label: 'Move Buildings', text: text('Buildings') },
      { id: '1', kind: 'resize', label: 'Resize Lantern', text: text('Lantern') },
      { id: '2', kind: 'rotate', label: 'Rotate Sign', text: text('Sign') },
      { id: '3', kind: 'transform', label: 'Transform Car', text: text('Car') },
      { id: '4', kind: 'recolor', label: 'Recolor Umbrella', text: text('Umbrella') },
      { id: '5', kind: 'describe', label: 'Edit Vending Machines Next to the Ramen Shop Entrance on the Left', text: text('Vending Machines') },
      { id: '6', kind: 'remove', label: 'Remove Target 7', text: text('the object') },
      { id: '7', kind: 'extract', label: 'Extract Goldfish', text: text('Goldfish') },
      { id: '8', kind: 'target', label: 'Hover Car', text: text('Hover Car') },
    ],
    ignored: [],
  },
  {
    id: 'e2',
    imageName: 'poster.svg',
    intro: 'Edit "poster.png" (800×600 px).',
    changes: [
      { id: '0', kind: 'mask', label: 'Masked Area', text: 'Mask: "poster-ai-mask.png" is the same size as the original.' },
      { id: '1', kind: 'removeBackground', label: 'Remove Background', text: 'Remove the background and return the result on a transparent background.' },
      { id: '2', kind: 'instruction', label: 'Make it a clear night with fewer people on the street', text: 'Instruction: Make it a clear night with fewer people on the street' },
    ],
    ignored: [],
  },
]

/** The chip row above a stand-in for the composer's editor; removing a chip works as it does in the composer. */
function Row({ edits: initial, width = 560 }: { edits: ImageEditDraft[]; width?: number }) {
  const [edits, setEdits] = useState(initial)
  return (
    <div className="rounded-xl border border-border bg-background p-3" style={{ width }}>
      <ImageEditChips
        edits={edits}
        onRemove={(editId, changeId) => setEdits((current) => current
          .map((edit) => (edit.id === editId ? removeImageEditChange(edit, changeId) : edit))
          .filter((edit) => edit.changes.length > 0))}
      />
      <span className="text-sm text-muted-foreground/60">Ask anything…</span>
    </div>
  )
}

const meta: Meta<typeof Row> = {
  title: 'Chat/Composer/ImageEditChips',
  component: Row,
  parameters: { layout: 'padded' },
}

export default meta
type Story = StoryObj<typeof Row>

/** One change handed over by the AI image editor. Click the chip for what the agent reads, × to drop it. */
export const SingleChange: Story = { args: { edits: SINGLE } }

/** Every kind of change, with its icon; a long label truncates. */
export const EveryKind: Story = { args: { edits: EVERY_KIND } }

/** A narrow pane: chips wrap, and a long one stays inside the composer. */
export const Narrow: Story = { args: { edits: EVERY_KIND, width: 300 } }

/** Nothing staged: the row takes no space. */
export const Empty: Story = { args: { edits: [] } }
