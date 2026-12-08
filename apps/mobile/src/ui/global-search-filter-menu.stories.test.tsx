import { expect, test } from '@jest/globals'
import { fireEvent, render, screen } from '@testing-library/react-native'
import { GlobalSearchFilterMenu } from './global-search-filter-menu'
import stories, { Empty, EnvironmentSelected, ProjectSelected } from './global-search-filter-menu.stories'

test('filter menu stories use the production menu', () => {
  expect(stories.component).toBe(GlobalSearchFilterMenu)
})

test('opens on Environments with the selection checked and toggles it off', async () => {
  await render(stories.render({ ...EnvironmentSelected.args }))
  expect(screen.queryByTestId('global-search-filter-tab-selected')).toBeNull()
  const option = () => screen.getByTestId('global-search-filter-option-env:env-node')
  expect(option().props.accessibilityState).toMatchObject({ checked: true })
  expect(screen.getByTestId('global-search-filter-option-env:env-off').props.accessibilityState).toMatchObject({ disabled: true })
  await fireEvent.press(option())
  expect(option().props.accessibilityState).toMatchObject({ checked: false })
})

test('opens on Projects when only a project is filtered', async () => {
  await render(stories.render({ ...ProjectSelected.args }))
  expect(screen.getByTestId('global-search-filter-tab-projects').props.accessibilityState).toMatchObject({ selected: true })
  expect(screen.getByTestId('global-search-filter-option-project:env-local:/work/app').props.accessibilityState).toMatchObject({ checked: true })
})

test('shows the empty state without environments', async () => {
  await render(stories.render({ ...Empty.args }))
  expect(screen.getByTestId('global-search-filter-empty')).toBeTruthy()
})
