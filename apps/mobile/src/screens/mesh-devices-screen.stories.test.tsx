import { expect, test } from '@jest/globals'
import { render, screen } from '@testing-library/react-native'
import { MeshDevicesScreen } from './mesh-devices-screen'
import stories, { ActivityLog, DictationUnavailable, DictationUnavailableDark, GrantsMany } from './mesh-devices-screen.stories'

test('device stories use the production screen', () => {
  expect(stories.component).toBe(MeshDevicesScreen)
})

test('renders an unavailable dictation provider', async () => {
  await render(stories.render({ ...stories.args, ...DictationUnavailable.args }))
  expect(screen.getByText('Dictation')).toBeTruthy()
  expect(screen.getByText(/Unavailable/)).toBeTruthy()
})

test('renders the dark dictation story on the production screen', async () => {
  await render(DictationUnavailableDark.render({ ...stories.args, ...DictationUnavailable.args }))
  expect(screen.getByText('Dictation')).toBeTruthy()
  expect(screen.getByText(/Unavailable/)).toBeTruthy()
})

test('tells the chain this device checked apart from the chain the caller reported', async () => {
  await render(stories.render({ ...stories.args, ...ActivityLog.args }))
  expect(screen.getByText('Called by Studio. Reported chain: Phone.')).toBeTruthy()
  expect(screen.getByText('Called by Build Node. Verified chain: Studio → Laptop. Reported chain: Phone.')).toBeTruthy()
  expect(screen.getByText('Called by Phone.')).toBeTruthy()
})

test('renders a grant row for each member', async () => {
  await render(stories.render({ ...stories.args, ...GrantsMany.args }))
  expect(screen.getByText(/Phone · session/)).toBeTruthy()
  expect(screen.getByText(/Travel · session/)).toBeTruthy()
})
