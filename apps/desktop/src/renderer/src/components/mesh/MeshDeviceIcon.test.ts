import { describe, expect, it } from 'vitest'
import { Monitor, Server, Smartphone } from 'lucide-react'
import { resolveMeshDeviceIcon } from './MeshDeviceIcon'
import {
  AlmaLinuxIcon,
  AndroidBrandIcon,
  AppleMonochromeIcon,
  ArchLinuxIcon,
  CentOSIcon,
  DebianIcon,
  FedoraIcon,
  KaliLinuxIcon,
  LinuxMintIcon,
  LinuxTuxIcon,
  MacRainbowIcon,
  RedHatIcon,
  RockyLinuxIcon,
  UbuntuIcon,
  Windows11Icon,
} from './os-svg-icons'
import type { MeshTreeNode } from './mesh-tree-model'

function makeNode(overrides: Partial<MeshTreeNode>): MeshTreeNode {
  return {
    id: 'test',
    nodeKind: 'mesh-member',
    name: 'Test Node',
    deviceKind: 'node',
    online: true,
    grants: [],
    passedOnGrants: [],
    children: [],
    ...overrides,
  }
}

describe('resolveMeshDeviceIcon', () => {
  it('distinguishes Mac rainbow icon and iOS monochrome Apple icon', () => {
    expect(resolveMeshDeviceIcon(makeNode({ deviceKind: 'mac', name: 'Mac Studio' }))).toBe(MacRainbowIcon)
    expect(resolveMeshDeviceIcon(makeNode({ deviceKind: 'phone', name: 'iPhone 16 Pro' }))).toBe(AppleMonochromeIcon)
    expect(
      resolveMeshDeviceIcon(
        makeNode({
          deviceKind: 'phone',
          name: 'Work Phone',
          environment: {
            environmentId: 'env-1',
            connectionId: 'c1',
            kind: 'remote',
            label: 'Work Phone',
            state: 'connected',
            endpointProfiles: [],
            platform: { os: 'ios', arch: 'arm64' },
          },
        }),
      ),
    ).toBe(AppleMonochromeIcon)
  })

  it('resolves Android, Windows 11, and unknown phone icons', () => {
    expect(resolveMeshDeviceIcon(makeNode({ deviceKind: 'phone', name: 'Pixel 9' }))).toBe(AndroidBrandIcon)
    expect(resolveMeshDeviceIcon(makeNode({ deviceKind: 'phone', name: 'Personal Phone' }))).toBe(Smartphone)
    expect(resolveMeshDeviceIcon(makeNode({ deviceKind: 'pc', name: 'Workstation' }))).toBe(Windows11Icon)
  })

  it('resolves specific Linux distros and falls back to Tux', () => {
    const cases: Array<[string, unknown]> = [
      ['Ubuntu 24.04.1 LTS', UbuntuIcon],
      ['Debian GNU/Linux 12', DebianIcon],
      ['Fedora Linux 41', FedoraIcon],
      ['Arch Linux', ArchLinuxIcon],
      ['CentOS Stream 9', CentOSIcon],
      ['Red Hat Enterprise Linux 9', RedHatIcon],
      ['Rocky Linux 9.4', RockyLinuxIcon],
      ['Linux Mint 22', LinuxMintIcon],
      ['Kali GNU/Linux Rolling', KaliLinuxIcon],
      ['AlmaLinux 9.4', AlmaLinuxIcon],
      ['NixOS 24.11', LinuxTuxIcon],
    ]

    for (const [osLabel, expected] of cases) {
      const node = makeNode({
        deviceKind: 'linux',
        environment: {
          environmentId: 'env-linux',
          connectionId: 'c-linux',
          kind: 'remote',
          label: 'Linux Node',
          state: 'connected',
          endpointProfiles: [],
          platform: { os: 'linux', arch: 'x64' },
          machine: { os: osLabel, cpuCores: 8, memoryBytes: 16_000_000_000 },
        },
      })
      expect(resolveMeshDeviceIcon(node)).toBe(expected)
    }

    expect(resolveMeshDeviceIcon(makeNode({ deviceKind: 'linux', name: 'Dev Box' }))).toBe(LinuxTuxIcon)
    expect(resolveMeshDeviceIcon(makeNode({ deviceKind: 'linux', name: 'Ubuntu Build Box' }))).toBe(UbuntuIcon)
  })

  it('keeps generic Server and Monitor fallbacks when OS is unknown', () => {
    expect(resolveMeshDeviceIcon(makeNode({ deviceKind: 'server', name: 'Remote Host' }))).toBe(Server)
    expect(resolveMeshDeviceIcon(makeNode({ deviceKind: 'desktop', name: 'Desktop' }))).toBe(Monitor)
  })
})
