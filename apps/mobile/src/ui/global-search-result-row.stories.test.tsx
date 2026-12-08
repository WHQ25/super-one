import { expect, test } from '@jest/globals'
import { render, screen, within } from '@testing-library/react-native'
import { GlobalSearchResultRow } from './global-search-result-row'
import stories, { ExactRefTag, NarrowLongNames, SingleEnvironment, TagOverflow, TagPrefixHit } from './global-search-result-row.stories'

const meta = () => within(screen.getByTestId('global-search-row-meta-st-1'))

test('result row stories use the production row', () => {
  expect(stories.component).toBe(GlobalSearchResultRow)
})

test('shows project and environment chips without tags', async () => {
  await render(stories.render({}))
  expect(meta().getByText('super-one')).toBeTruthy()
  expect(meta().getByText('Linux Node')).toBeTruthy()
})

test('puts the hit tag first and highlights the hit prefix', async () => {
  await render(stories.render({ ...TagPrefixHit.args }))
  // The highlighted prefix renders as its own nested text node.
  expect(meta().getByText('mob')).toBeTruthy()
  const tree = JSON.stringify(screen.toJSON())
  expect(tree.indexOf('"mob"')).toBeGreaterThan(-1)
  expect(tree.indexOf('"mob"')).toBeLessThan(tree.indexOf('"search"'))
})

test('a ref query hits its tag whole', async () => {
  await render(stories.render({ ...ExactRefTag.args }))
  expect(meta().getByText('pr-426')).toBeTruthy()
})

test('collapses tags past three into +N with hits kept visible', async () => {
  await render(stories.render({ ...TagOverflow.args }))
  expect(meta().getByText('pairing')).toBeTruthy()
  expect(meta().getByText('+2')).toBeTruthy()
})

test('omits the environment chip for a single environment', async () => {
  await render(stories.render({ ...SingleEnvironment.args }))
  expect(meta().queryByText('Linux Node')).toBeNull()
})

test('renders long names on a narrow row', async () => {
  await render(stories.render({ ...NarrowLongNames.args }))
  expect(meta().getByText('a-rather-long-tag-name')).toBeTruthy()
})
