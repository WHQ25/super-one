import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { expect, spyOn, userEvent, waitFor, within } from 'storybook/test'
import i18n from 'i18next'
import { PNG_ATTACHMENT } from '@superone/shared/test-fixtures/attachments'
import { mockIpc } from '../../../../../../.storybook/mock-ipc'
import { installMediaFixture, storyTarget } from '../composer/media-composer/media-composer-story-fixtures'
import { ImageAIEditor, type AiEditSubmission, type ImageAIEditorProps } from './ImageAIEditor'
import { EMPTY_AI_DOCUMENT, selectionFromBox, type AiEditDocument, type AiSelection } from './image-ai-editor-model'
import { buildAiEditPrompt } from './image-ai-editor-prompt'

const street = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 640" width="960" height="640">
  <g id="sky"><rect width="960" height="640" fill="#1e293b"/><circle cx="800" cy="110" r="46" fill="#fde68a"/></g>
  <g id="buildings"><rect x="60" y="180" width="240" height="460" fill="#334155"/><rect x="340" y="120" width="280" height="520" fill="#475569"/><rect x="660" y="240" width="240" height="400" fill="#334155"/></g>
  <g id="signs"><rect x="380" y="170" width="90" height="230" rx="8" fill="#a855f7"/><rect x="380" y="290" width="90" height="110" fill="#ef4444"/><rect x="700" y="300" width="150" height="70" rx="8" fill="#f59e0b"/><rect x="110" y="250" width="70" height="200" rx="8" fill="#22d3ee"/></g>
  <g id="street"><rect y="560" width="960" height="80" fill="#0f172a"/><circle cx="220" cy="560" r="34" fill="#f472b6"/><circle cx="560" cy="566" r="30" fill="#38bdf8"/></g>
</svg>`
const logo = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400"><circle cx="200" cy="200" r="150" fill="#f59e0b"/><circle cx="200" cy="200" r="70" fill="none" stroke="#1d4ed8" stroke-width="28"/></svg>`
const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

/** A raster copy, so the editor treats the picture as an ordinary image. */
async function rasterize(svg: string, width: number, height: number): Promise<string> {
  const image = new Image()
  image.src = svgUrl(svg)
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d')!.drawImage(image, 0, 0, width, height)
  return canvas.toDataURL('image/png')
}

const sign: AiSelection = { ...selectionFromBox('sign', 'neon sign', { x: 380, y: 170, width: 90, height: 230 }), note: 'make it glow brighter' }
const moved: AiSelection = {
  ...selectionFromBox('lamp', 'yellow billboard', { x: 700, y: 300, width: 150, height: 70 }),
  action: 'transform',
  target: { x: 560, y: 400, width: 225, height: 105, rotation: Math.PI / 12 },
}
const recoloured: AiSelection = { ...selectionFromBox('cyan', 'cyan sign', { x: 110, y: 250, width: 70, height: 200 }), action: 'color', color: '#22c55e' }
const removed: AiSelection = { ...selectionFromBox('ball', 'pink umbrella', { x: 186, y: 526, width: 68, height: 68 }), action: 'delete' }
const extracted: AiSelection = { ...selectionFromBox('moon', '', { x: 754, y: 64, width: 92, height: 92 }), action: 'extract' }
const marked: AiEditDocument = { ...EMPTY_AI_DOCUMENT, selections: [sign] }
const combined: AiEditDocument = { ...EMPTY_AI_DOCUMENT, selections: [sign, moved, removed, extracted, recoloured] }
const masked: AiEditDocument = {
  ...EMPTY_AI_DOCUMENT,
  strokes: [
    { id: 'a', size: 70, erase: false, points: [{ x: 120, y: 120 }, { x: 220, y: 90 }, { x: 320, y: 130 }, { x: 420, y: 100 }] },
    { id: 'b', size: 30, erase: true, points: [{ x: 250, y: 100 }, { x: 300, y: 118 }] },
  ],
  removeBackground: true,
}

/** Generate runs against a fixture media API; Send to Agent shows the request it would stage instead of touching a session. */
function Example(props: ImageAIEditorProps) {
  const [handed, setHanded] = useState<{ submission: AiEditSubmission } | null>(null)
  if (handed) {
    const { submission } = handed
    return (
      <div className="flex h-screen flex-col gap-3 overflow-auto bg-background p-6 text-sm" data-testid="ai-editor-handed">
        <div className="font-medium">Staged for the agent</div>
        <pre className="whitespace-pre-wrap rounded-lg border border-border bg-muted/40 p-3 text-xs">
          {buildAiEditPrompt({ ...submission, images: { original: JSON.stringify(props.name), guide: submission.guide && JSON.stringify(submission.guide.name), mask: submission.mask && JSON.stringify(submission.mask.name) } })}
        </pre>
        <div className="flex flex-wrap gap-3">
          {[submission.guide, submission.mask].map((image) => image && (
            <figure key={image.name} className="flex flex-col gap-1">
              <img src={`data:${image.mimeType};base64,${image.base64}`} alt={image.name} className="max-h-80 rounded border border-border" />
              <figcaption className="text-xs text-muted-foreground">{image.name}</figcaption>
            </figure>
          ))}
        </div>
      </div>
    )
  }
  return <ImageAIEditor {...props} onSendToAgent={async (submission) => { setHanded({ submission }); return false }} />
}

const meta = {
  title: 'Chat/ImageAIEditor',
  component: ImageAIEditor,
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    mockIpc('app', 'getMediaServerPort', async () => 6006)
    return installMediaFixture('image')
  },
  loaders: [async () => ({ street: await rasterize(street, 960, 640), logo: await rasterize(logo, 400, 400) })],
  decorators: [(Story) => <div className="h-screen w-full"><Story /></div>],
  render: (args, { loaded }) => <Example {...args} src={args.src || loaded.street} />,
  args: { src: '', name: 'street.png', session: storyTarget, onSendToAgent: async () => false, onClose: () => {} },
} satisfies Meta<typeof ImageAIEditor>
export default meta

type Story = StoryObj<typeof meta>
/** Nothing marked yet: the composer stays off until there is a mark or an instruction. */
export const Empty: Story = {}
/** One named target with a note. Click it to open its panel. */
export const Marked: Story = { args: { initialDocument: marked } }
/**
 * One target per task: described, moved, removed (its red chip under the box), extracted and recoloured.
 * Each mark is a chip inside the prompt, which shows no placeholder beside them.
 */
export const Combined: Story = {
  args: { initialDocument: combined },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const prompt = await canvas.findByTestId('image-prompt')
    await expect(await within(prompt).findAllByTestId('ai-editor-mark-chip')).toHaveLength(5)
    await expect(prompt.querySelector('.is-empty')).toBeNull()
    await expect(canvas.getAllByTestId('ai-delete-chip')).toHaveLength(1)
  },
}
/** Picking a target again, here from its chip, shows what it asks for; a click opens its menu and × discards it. */
export const PickedTarget: Story = {
  args: { initialDocument: combined },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const chip = (await canvas.findAllByTestId('ai-editor-mark-chip'))[1]!
    await userEvent.click(chip)
    await expect(await canvas.findByTestId('ai-selection-summary')).toHaveTextContent(chip.textContent!)
  },
}
/** A picked removal swaps its red chip on the stage for a red summary. */
export const PickedRemoval: Story = {
  args: { initialDocument: combined },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click((await canvas.findAllByTestId('ai-editor-mark-chip'))[2]!)
    await expect(await canvas.findByTestId('ai-selection-summary')).toHaveClass('bg-destructive')
    await expect(canvas.queryByTestId('ai-delete-chip')).toBeNull()
  },
}
/** Opens the menu of the target behind the chip at `index`, as a click on its summary does. */
async function openMenu(canvasElement: HTMLElement, index: number) {
  const canvas = within(canvasElement)
  await userEvent.click((await canvas.findAllByTestId('ai-editor-mark-chip'))[index]!)
  await userEvent.click(await canvas.findByTestId('ai-selection-open'))
  return canvas.findByTestId('ai-selection-panel')
}
/** Describe: only the note field, with Done inside it. */
export const DescribeMenu: Story = {
  args: { initialDocument: combined },
  play: async ({ canvasElement }) => {
    const panel = within(await openMenu(canvasElement, 0))
    await expect(panel.getByTestId('ai-selection-note')).toHaveValue('make it glow brighter')
    await expect(panel.getAllByTestId('ai-selection-confirm')).toHaveLength(1)
    await expect(panel.queryByTestId('ai-selection-colors')).toBeNull()
  },
}
/** Transform: the handles are live and the readout with reset and Done replaces any text field. */
export const TransformMenu: Story = {
  args: { initialDocument: combined },
  play: async ({ canvasElement }) => {
    const panel = within(await openMenu(canvasElement, 1))
    await expect(panel.getByTestId('ai-selection-transform')).toHaveTextContent('150%')
    await expect(panel.queryByTestId('ai-selection-note')).toBeNull()
    await expect(await within(canvasElement).findByTestId('ai-handle-rotate')).toBeInTheDocument()
  },
}
/** Extract: Done sits in the name field. */
export const ExtractMenu: Story = {
  args: { initialDocument: combined },
  play: async ({ canvasElement }) => {
    const panel = within(await openMenu(canvasElement, 3))
    await expect(panel.queryByTestId('ai-selection-note')).toBeNull()
    await expect(panel.getByTestId('ai-selection-confirm')).toBeInTheDocument()
  },
}
/** Colour: Done sits in the swatches. */
export const ColorMenu: Story = {
  args: { initialDocument: combined },
  play: async ({ canvasElement }) => {
    const panel = within(await openMenu(canvasElement, 4))
    await expect(within(panel.getByTestId('ai-selection-colors')).getByTestId('ai-selection-confirm')).toBeInTheDocument()
    await expect(panel.queryByTestId('ai-selection-note')).toBeNull()
  },
}
/** Types an instruction and drops a picture on the prompt, which appends its chip after the words. */
async function mentionDroppedPicture(canvasElement: HTMLElement) {
  const prompt = await within(canvasElement).findByTestId('image-prompt')
  await userEvent.click(within(prompt).getByRole('textbox'))
  await userEvent.keyboard('Paint it in the colours of')
  // A native event: fireEvent copies only a DataTransfer's own properties, which it has none of.
  const data = new DataTransfer()
  data.items.add(new File([Uint8Array.from(atob(PNG_ATTACHMENT.base64), (c) => c.charCodeAt(0))], 'palette.png', { type: 'image/png' }))
  prompt.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }))
  await expect(await within(prompt).findByRole('button', { name: /palette\.png/ })).toBeVisible()
}
/**
 * A picture dropped on the composer becomes a chip in the prompt where the words mention it;
 * the agent's request names it by its file name.
 */
export const ReferenceInPrompt: Story = {
  args: { initialDocument: marked },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await mentionDroppedPicture(canvasElement)
    await userEvent.hover(canvas.getByTestId('media-send'))
    await userEvent.click(await within(document.body).findByRole('menuitemradio', { name: new RegExp(i18n.t('mediaComposer.runAgent')) }))
    await userEvent.click(await canvas.findByRole('button', { name: i18n.t('mediaComposer.sendToAgent') }))
    const handed = await canvas.findByTestId('ai-editor-handed')
    await waitFor(() => expect(handed).toHaveTextContent('Paint it in the colours of "palette.png"'))
    await expect(handed.textContent).not.toMatch(/[\uE000\uE001]/)
  },
}
/** Generating here names the dropped picture by its place among the references, after the original and the guide. */
export const GenerateWithReference: Story = {
  args: { initialDocument: marked },
  play: async ({ canvasElement }) => {
    const generate = spyOn(window.environment, 'mediaGenerate')
    await mentionDroppedPicture(canvasElement)
    await userEvent.click(within(canvasElement).getByRole('button', { name: i18n.t('mediaComposer.generate') }))
    await waitFor(() => expect(generate).toHaveBeenCalledTimes(1))
    const request = generate.mock.calls[0]![0]
    const references = request.references ?? []
    // The original, the guide, then the picture.
    await expect(references).toHaveLength(3)
    await expect(references[2]).toEqual(expect.objectContaining({ name: 'palette.png' }))
    await expect(references[2]).not.toHaveProperty('id')
    await expect(request.prompt).toContain('Instruction: target 1 Paint it in the colours of the third image')
    await expect(request.prompt).not.toMatch(/[\uE000\uE001]/)
  },
}
/** Remove Background and Attach Guide sit in More Settings; ratio and size stay on the toolbar. */
export const Options: Story = {
  args: { initialDocument: masked },
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: i18n.t('mediaComposer.moreSettings') }))
    const panel = within(document.body)
    await expect(await panel.findByRole('switch', { name: i18n.t('chat.imageAiEditor.removeBackground') })).toBeChecked()
    await expect(panel.getByRole('switch', { name: i18n.t('chat.imageAiEditor.attachGuide') })).toBeChecked()
  },
}
/** A brushed mask with an erased strip, and the background switched off. */
export const Masked: Story = { args: { initialDocument: masked } }
/** An SVG source lists its layers: hide them or turn one into a target. */
export const SvgLayers: Story = { args: { src: svgUrl(street), name: 'street.svg' } }
/** Transparent pixels sit on a checkerboard. */
export const Transparent: Story = { render: (args, { loaded }) => <Example {...args} src={loaded.logo} name="logo.png" /> }
export const Narrow: Story = {
  args: { initialDocument: combined },
  decorators: [(Story) => <div className="h-screen w-[520px] max-w-full"><Story /></div>],
}
export const LoadFailed: Story = { args: { src: 'data:image/png;base64,AAAA', name: 'broken.png' } }
/** Generate runs the marks through the chosen model and shows the results in the composer. */
export const Generated: Story = {
  args: { initialDocument: combined },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const generate = await canvas.findByRole('button', { name: i18n.t('mediaComposer.generate') })
    await expect(generate).toBeEnabled()
    await userEvent.click(generate)
    await expect(await canvas.findByRole('img', { name: 'generated-1.png' })).toBeInTheDocument()
  },
}
/** No session to deliver to: Generate is off and says why; Send to Agent still works. */
export const NoSession: Story = { args: { initialDocument: marked, session: undefined } }
/** The model catalog failed to load. */
export const ModelsUnavailable: Story = { args: { initialDocument: marked }, beforeEach: () => installMediaFixture('image', 'error') }
