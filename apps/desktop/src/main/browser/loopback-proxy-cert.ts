import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'

/**
 * A self-signed certificate for the HTTPS proxy a node partition uses
 * (`loopback-proxy.ts`). Chromium speaks HTTP/2 to a proxy only over TLS, and
 * the partition trusts any certificate for `127.0.0.1`
 * (`loopbackCertificateVerdict`), so the certificate proves nothing and only
 * has to parse: an EC P-256 key, made once per run and never written to disk.
 */

export interface LoopbackProxyCertificate {
  key: string
  cert: string
}

let cached: LoopbackProxyCertificate | null = null

export function loopbackProxyCertificate(): LoopbackProxyCertificate {
  cached ??= makeCertificate()
  return cached
}

function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length])
  const bytes: number[] = []
  for (let rest = length; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff)
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body])
}

const SEQUENCE = 0x30
const SET = 0x31
const INTEGER = 0x02
const BIT_STRING = 0x03
const OCTET_STRING = 0x04
const UTF8_STRING = 0x0c
const UTC_TIME = 0x17
/** OID 1.2.840.10045.4.3.2, ecdsa-with-SHA256. */
const ECDSA_SHA256 = der(SEQUENCE, Buffer.from('06082a8648ce3d040302', 'hex'))
/** OID 2.5.4.3, commonName. */
const COMMON_NAME = Buffer.from('0603550403', 'hex')
/** OID 2.5.29.17, subjectAltName. */
const SUBJECT_ALT_NAME = Buffer.from('0603551d11', 'hex')

/** UTCTime, `YYMMDDHHMMSSZ`. */
function utcTime(date: Date): Buffer {
  const text = date.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'
  return der(UTC_TIME, Buffer.from(text, 'ascii'))
}

function makeCertificate(): LoopbackProxyCertificate {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const serial = randomBytes(16)
  serial[0] = (serial[0]! & 0x7f) | 0x01 // positive and minimal
  const name = der(SEQUENCE, der(SET, der(SEQUENCE, COMMON_NAME, der(UTF8_STRING, Buffer.from('SuperOne loopback proxy')))))
  const now = Date.now()
  const day = 24 * 60 * 60 * 1000
  // SAN iPAddress [7] 127.0.0.1.
  const altNames = der(SEQUENCE, Buffer.from([0x87, 4, 127, 0, 0, 1]))
  const tbs = der(
    SEQUENCE,
    der(0xa0, der(INTEGER, Buffer.from([2]))), // v3
    der(INTEGER, serial),
    ECDSA_SHA256,
    name,
    der(SEQUENCE, utcTime(new Date(now - day)), utcTime(new Date(now + 365 * day))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, der(SEQUENCE, der(SEQUENCE, SUBJECT_ALT_NAME, der(OCTET_STRING, altNames)))),
  )
  const signature = sign('sha256', tbs, privateKey)
  const certificate = der(SEQUENCE, tbs, ECDSA_SHA256, der(BIT_STRING, Buffer.from([0]), signature))
  const base64 = certificate.toString('base64').replace(/(.{64})/g, '$1\n').trimEnd()
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    cert: `-----BEGIN CERTIFICATE-----\n${base64}\n-----END CERTIFICATE-----\n`,
  }
}
