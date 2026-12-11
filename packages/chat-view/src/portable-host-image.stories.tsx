import { useCallback } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ChatMessage, ImageGenerationItem } from '@superone/shared/agent-types'
import { installFakeNativeHost } from './fixtures/native-host'
import { useFakeNativeHost } from './fixtures/use-fake-native-host'
import { PortableHostImage } from './PortableHostImage'
import { PortableMessage } from './PortableMessage'
import { PortableGeneratedMediaGallery } from './PortableMediaGalleries'
import { PortableMarkdown } from './PortableMarkdown'
import { PortableNativeGallery } from './PortableNativeGallery'
import { PortableTurnProvider } from './PortableTurnAdapters'

type HostMode = 'lan' | 'relay' | 'unavailable' | 'slow' | 'pending'

/** A 96×64 PNG drawn on the fly so the story needs no fixture file. */
function samplePng(seed: string): string {
  const canvas = document.createElement('canvas')
  canvas.width = 96
  canvas.height = 64
  const ctx = canvas.getContext('2d')!
  let hue = 0
  for (const ch of seed) hue = (hue * 31 + ch.charCodeAt(0)) % 360
  ctx.fillStyle = `hsl(${hue} 60% 45%)`
  ctx.fillRect(0, 0, 96, 64)
  ctx.fillStyle = 'white'
  ctx.font = '12px system-ui'
  ctx.fillText(seed.split('/').pop() ?? seed, 6, 36)
  return canvas.toDataURL('image/png')
}

/**
 * Stand in for the React Native host: answer `loadImage` the way each transport
 * would. A large relay file answers `confirmRequired` until the request carries
 * `confirmed`; small ones come back as a data URI the way LAN does.
 */
function MockHost({ mode, children }: { mode: HostMode; children: React.ReactNode }) {
  const ready = useFakeNativeHost(useCallback(() => installFakeNativeHost((message, reply) => {
    if (message.action !== 'loadImage') return
    const path = String(message.payload?.path ?? '')
    if (mode === 'unavailable') { reply({ error: 'loadImage is not available on mobile' }); return }
    // Never answers: holds the row in its loading state for review.
    if (mode === 'pending') return
    if (mode === 'relay' && !message.payload?.confirmed) { reply({ result: { ok: true, confirmRequired: true, size: 412_000 } }); return }
    setTimeout(() => reply({ result: { ok: true, dataUri: samplePng(path) } }), mode === 'slow' ? 2500 : 120)
  }), [mode]))
  return ready ? <>{children}</> : null
}

type HostImageStoryProps = React.ComponentProps<typeof PortableHostImage> & { mode: HostMode }

/** The component under a mocked host; `mode` picks how that host answers. */
function HostImageStory({ mode, ...props }: HostImageStoryProps) {
  return <PortableHostImage {...props} />
}

const meta = {
  title: 'Chat/Portable/PortableHostImage',
  component: HostImageStory,
  parameters: { layout: 'padded' },
  argTypes: { mode: { control: 'radio', options: ['lan', 'relay', 'unavailable', 'slow', 'pending'] } },
  decorators: [(Story, context) => (
    <MockHost key={String(context.args.mode)} mode={context.args.mode}>
      <div className="w-[390px] text-sm"><Story /></div>
    </MockHost>
  )],
  args: { mode: 'lan', path: `/Users/me/proj/.superone/screenshots/checkout-${Date.now()}.png`, label: 'Screenshot' },
} satisfies Meta<typeof HostImageStory>

export default meta
type Story = StoryObj<typeof meta>

export const Lan: Story = {
  name: 'LAN · picture appears on its own',
}

export const Relay: Story = {
  name: 'Relay · asks before staging the bytes',
  args: { mode: 'relay', path: `/Users/me/proj/.superone/screenshots/relay-${Date.now()}.png` },
}

export const Unavailable: Story = {
  name: 'Host cannot answer · plain preview chip stays',
  args: { mode: 'unavailable', path: '/Users/me/proj/.superone/screenshots/old-host.png' },
}

export const Slow: Story = {
  name: 'Slow host · skeleton until the bytes land',
  args: { mode: 'slow', path: `/Users/me/proj/.superone/screenshots/slow-${Date.now()}.png` },
}

export const Loading: Story = {
  name: 'Loading · the skeleton on its own',
  args: { mode: 'pending', path: '/Users/me/proj/.superone/screenshots/pending.png' },
}

export const LoadingGalleryTile: Story = {
  name: 'Loading · in a gallery tile',
  args: {
    mode: 'pending',
    path: '/Users/me/proj/media/pending-tile.png',
    className: 'h-48 flex w-40 flex-none flex-col items-center justify-center gap-1.5 overflow-hidden rounded-md border border-border bg-muted/30 p-2 text-center',
  },
}

const GENERATED = (id: string, extra: Partial<ImageGenerationItem> = {}): ImageGenerationItem => ({
  id, type: 'image_generation', status: 'completed', savedPath: `/Users/me/proj/media/${id}-${Date.now()}.png`, ...extra,
})

export const Gallery: Story = {
  name: 'Turn-end gallery · one image, as the desktop block lays it out',
  render: () => (
    <PortableGeneratedMediaGallery
      items={[GENERATED('astronaut', {
        revisedPrompt: 'An astronaut tending a glowing bonsai on the Moon',
        generationMs: 14_320,
        params: [{ key: 'provider', value: 'openai' }, { key: 'model', value: 'gpt-image-1' }, { key: 'size', value: '1024x1536' }],
      })]}
    />
  ),
}

export const GalleryMany: Story = {
  name: 'Turn-end gallery · mixed states; a failed and a pending item keep their slot',
  render: () => (
    <PortableGeneratedMediaGallery
      items={[
        GENERATED('concept-a'),
        GENERATED('concept-b'),
        GENERATED('concept-c'),
        { id: 'failed', type: 'image_generation', status: 'failed', revisedPrompt: 'A prompt the provider refused' },
        { id: 'pending', type: 'image_generation', status: 'in_progress' },
      ]}
    />
  ),
}

export const GalleryRelay: Story = {
  name: 'Turn-end gallery · relay, chips wait for a Load tap',
  args: { mode: 'relay' },
  render: () => <PortableGeneratedMediaGallery items={[GENERATED('relay-a'), GENERATED('relay-b')]} />,
}

/**
 * An Antigravity turn that wakes a finished image subagent with SendMessage. The
 * call's result is only the delivery receipt; the run's new image lands on that
 * result later, and the turn that sent the message shows it.
 */
const RESUMED_SUBAGENT_TURN = {
  id: 'resumed-subagent-turn',
  role: 'assistant',
  providerId: 'acp',
  createdAt: '2026-12-11T04:14:49Z',
  status: 'complete',
  content: [
    { type: 'text', text: 'Asking the image generator to move the headset and keep one phone.' },
    {
      type: 'tool_use',
      toolUseId: 'send-1',
      toolName: 'SendMessage',
      status: 'complete',
      input: JSON.stringify({ to: '10f93791', message: 'Edit the image: keep one phone on the stand and move the headset to the left.' }),
    },
    {
      type: 'tool_result',
      toolUseId: 'send-1',
      summary: 'Message sent to "10f93791".',
      savedImagePaths: [`/Users/me/.gemini/antigravity-cli/brain/8ce8004a/desk_edited-${Date.now()}.jpg`],
    },
    { type: 'text', text: 'Done: one phone on the stand, and the headset now sits on the left.' },
  ],
} as ChatMessage

export const ResumedSubagentGallery: Story = {
  name: 'Turn-end gallery · image a SendMessage woke a finished subagent to save',
  render: () => (
    <PortableMessage message={RESUMED_SUBAGENT_TURN} scheme="dark" pendingPermission={null} isLastAssistant sessionStreaming={false} />
  ),
}

export const NativeWidgetGallery: Story = {
  name: 'widget_show native gallery · agent-titled',
  render: () => (
    <PortableNativeGallery
      payload={{
        kind: 'native',
        nativeType: 'image-gallery',
        title: 'Concept sheet',
        images: [GENERATED('sheet-a'), GENERATED('sheet-b')],
      }}
    />
  ),
}

const MARKDOWN_IMAGES = [
  '**参考图与配方**（每张拼图第一格就是参考图 `pre_zenref_textured`）',
  '',
  `![V2_01 对比：上排基线，下排 A](out/compare/v2_01-${Date.now()}.png)`,
  '',
  `![脸颊 1:1 原像素放大 2 倍：左边基线，右边 A](/Users/me/proj/out/compare/cheek-${Date.now()}.png)`,
  '',
  '结果（ArcFace vs 纹理底图，4 个 seed 的均值）',
].join('\n')

/**
 * The agent cites files it wrote with `![…](path)`; the phone has none of
 * them, so each goes through the same host fetch as a tool screenshot.
 */
function MarkdownImagesStory({ text = MARKDOWN_IMAGES }: { text?: string }) {
  return (
    <PortableTurnProvider scheme="dark" pendingPermission={null} projectPath="/Users/me/proj">
      <PortableMarkdown text={text} isStreaming={false} scheme="dark" />
    </PortableTurnProvider>
  )
}

export const MarkdownLan: Story = {
  name: 'Markdown image · LAN, project-relative and absolute paths both load',
  render: () => <MarkdownImagesStory />,
}

export const MarkdownRelay: Story = {
  name: 'Markdown image · relay, Load button before staging',
  args: { mode: 'relay' },
  render: () => <MarkdownImagesStory />,
}

export const MarkdownUnavailable: Story = {
  name: 'Markdown image · host cannot answer, file-name chip instead of broken alt text',
  args: { mode: 'unavailable' },
  render: () => <MarkdownImagesStory />,
}

export const MarkdownLoading: Story = {
  name: 'Markdown image · skeleton in the paragraph',
  args: { mode: 'pending' },
  render: () => <MarkdownImagesStory />,
}

export const MarkdownDataUri: Story = {
  name: 'Markdown image · inline data URI is not admitted, as on the desktop',
  render: () => <MarkdownImagesStory text={`Inline bytes:\n\n![inline](${samplePng('inline')})`} />,
}
