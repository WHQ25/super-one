import { useEffect } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { useBrowserStore } from '@/stores/browser'
import { useBrowserProfilesStore } from '@/stores/browser-profiles'
import { BrowserProfileIndicator } from './BrowserProfileIndicator'

const PROFILES = [
  { id: 'default', name: 'Default', shareWithAgent: true },
  { id: 'a1b2c3d4', name: 'Work', shareWithAgent: false },
]

function IndicatorScene({ profileId, narrow = false }: { profileId: string; narrow?: boolean }) {
  useEffect(() => {
    const before = useBrowserProfilesStore.getState()
    useBrowserProfilesStore.setState({ loaded: true, enabled: true, profiles: PROFILES, userDefaultProfileId: 'default', agentDefaultProfileId: 'default' })
    useBrowserStore.getState().ensure('browser-story', 'https://example.com', 'session-story', profileId)
    return () => {
      useBrowserStore.getState().remove('browser-story')
      useBrowserProfilesStore.setState({ loaded: before.loaded, enabled: before.enabled, profiles: before.profiles, userDefaultProfileId: before.userDefaultProfileId, agentDefaultProfileId: before.agentDefaultProfileId })
    }
  }, [profileId])
  return (
    <div className={narrow ? 'flex w-[280px] justify-end p-6' : 'flex w-[420px] justify-end p-6'}>
      <BrowserProfileIndicator browserId="browser-story" isHome={false} />
    </div>
  )
}

const meta = {
  title: 'Browser/BrowserProfileIndicator',
  component: IndicatorScene,
} satisfies Meta<typeof IndicatorScene>

export default meta
type Story = StoryObj<typeof meta>

export const UserProfile: Story = { args: { profileId: 'default' } }

export const PrivateProfile: Story = { args: { profileId: 'a1b2c3d4' } }

/** A tab a bot opened: its profile is the bot's own, named as such and not as the first of the user's profiles. */
export const BotProfile: Story = {
  args: { profileId: 'bot-4f2a9c1e-0000-4000-8000-000000000000' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: 'Bot profile' }))
    const card = within(document.body)
    await expect(await card.findByText(/This bot's own sign-ins/)).toBeVisible()
  },
}

export const BotProfileNarrow: Story = { ...BotProfile, args: { ...BotProfile.args, narrow: true } }
