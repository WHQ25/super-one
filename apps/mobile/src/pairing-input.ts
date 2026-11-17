import { desktopPairQrKind } from '@superone/relay-client/desktop-pair'

const PAIRING_QR_PREFIX = /^superone:\/\/pair(?:[/?#]|$)/i

const MESH_JOIN_QR_PREFIX = /^superone:\/\/mesh(?:[/?#]|$)/i

const AUTOCORRECTED_PAIRING_SCHEME = /^super\s+one(?=:\/\/(?:pair(?:-controller|-node)?|mesh)(?:[/?#]|$))/i

export function normalizePairingInput(value: string): string {
  return value.trim().replace(AUTOCORRECTED_PAIRING_SCHEME, 'superone')
}

/** A desktop's QR for pairing this phone. */
export function isPairingQrInput(value: string): boolean {
  return PAIRING_QR_PREFIX.test(value)
}

/** A mesh-join QR. The scanner and deep link route it to the mesh room. */
export function isPhoneMeshJoinInput(value: string): boolean {
  return MESH_JOIN_QR_PREFIX.test(value)
}

/** Any QR the pairing scanner handles: this phone, two desktops through it, or a mesh join. */
export function isAnyPairingInput(value: string): boolean {
  return isPairingQrInput(value) || desktopPairQrKind(value) !== null || isPhoneMeshJoinInput(value)
}
