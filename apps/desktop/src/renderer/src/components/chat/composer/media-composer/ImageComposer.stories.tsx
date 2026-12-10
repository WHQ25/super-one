import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import i18n from 'i18next'
import { mockIpc } from '../../../../../../../.storybook/mock-ipc'
import { ChatComposerShell } from '../ChatComposerShell'
import { ImageComposer } from './ImageComposer'
import { LONG_PROMPT, MediaComposerStory, imageResult, storyReference, type MediaStoryArgs } from './media-composer-story-fixtures'
import { promptToken } from './prompt-tokens'

/** Mocks every story in this file uses; registered per story because the preview resets them. */
function mockStoryIpc(): void {
  mockIpc('app', 'getMediaServerPort', async () => 6006)
  mockIpc('app', 'connectClaude', async () => ({ models: [], account: {}, slashCommands: [], skills: [], commands: [], agents: [], outputStyles: [] }))
  mockIpc('app', 'getModelCatalog', async () => ({ providers: [] }))
  mockIpc('app', 'getScheduledSend', async () => null)
  mockIpc('app', 'collaborationMailbox', Object.assign(() => {}, { list: async () => [], onChanged: () => () => {} }))
  for (const method of ['listPlatforms', 'listCredentials', 'listBindings', 'claudeListAccounts']) mockIpc('app', method, async () => [])
}

const meta = {
  title: 'Chat/Media Composer/ImageComposer',
  beforeEach: mockStoryIpc,
  render: args => <MediaComposerStory kind="image" Component={ImageComposer} {...args} />,
  parameters: { layout: 'padded' },
} satisfies Meta<MediaStoryArgs>
export default meta
type Story = StoryObj<typeof meta>

const prompt = 'An orange cat in an astronaut helmet on the Moon, Earth in the sky, film grain'
export const Empty: Story = { args: { value: {} } }
export const EmptyNarrow: Story = { args: { value: {}, width: 360 } }
/** Beside the chat composer, for comparing the two at rest: a one-line placeholder, with no drop zone. */
export const BesideChatComposer: Story = {
  args: { width: 600 },
  render: args => <div className="flex items-end gap-6" style={{ width: (args.width ?? 760) * 2 + 24 }}>
    <div data-testid="default-composer" style={{ width: args.width ?? 760 }}><ChatComposerShell showTodoPopup={false} autoFocusOnMount={false} /></div>
    <MediaComposerStory kind="image" Component={ImageComposer} value={{}} width={args.width} models={args.models} />
  </div>,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await canvas.findByTestId('image-prompt')
    await waitFor(() => expect(canvasElement.querySelector('[data-image-prompt-editor] [data-placeholder]')).toHaveAttribute('data-placeholder', i18n.t('mediaComposer.imagePlaceholder')))
    await expect(canvas.queryByText(i18n.t('mediaComposer.dropReferences'))).not.toBeInTheDocument()
    await waitFor(() => expect(canvasElement.querySelector('[data-chat-input-editor]')).not.toBeNull())
  },
}
export const BesideChatComposerNoModels: Story = { ...BesideChatComposer, args: { width: 600, models: 'empty' } }
export const BesideChatComposerLoadingModels: Story = { ...BesideChatComposer, args: { width: 600, models: 'loading' } }
export const BesideChatComposerModelCatalogError: Story = { ...BesideChatComposer, args: { width: 600, models: 'error' } }
export const Ready: Story = {
  args: { value: { prompt, aspectRatio: '16:9', size: '2K' } },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('button', { name: 'Generate' })).toBeEnabled()
  },
}
export const SeedreamTiers: Story = { args: { value: { prompt, providerId: 'ark', model: 'seedream', size: '4K' } } }
/** References sit in the prompt as picture chips, where the words mention them. */
export const WithReferences: Story = {
  args: { value: { prompt: `The cat from ${promptToken('cat.png')} wearing the helmet in ${promptToken('helmet.png')}, standing on the Moon`, references: [storyReference('cat.png'), storyReference('helmet.png')] } },
  play: async ({ canvasElement }) => {
    const prompt = within(await within(canvasElement).findByTestId('image-prompt'))
    await expect(await prompt.findByRole('button', { name: /cat\.png/ })).toBeVisible()
    await expect(prompt.getByRole('button', { name: /helmet\.png/ })).toBeVisible()
  },
}
/** A prompt of chips alone says nothing to generate. */
export const ReferencesOnly: Story = {
  args: { value: { references: [storyReference('cat.png')] } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await within(await canvas.findByTestId('image-prompt')).findByRole('button', { name: /cat\.png/ })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Generate' })).toBeDisabled()
  },
}
export const AskAgent: Story = {
  args: { value: { prompt, runMode: 'agent', aspectRatio: '1:1' } },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('button', { name: 'Send' })).toBeEnabled()
  },
}
/** Hovering the send button switches what it does; the button itself stays one icon. */
export const SendModeMenu: Story = {
  args: { value: { prompt } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.hover(await canvas.findByTestId('media-send'))
    await userEvent.click(await within(document.body).findByRole('menuitemradio', { name: new RegExp(i18n.t('mediaComposer.runAgent')) }))
    await expect(await canvas.findByRole('button', { name: i18n.t('mediaComposer.sendToAgent') })).toBeEnabled()
    await userEvent.hover(canvas.getByTestId('media-send'))
  },
}
/** Model, ratio and size stay on the toolbar; there is no settings panel without other options. */
export const ToolbarControls: Story = {
  args: { value: { prompt, aspectRatio: '16:9', size: '2K' } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByRole('button', { name: `${i18n.t('mediaComposer.aspectRatio')}: 16:9` })).toBeVisible()
    await expect(canvas.getByRole('button', { name: `${i18n.t('mediaComposer.size')}: 2K` })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: i18n.t('mediaComposer.moreSettings') })).not.toBeInTheDocument()
  },
}
export const Generating: Story = { args: { value: { prompt }, run: { requestId: 'story-request' } } }
export const Results: Story = { args: { value: { prompt, aspectRatio: '1:1' }, run: { result: imageResult } } }
export const Failed: Story = { args: { value: { prompt }, run: { error: 'content_policy_violation: the provider rejected this prompt' } } }
export const NoModels: Story = {
  args: { value: { prompt }, models: 'empty' },
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Model' }))
    const menu = within(within(document.body).getByRole('menu'))
    const settings = menu.getByRole('button', { name: i18n.t('mediaComposer.settings') })
    const refresh = menu.getByRole('button', { name: 'Refresh models' })
    expect(settings.textContent).toBe('')
    expect(settings.getBoundingClientRect().right).toBeLessThanOrEqual(refresh.getBoundingClientRect().left)
  },
}
export const LoadingModels: Story = { args: { value: { prompt }, models: 'loading' } }
export const ModelCatalogError: Story = { args: { value: { prompt }, models: 'error' } }
export const Inactive: Story = { args: { value: { prompt }, active: false } }
export const LongPrompt: Story = { args: { value: { prompt: LONG_PROMPT, references: [storyReference('cat.png')] } } }
export const Narrow: Story = { args: { value: { prompt, references: [storyReference('cat.png')], aspectRatio: '9:16', providerId: 'openai', model: 'gpt-image-1', size: '1024x1536' }, width: 360 } }
