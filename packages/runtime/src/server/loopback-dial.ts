import { connect, type Socket } from 'node:net'

/** Opens a TCP connection; a seam for tests. */
export type LoopbackDial = (host: string, port: number) => Socket

export const dialTcp: LoopbackDial = (host, port) => connect({ host, port, allowHalfOpen: true })

const LOOPBACK_HOSTS = ['127.0.0.1', '::1'] as const

/**
 * Connect to this host's own loopback `port`, IPv4 first and then IPv6: a dev
 * server may listen on either or both. `done` gets the connected socket, or
 * `null` when neither address answers. The returned function drops an attempt
 * still in progress; `done` is not called after it.
 */
export function dialLoopback(port: number, dial: LoopbackDial, done: (socket: Socket | null) => void): () => void {
  let cancelled = false
  let pending: Socket | null = null
  const attempt = (index: number): void => {
    const socket = dial(LOOPBACK_HOSTS[index]!, port)
    pending = socket
    const onError = (): void => {
      socket.destroy()
      if (cancelled) return
      if (index + 1 < LOOPBACK_HOSTS.length) attempt(index + 1)
      else done(null)
    }
    socket.once('error', onError)
    socket.once('connect', () => {
      socket.off('error', onError)
      pending = null
      if (cancelled) {
        socket.destroy()
        return
      }
      socket.setNoDelay(true)
      done(socket)
    })
  }
  attempt(0)
  return () => {
    cancelled = true
    pending?.destroy()
  }
}
