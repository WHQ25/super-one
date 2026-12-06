import { expect, test } from '@jest/globals'
import { act, renderHook } from '@testing-library/react-native'
import type { RelayClient } from '@superone/relay-client'
import type { RemoteHarnessOption } from '@superone/shared/agent-types'
import { useEnvironmentHarnessOptions } from './use-environment-harness-options'

const desktop: RemoteHarnessOption[] = [{ key: 'claude', provider: 'claude', acpAgentId: null, label: 'Claude Code' }]
const node: RemoteHarnessOption[] = [{ key: 'codex', provider: 'codex', acpAgentId: null, label: 'Codex' }]

test('follows the selected device, standing in with the desktop list until the device answers', async () => {
  let answer: (value: unknown) => void = () => {}
  const client = { environmentId: 'desk', rpc: () => new Promise((resolve) => { answer = resolve }) } as unknown as RelayClient
  const { result, rerender } = await renderHook(
    ({ environmentId }: { environmentId: string }) => useEnvironmentHarnessOptions(client, environmentId, desktop),
    { initialProps: { environmentId: 'desk' } },
  )
  await act(async () => {})
  expect(result.current).toEqual({ options: desktop, ready: true })

  await rerender({ environmentId: 'node' })
  expect(result.current).toEqual({ options: desktop, ready: false })
  await act(async () => { answer({ options: node }) })
  expect(result.current).toEqual({ options: node, ready: true })

  await rerender({ environmentId: 'desk' })
  await act(async () => {})
  expect(result.current).toEqual({ options: desktop, ready: true })
})
