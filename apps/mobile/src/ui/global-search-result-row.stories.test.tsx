import { expect, test } from '@jest/globals'
import { render, screen, within } from '@testing-library/react-native'
import { GlobalSearchResultRow } from './global-search-result-row'
import stories, {
  ExactRefTag, FileNarrowLongNames, FileResult, FileSingleEnvironment, ManyTagsWrap, NarrowLongNames, SessionMessage,
  SessionMessageNarrowLongNames, SingleEnvironment, TagPrefixHit,
} from './global-search-result-row.stories'

const meta = (key = 'st-1') => within(screen.getByTestId(`global-search-row-meta-${key}`))
const tags = () => within(screen.getByTestId('global-search-row-tags-st-1'))

test('result row stories use the production row', () => {
  expect(stories.component).toBe(GlobalSearchResultRow)
})

test('shows project and environment chips on their own line without tags', async () => {
  await render(stories.render({}))
  expect(meta().getByText('super-one')).toBeTruthy()
  expect(meta().getByText('Linux Node')).toBeTruthy()
  expect(screen.queryByTestId('global-search-row-tags-st-1')).toBeNull()
})

test('puts the hit tag first and highlights the hit prefix', async () => {
  await render(stories.render({ ...TagPrefixHit.args }))
  // The highlighted prefix renders as its own nested text node.
  expect(tags().getByText('mob')).toBeTruthy()
  const tree = JSON.stringify(screen.toJSON())
  expect(tree.indexOf('"mob"')).toBeGreaterThan(-1)
  expect(tree.indexOf('"mob"')).toBeLessThan(tree.indexOf('"search"'))
})

test('a ref query hits its tag whole', async () => {
  await render(stories.render({ ...ExactRefTag.args }))
  expect(tags().getByText('pr-426')).toBeTruthy()
})

test('shows every tag on a wrapping line instead of collapsing to +N', async () => {
  await render(stories.render({ ...ManyTagsWrap.args }))
  for (const tag of ['mesh', 'relay', 'mobile', 'pairing', 'issue-12', 'transport', 'bug-fix']) {
    expect(tags().getByText(tag)).toBeTruthy()
  }
  expect(screen.queryByText(/^\+\d+$/)).toBeNull()
})

test('omits the environment chip for a single environment', async () => {
  await render(stories.render({ ...SingleEnvironment.args }))
  expect(meta().queryByText('Linux Node')).toBeNull()
})

test('renders long names on a narrow row', async () => {
  await render(stories.render({ ...NarrowLongNames.args }))
  expect(tags().getByText('a-rather-long-tag-name-that-cannot-fit-on-one-narrow-row')).toBeTruthy()
})

test('a message hit shows the session name, then project and environment on their own line', async () => {
  await render(stories.render({ ...SessionMessage.args }))
  expect(within(screen.getByTestId('global-search-row-sc-1')).getByText('Refactor relay pairing')).toBeTruthy()
  expect(meta('sc-1').getByText('super-one')).toBeTruthy()
  expect(meta('sc-1').getByText('Linux Node')).toBeTruthy()
})

test('a file hit shows project and environment on their own line', async () => {
  await render(stories.render({ ...FileResult.args }))
  expect(meta('f-1').getByText('super-one')).toBeTruthy()
  expect(meta('f-1').getByText('Linux Node')).toBeTruthy()
})

test('a file hit shows only the project for a single environment', async () => {
  await render(stories.render({ ...FileSingleEnvironment.args }))
  expect(meta('f-1').getByText('super-one')).toBeTruthy()
  expect(meta('f-1').queryByText('Linux Node')).toBeNull()
})

test.each([
  ['sc-1', SessionMessageNarrowLongNames.args],
  ['f-1', FileNarrowLongNames.args],
] as const)('keeps long project and environment names on the %s location line when narrow', async (key, args) => {
  await render(stories.render({ ...args }))
  expect(meta(key).getByText('a-very-long-project-name-that-needs-to-truncate')).toBeTruthy()
  expect(meta(key).getByText('Linux build node in the lab')).toBeTruthy()
})
