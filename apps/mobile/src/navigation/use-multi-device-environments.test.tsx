import { beforeEach, expect, jest, test } from '@jest/globals'
import { act, renderHook } from '@testing-library/react-native'
import type { RelayClient } from '@superone/relay-client'
import type { EnvironmentListItem } from '@superone/shared/environment/client-view'
import { mutedEnvironmentsKey } from '../multi-device-state'
import { useMultiDeviceEnvironments } from './use-multi-device-environments'
import { readEnvironmentList, readEnvironmentProjects } from './workspace-data'

jest.mock('./workspace-data', () => ({
  readEnvironmentList: jest.fn(),
  readEnvironmentProjects: jest.fn(async () => []),
  readMeshRoster: jest.fn(async () => null),
  resolveMeshNameFromRoster: () => null,
}))

const item = (environmentId: string, kind: 'local' | 'remote'): EnvironmentListItem => ({
  connectionId: kind === 'local' ? 'local' : `conn-${environmentId}`,
  environmentId, label: environmentId, kind, state: 'connected', endpointProfiles: [],
})

beforeEach(() => {
  jest.mocked(readEnvironmentList).mockResolvedValue({
    environmentId: 'env-local',
    environments: [item('env-local', 'local'), item('env-a', 'remote'), item('env-b', 'remote')],
  } as Awaited<ReturnType<typeof readEnvironmentList>>)
  jest.mocked(readEnvironmentProjects).mockClear()
})

function setup(stored: string[] = []) {
  const storage = new Map<string, string>([[mutedEnvironmentsKey('desk'), JSON.stringify(stored)]])
  const kv = { get: async (key: string) => storage.get(key) ?? null, set: async (key: string, value: string) => { storage.set(key, value) } }
  const client = {
    followWorkspace: jest.fn(async (_environmentId: string) => {}),
    stopWorkspace: jest.fn(async (_environmentId: string) => {}),
  }
  return { storage, kv, client, relay: client as unknown as RelayClient }
}

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

test('a host switched off on this phone loses its feed and project reads, and gets them back when switched on', async () => {
  const { storage, kv, client, relay } = setup()
  const { result } = await renderHook(() => useMultiDeviceEnvironments({ client: relay, connected: true, kv, pairingId: 'desk' }))
  await flush()
  expect(client.followWorkspace.mock.calls.map(([id]) => id).sort()).toEqual(['env-a', 'env-b'])

  await act(async () => { result.current.setEnvironmentMuted('env-a', true) })
  expect(client.stopWorkspace).toHaveBeenCalledWith('env-a')
  expect(result.current.buckets.find((bucket) => bucket.environmentId === 'env-a')).toMatchObject({ muted: true, connection: 'offline' })
  expect(storage.get(mutedEnvironmentsKey('desk'))).toBe('["env-a"]')

  jest.mocked(readEnvironmentProjects).mockClear()
  await act(async () => { await result.current.refreshEnvironment('env-a') })
  expect(readEnvironmentProjects).not.toHaveBeenCalled()

  client.followWorkspace.mockClear()
  await act(async () => { result.current.setEnvironmentMuted('env-a', false) })
  await flush()
  expect(client.followWorkspace).toHaveBeenCalledWith('env-a')
  expect(readEnvironmentProjects).toHaveBeenCalledWith(relay, 'env-a', expect.any(Number))
  expect(storage.get(mutedEnvironmentsKey('desk'))).toBe('[]')
})

test('a stored switch-off is never followed, and a muted active host falls back to the local one', async () => {
  const { kv, client, relay } = setup(['env-b'])
  const { result } = await renderHook(() => useMultiDeviceEnvironments({
    client: relay, connected: true, kv, pairingId: 'desk', initialEnvironmentId: 'env-b',
  }))
  await flush()
  expect(client.followWorkspace.mock.calls.map(([id]) => id)).not.toContain('env-b')
  expect(result.current.mutedEnvironmentIds.has('env-b')).toBe(true)
  expect(result.current.activeEnvironmentId).toBe('env-local')
})

test('a host that comes up after the phone connected is followed and read, and the hosts already read are left alone', async () => {
  jest.mocked(readEnvironmentList).mockResolvedValue({
    environmentId: 'env-local',
    environments: [item('env-local', 'local'), { ...item('env-a', 'remote'), state: 'available' }],
  } as Awaited<ReturnType<typeof readEnvironmentList>>)
  const { kv, client, relay } = setup()
  const { result } = await renderHook(() => useMultiDeviceEnvironments({ client: relay, connected: true, kv, pairingId: 'desk' }))
  await flush()
  expect(client.followWorkspace).not.toHaveBeenCalled()
  const local = result.current.buckets.find((bucket) => bucket.environmentId === 'env-local')
  expect(local?.projectsStatus).toBe('ready')

  jest.mocked(readEnvironmentProjects).mockClear()
  jest.mocked(readEnvironmentList).mockResolvedValue({
    environmentId: 'env-local',
    environments: [item('env-local', 'local'), item('env-a', 'remote')],
  } as Awaited<ReturnType<typeof readEnvironmentList>>)
  await act(async () => { await result.current.refreshReachability() })
  await flush()
  expect(client.followWorkspace).toHaveBeenCalledWith('env-a')
  expect(jest.mocked(readEnvironmentProjects).mock.calls.map(([, id]) => id)).toEqual(['env-a'])
  expect(result.current.buckets.find((bucket) => bucket.environmentId === 'env-local')?.projects).toBe(local?.projects)

  jest.mocked(readEnvironmentList).mockResolvedValue({
    environmentId: 'env-local',
    environments: [item('env-local', 'local'), { ...item('env-a', 'remote'), state: 'available' }],
  } as Awaited<ReturnType<typeof readEnvironmentList>>)
  await act(async () => { await result.current.refreshReachability() })
  await flush()
  expect(client.stopWorkspace).toHaveBeenCalledWith('env-a')
  expect(readEnvironmentProjects).toHaveBeenCalledTimes(1)
})

test('a host on the desktop\'s LAN is on the phone\'s only while the phone is there too', async () => {
  jest.mocked(readEnvironmentList).mockResolvedValue({
    environmentId: 'env-local',
    environments: [item('env-local', 'local'), { ...item('env-a', 'remote'), activePath: 'lan' }],
  } as Awaited<ReturnType<typeof readEnvironmentList>>)
  const { kv, relay } = setup()
  const { result, rerender } = await renderHook(
    ({ transport }: { transport: 'lan' | 'relay' }) => useMultiDeviceEnvironments({ client: relay, connected: true, transport, kv, pairingId: 'desk' }),
    { initialProps: { transport: 'relay' as 'lan' | 'relay' } },
  )
  await flush()
  const path = () => result.current.buckets.find((bucket) => bucket.environmentId === 'env-a')?.activePath
  expect(path()).toBe('relay')
  await rerender({ transport: 'lan' })
  expect(path()).toBe('lan')
})
