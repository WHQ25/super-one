import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ReactElement } from 'react'
import { expect, userEvent, within } from 'storybook/test'
import { BUILTIN_PLATFORMS, type ConsumerBinding, type Credential } from '@superone/shared/platform-registry'
import { mockIpc } from '../../../../../.storybook/mock-ipc'
import { JevFastLoopSetting } from './JevFastLoopSetting'

const platforms = BUILTIN_PLATFORMS.filter((platform) => ['typesafe', 'openai', 'gemini'].includes(platform.id))

function credential(partial: Pick<Credential, 'id' | 'platformId' | 'name' | 'overrides'>): Credential {
  return { planId: 'api', secret: '', notes: '', sortOrder: 0, ...partial }
}

const JEV = credential({
  id: 'jev', platformId: 'typesafe', name: 'Jev',
  overrides: { systemone: { models: [{ id: 'jev-1.13.0', name: 'Jev 1.13', tasks: ['decision'] }] } },
})
const OPENAI = credential({
  id: 'oa', platformId: 'openai', name: 'Work',
  overrides: { decisions: { models: [{ id: 'gpt-6-luna', name: 'GPT-6 Luna (Decisions)', tasks: ['decision'] }] } },
})
/** A key with chat models only: it must not be offered. */
const CHAT_ONLY = credential({ id: 'chat', platformId: 'openai', name: 'Chat only', overrides: {} })

let settings = { jevFastLoopEnabled: false }
let credentials: Credential[] = []
let bindings: ConsumerBinding[] = []

/** Registered per story because the preview resets IPC mocks. The row reads this machine's keys over IPC, not the store. */
function mockStoryIpc(): void {
  mockIpc('app', 'getAppSettings', async () => settings)
  mockIpc('app', 'saveAppSettings', async (patch: unknown) => {
    settings = { ...settings, ...(patch as Partial<typeof settings>) }
    return settings
  })
  mockIpc('app', 'listPlatforms', async () => platforms)
  mockIpc('app', 'listCredentials', async () => credentials)
  mockIpc('app', 'listBindings', async () => bindings)
  mockIpc('app', 'setBinding', async (binding: unknown) => { bindings = [binding as ConsumerBinding] })
}

/** The rows read their state on mount, so a story seeds it during render — before that effect runs. */
function seed(enabled: boolean, keys: Credential[] = [], binding?: ConsumerBinding) {
  return (Story: () => ReactElement) => {
    settings = { jevFastLoopEnabled: enabled }
    credentials = keys
    bindings = binding ? [binding] : []
    return <Story />
  }
}

const meta: Meta<typeof JevFastLoopSetting> = {
  title: 'Settings/JevFastLoop',
  beforeEach: mockStoryIpc,
  component: JevFastLoopSetting,
  parameters: { layout: 'padded' },
  decorators: [
    // The component renders card rows; wrap it in the same bordered card General uses.
    (Story) => (
      <div className="mx-auto max-w-3xl rounded-lg border border-border">
        <div className="border-b border-border px-4 py-2">
          <p className="text-xs font-medium text-muted-foreground">Experimental</p>
        </div>
        <Story />
      </div>
    ),
  ],
}

export default meta
type Story = StoryObj<typeof JevFastLoopSetting>

/** Off — a plain toggle; the provider row appears only while the loop is on. */
export const Disabled: Story = { decorators: [seed(false, [JEV])] }

/** On with no key that has a decision model enabled — the row says so and points at Providers. */
export const NoDecisionModel: Story = { decorators: [seed(true, [CHAT_ONLY])] }

/** On and unbound — the first key with a decision model is the one in use. */
export const Enabled: Story = { decorators: [seed(true, [JEV, OPENAI, CHAT_ONLY])] }

/** Bound to one vendor; choosing another key rebinds the loop. */
export const SwitchProvider: Story = {
  decorators: [seed(true, [JEV, OPENAI, CHAT_ONLY], { consumer: 'decision', credentialId: 'jev' })],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: /TypeSafe/ }))
    const items = await within(canvasElement.ownerDocument.body).findAllByRole('menuitem')
    // The chat-only key is not offered.
    await expect(items).toHaveLength(2)
    await userEvent.click(items[1])
    await expect(bindings).toEqual([{ consumer: 'decision', credentialId: 'oa' }])
  },
}

/** Narrow card: the description wraps and the trigger keeps its width. */
export const Narrow: Story = {
  decorators: [
    seed(true, [JEV, OPENAI]),
    (Story) => <div style={{ width: 360 }}><Story /></div>,
  ],
}
