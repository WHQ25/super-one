import type { ComponentType } from 'react'
import { Monitor, Server, Smartphone } from 'lucide-react'
import { ResolvedIcon } from '@/components/chat/composer/resolved-icon'
import type { MeshTreeNode } from './mesh-tree-model'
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
  type IconProps,
} from './os-svg-icons'

const LINUX_DISTRO_ICONS: Array<[RegExp, ComponentType<IconProps>]> = [
  [/ubuntu/, UbuntuIcon],
  [/debian/, DebianIcon],
  [/fedora/, FedoraIcon],
  [/\barch(\s*linux)?\b|archlinux/, ArchLinuxIcon],
  [/centos/, CentOSIcon],
  [/red\s*hat|\brhel\b/, RedHatIcon],
  [/rocky/, RockyLinuxIcon],
  [/\bmint\b/, LinuxMintIcon],
  [/kali/, KaliLinuxIcon],
  [/alma/, AlmaLinuxIcon],
]

export function resolveMeshDeviceIcon(node: MeshTreeNode): ComponentType<IconProps> {
  const osText = (node.environment?.machine?.os ?? '').toLowerCase()
  const platformOs = (node.environment?.platform?.os ?? node.controller?.platform ?? '').toLowerCase()
  const nameText = node.name.toLowerCase()
  const phoneHint = `${osText} ${platformOs} ${nameText}`

  if (node.deviceKind === 'phone') {
    if (/\b(ios|iphone|ipad)\b/.test(phoneHint)) return AppleMonochromeIcon
    if (/\b(android|pixel|galaxy)\b/.test(phoneHint)) return AndroidBrandIcon
    return Smartphone
  }

  if (
    node.deviceKind === 'mac' ||
    platformOs === 'darwin' ||
    /\b(macos|mac os|darwin)\b/.test(osText)
  ) {
    return MacRainbowIcon
  }

  if (node.deviceKind === 'pc' || platformOs === 'win32' || osText.includes('windows')) {
    return Windows11Icon
  }

  const distroSource = osText || nameText
  const matchedDistro = LINUX_DISTRO_ICONS.find(([pattern]) => pattern.test(distroSource))
  if (matchedDistro) {
    return matchedDistro[1]
  }

  if (node.deviceKind === 'linux' || platformOs === 'linux' || osText.includes('linux')) {
    return LinuxTuxIcon
  }

  if (node.deviceKind === 'server' || node.deviceKind === 'node') {
    return Server
  }

  return Monitor
}

export function MeshDeviceIcon(props: { node: MeshTreeNode; className?: string }) {
  return <ResolvedIcon icon={resolveMeshDeviceIcon(props.node)} className={props.className} />
}
