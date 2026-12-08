import { expect, test } from '@jest/globals'
import { act, renderHook } from '@testing-library/react-native'
import type { RelayClient } from '@superone/relay-client'
import type { RemoteHarnessOption } from '@superone/shared/agent-types'
import type { HarnessEnvironment } from '../environment-harness-options'
import { useEnvironmentHarnessOptions } from './use-environment-harness-options'

const desktop: RemoteHarnessOption[] = [{ key: 'claude', provider: 'claude', acpAgentId: null, label: 'Claude Code' }]
const node: RemoteHarnessOption[] = [{ key: 'codex', provider: 'codex', acpAgentId: null, label: 'Codex' }]
type Props = { environment: HarnessEnvironment; hostOptions: RemoteHarnessOption[] }

test("a described node's list shows at once, with no read", async () => {
  const client = { environmentId: 'desk', rpc: () => { throw new Error('unexpected read') } } as unknown as RelayClient
  const { result, rerender } = await renderHook(
    ({ environment, hostOptions }: Props) => useEnvironmentHarnessOptions(client, environment, hostOptions),
    { initialProps: { environment: { environmentId: 'desk' }, hostOptions: desktop } },
  )
  expect(result.current).toEqual({ options: desktop, ready: true })
  await rerender({ environment: { environmentId: 'node', harnessOptions: node }, hostOptions: desktop })
  expect(result.current).toEqual({ options: node, ready: true })
})

test('an undescribed node never stands in the desktop list while it is read', async () => {
  let answer: (value: unknown) => void = () => {}
  const client = { environmentId: 'desk', rpc: () => new Promise((resolve) => { answer = resolve }) } as unknown as RelayClient
  const { result, rerender } = await renderHook(
    ({ environment, hostOptions }: Props) => useEnvironmentHarnessOptions(client, environment, hostOptions),
    { initialProps: { environment: { environmentId: 'node' }, hostOptions: desktop } },
  )
  expect(result.current).toEqual({ options: [], ready: false })
  await act(async () => { answer({ options: node }) })
  expect(result.current).toEqual({ options: node, ready: true })

  // A reloaded desktop list keeps the node's on screen.
  await rerender({ environment: { environmentId: 'node' }, hostOptions: [...desktop] })
  expect(result.current).toEqual({ options: node, ready: true })

  await rerender({ environment: null, hostOptions: desktop })
  expect(result.current).toEqual({ options: desktop, ready: true })
})
