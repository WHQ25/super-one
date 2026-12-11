import { useMemo } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { mockIpc } from '../../../../../../.storybook/mock-ipc'
import { CodexRealtimeVoicePreference } from './CodexRealtimeVoicePreference'

const VOICES = [
  'juniper', 'maple', 'spruce', 'ember', 'vale', 'breeze', 'arbor', 'sol', 'cove',
  'aube', 'bubbie', 'haetsal', 'hanul', 'himari', 'leher', 'miko', 'neer', 'porto',
  'rindo', 'rio', 'rivage', 'selva', 'sonna', 'tinta', 'viola',
]

const VOICE_GROUPS: Record<string, string[]> = {
  'American English': ['juniper', 'maple', 'spruce', 'ember', 'breeze', 'sol', 'cove', 'bubbie'],
  'British English': ['arbor', 'vale'],
  'Brazilian Portuguese': ['viola', 'rio'],
  French: ['aube', 'rivage'], German: ['miko', 'sonna'], Hindi: ['leher', 'neer'],
  Japanese: ['rindo', 'himari'], Korean: ['haetsal', 'hanul'], 'Mexican Spanish': ['tinta'],
}
const ACCENTS = Object.fromEntries(Object.entries(VOICE_GROUPS).flatMap(([accent, voices]) => voices.map((voice) => [voice, accent])))

// Six seconds of offline silence exercises the real audio lifecycle without live services.
function silentSample(): string {
  const bytes = new Uint8Array(44 + 8_000 * 2 * 6)
  const view = new DataView(bytes.buffer)
  const text = (offset: number, value: string) => Array.from(value).forEach((char, index) => { bytes[offset + index] = char.charCodeAt(0) })
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, 8_000, true); view.setUint32(28, 16_000, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  text(36, 'data'); view.setUint32(40, bytes.length - 44, true)
  return `data:audio/wav;base64,${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))}`
}
const SAMPLE = silentSample()
type State = 'ready' | 'loading' | 'signed-out' | 'write-error' | 'previews-empty' | 'playback-error'

function voiceName(voice: string): string {
  return `${voice[0].toUpperCase()}${voice.slice(1)}`
}

function Preview({ state = 'ready', disabled = false, width = 640 }: {
  state?: State; disabled?: boolean; width?: number
}) {
  useMemo(() => {
    let attempts = 0
    mockIpc('app', 'codexReadVoiceSettings', async () => {
      if (state === 'loading') return new Promise(() => {})
      if (state === 'signed-out' && attempts++ === 0) throw new Error('ChatGPT authentication required for voice settings')
      return {
        selected: 'cove',
        voices: VOICES.map((voice) => ({
          voice,
          name: voiceName(voice),
          accent: ACCENTS[voice],
          previewUrl: voice === 'porto' || state === 'previews-empty'
            ? undefined
            : state === 'playback-error' ? 'data:audio/wav;base64,AAAA' : SAMPLE,
        })),
      }
    })
    mockIpc('app', 'codexWriteVoiceSettings', async () => {
      if (state === 'write-error') throw new Error('Unable to save the voice. Try again.')
    })
  }, [state])
  return <div className="rounded-lg border bg-background text-foreground" style={{ width, maxWidth: '100%' }}>
    <CodexRealtimeVoicePreference projectPath={null} accountKey="codex-account:default" disabled={disabled} />
  </div>
}

const meta = {
  title: 'Settings/CodexRealtimeVoicePreference', component: CodexRealtimeVoicePreference,
  parameters: { layout: 'padded' }, args: { projectPath: null, accountKey: null },
} satisfies Meta<typeof CodexRealtimeVoicePreference>
export default meta
type Story = StoryObj<typeof meta>

const expand: NonNullable<Story['play']> = async ({ canvasElement }) => {
  await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Cove' }))
}

export const AccountVoices: Story = {
  render: () => <Preview />,
  play: async (context) => {
    await expand(context)
    const canvas = within(context.canvasElement)
    const body = within(context.canvasElement.ownerDocument.body)
    const menu = await body.findByRole('dialog')
    await expect(within(menu).getByRole('button', { name: 'Preview Porto' })).toBeDisabled()
    await userEvent.click(within(menu).getByRole('button', { name: 'Miko' }))
    await expect(await canvas.findByRole('button', { name: 'Miko' })).toBeEnabled()
    await expect(body.queryByRole('dialog')).not.toBeInTheDocument()
  },
}
export const Expanded: Story = { render: () => <Preview />, play: expand }
export const Loading: Story = { render: () => <Preview state="loading" /> }
export const Disabled: Story = { render: () => <Preview disabled /> }
export const SignedOutRetry: Story = {
  render: () => <Preview state="signed-out" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByRole('button', { name: 'Voices unavailable' })).toBeDisabled()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByRole('button', { name: 'Cove' })).toBeEnabled()
  },
}
export const WriteError: Story = {
  render: () => <Preview state="write-error" />,
  play: async (context) => {
    await expand(context)
    const canvas = within(context.canvasElement)
    const body = within(context.canvasElement.ownerDocument.body)
    await userEvent.click(within(await body.findByRole('dialog')).getByRole('button', { name: 'Miko' }))
    // The failure toast renders in the app shell; here the picker stays open on the old voice.
    await new Promise((resolve) => setTimeout(resolve, 100))
    await expect(body.getByRole('dialog')).toBeInTheDocument()
    await expect(canvas.getByRole('button', { name: 'Cove' })).toBeInTheDocument()
  },
}
export const NoPreviews: Story = { render: () => <Preview state="previews-empty" />, play: expand }
export const Playback: Story = {
  render: () => <Preview />,
  play: async (context) => {
    await expand(context)
    const body = within(context.canvasElement.ownerDocument.body)
    const button = await body.findByRole('button', { name: 'Preview Cove' })
    await expect(button).toBeEnabled()
    await userEvent.click(button)
    await expect(body.getByRole('button', { name: 'Stop Cove Preview' })).toHaveAttribute('aria-pressed', 'true')
  },
}
export const PlaybackError: Story = {
  render: () => <Preview state="playback-error" />,
  play: async (context) => {
    await expand(context)
    const body = within(context.canvasElement.ownerDocument.body)
    await userEvent.click(await body.findByRole('button', { name: 'Preview Cove' }))
    await expect(await body.findByRole('alert')).toHaveTextContent('Preview could not play')
  },
}
export const NarrowExpanded: Story = {
  render: () => <Preview width={320} />, play: expand,
}
