import type { Socket } from 'node:net'
import {
  TunnelMux,
  type TunnelResetReason,
  type TunnelStream,
  type TunnelStreamHandlers,
  type TunnelTarget,
} from '@superone/shared/environment/loopback-tunnel'
import { dialLoopback, dialTcp, type LoopbackDial } from './loopback-dial'
import { createLoopbackH2Proxy, type LoopbackH2Proxy } from './loopback-h2-proxy'

/**
 * Join one tunnel stream to one TCP socket, with back-pressure both ways: the
 * socket is paused while the peer's window is full, and credit goes back only
 * once the socket has taken the bytes. The socket must allow half-open, so a
 * side that finishes writing can still read the rest.
 */
export function pipeTunnelStream(stream: TunnelStream, socket: Socket, extra: Pick<TunnelStreamHandlers, 'onOpened' | 'onClose'> = {}): void {
  stream.handlers = {
    onOpened: extra.onOpened,
    onData: (chunk) => {
      socket.write(chunk, (err) => {
        if (!err) stream.consumed(chunk.length)
      })
    },
    onEnd: () => socket.end(),
    onDrain: () => socket.resume(),
    onClose: (reason) => {
      // A normal end leaves the socket to flush and close by itself.
      if (reason) socket.destroy()
      extra.onClose?.(reason)
    },
  }
  let readEnded = false
  socket.on('data', (chunk: Buffer) => {
    if (!stream.write(chunk)) socket.pause()
  })
  socket.on('end', () => {
    readEnded = true
    stream.end()
  })
  socket.on('error', () => stream.reset('closed'))
  // A socket that ended cleanly may close while its last bytes still wait for
  // the peer's window (`end` follows the final chunk even when that chunk
  // paused the socket). The stream finishes by itself once they are out.
  socket.on('close', (hadError) => {
    if (hadError || !readEnded) stream.reset('closed')
  })
}

export interface LoopbackTunnelServerOptions {
  /** Hands a tunnel frame to the connection. */
  send(frame: Uint8Array): void
  /** Whether this client may open a stream now: the host switch and the client's scopes. */
  allowed(): boolean
  /** Ports never reached through the tunnel: the node's own listener, which authenticates its peers by other means. */
  blockedPorts?(): readonly number[]
  /** Carry a stream to another mesh member this host passes on; it decides who may. Absent refuses the target. */
  member?(stream: TunnelStream, environmentId: string): void
  /** Test seam for the dial. */
  dial?: LoopbackDial
}

export interface LoopbackTunnelServer {
  receive(frame: Uint8Array): void
  close(): void
}

/**
 * The node half of the loopback tunnel for one connection. A stream reaches
 * this host's loopback addresses and nothing else: the target is a port, never
 * a host, so the tunnel cannot be pointed at the node's network. The HTTP/2
 * proxy target (`loopback-h2-proxy.ts`) keeps the same rule per request.
 */
export function createLoopbackTunnelServer(opts: LoopbackTunnelServerOptions): LoopbackTunnelServer {
  const dial = opts.dial ?? dialTcp
  let proxy: LoopbackH2Proxy | null = null

  const accept = (stream: TunnelStream, target: TunnelTarget): TunnelResetReason | void => {
    if ('member' in target) {
      // Not this host's loopback: the route to that member has a check of its own.
      if (!opts.member) return 'forbidden'
      opts.member(stream, target.member)
      return
    }
    if (!opts.allowed()) return 'forbidden'
    if ('proxy' in target) {
      proxy ??= createLoopbackH2Proxy({ allowed: opts.allowed, blockedPorts: opts.blockedPorts, dial })
      proxy.serve(stream)
      return
    }
    if (opts.blockedPorts?.().includes(target.port)) return 'forbidden'
    let cancel = (): void => {}
    stream.handlers = { onClose: () => cancel() }
    cancel = dialLoopback(target.port, dial, (socket) => {
      if (!socket) {
        stream.reset('connection_refused')
        return
      }
      pipeTunnelStream(stream, socket)
      stream.opened()
    })
  }

  const mux = new TunnelMux({ send: opts.send, accept })
  return {
    receive: (frame) => mux.receive(frame),
    close: () => {
      mux.close()
      proxy?.close()
    },
  }
}
