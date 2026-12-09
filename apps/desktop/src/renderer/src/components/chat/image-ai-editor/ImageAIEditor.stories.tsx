import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { expect, userEvent, within } from 'storybook/test'
import i18n from 'i18next'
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
  target: { x: 560, y: 400, width: 225, height: 105, rotation: Math.PI / 12 },
  color: '#22c55e',
}
const removed: AiSelection = { ...selectionFromBox('ball', 'pink umbrella', { x: 186, y: 526, width: 68, height: 68 }), action: 'delete' }
const extracted: AiSelection = { ...selectionFromBox('moon', '', { x: 754, y: 64, width: 92, height: 92 }), action: 'extract' }
const marked: AiEditDocument = { ...EMPTY_AI_DOCUMENT, selections: [sign] }
const combined: AiEditDocument = { ...EMPTY_AI_DOCUMENT, selections: [sign, moved, removed, extracted] }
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
/** Move, resize, rotate and recolour combined; one target removed, one extracted. */
export const Combined: Story = { args: { initialDocument: combined } }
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
