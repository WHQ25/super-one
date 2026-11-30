# Browser loopback tunnel

The built-in browser can open a server that listens on a remote node's
`localhost`. An agent on a node starts a dev server there and opens
`http://localhost:3000` in a tab on the controlling desktop; the address stays
`localhost`, and the tab says which machine it means.

## 1. What a tab targets

Every built-in browser tab targets one machine for loopback hosts: this desktop
(the default) or one remote node, kept as `BrowserTabState.loopbackConnectionId`.
Only loopback is affected. Every other host is loaded directly from the desktop
in both cases.

| How the tab is opened | Target |
|---|---|
| A loopback URL from a remote session (chat link, agent `browser_tabs`) | That session's node, when it offers the tunnel |
| Any other URL, or any URL from a desktop session | This desktop |
| A link or popup from a page | The machine of the page it came from |
| The address bar's site-info icon (`BrowserSiteInfo.tsx`) | What the user picks; the page reloads there |

The target is part of the site-info card, shown while the tab targets a node,
or shows a loopback address and some node offers the tunnel. A desktop without
remote nodes never sees it. The same icon carries a certificate warning; the
warning takes the icon when both apply, and the card shows both.

Agents choose with `localhost` on `browser_tabs` `open` and `navigate`:
`session` is the machine the session runs on, `desktop` the user's desktop.
Left out, a loopback URL goes to the session's machine and any other URL leaves
the tab where it is. Results report `localhost` for remote sessions. A node
without the tunnel gets a `localhostNote` instead of a silent load of the
desktop's port, and a plain-`http` loopback page on the node gets one that
suggests serving it over HTTPS, which loads over HTTP/2 (§5); the `localhost`
field says the same. The choice has no meaning for a desktop session, and it is
refused for `host=chrome`: an extension-driven browser is not routed by SuperOne.

## 2. Path of a request

```mermaid
flowchart LR
    WV[webview<br/>partition per profile and node] -->|loopback hosts only| SOCKS[SOCKS5 listener<br/>desktop 127.0.0.1]
    SOCKS --> MUX[tunnel streams<br/>on the node connection]
    MUX --> NODE[node tunnel service]
    NODE --> PORT[node 127.0.0.1:port]
```

| Step | Source |
|---|---|
| Partition `persist:browser[-profile]@<connectionId>` | `browserPartitionForProfile` in `packages/shared/src/agent-types.ts` |
| Session proxy, loopback certificates, wildcard-address redirect, attach guard | `apps/desktop/src/main/browser/loopback-browser-route.ts`, `browser-popup-redirect.ts` |
| SOCKS5 listener, one per node | `apps/desktop/src/main/browser/loopback-proxy.ts` |
| Peer ownership check | `apps/desktop/src/main/browser/loopback-peer-owner.ts` |
| Frames and stream multiplexing | `packages/shared/src/environment/loopback-tunnel.ts` |
| Controller end of the connection | `NodeRpcClient.openTunnelStream` |
| Node end: dial loopback, pipe | `packages/runtime/src/server/loopback-tunnel.ts`, `connection-rpc.ts` |

The session of a node partition uses a fixed proxy with bypass rules
`*,<-loopback>,169.254.0.0/16,fe80::/10`: everything is direct except loopback.
Chromium never asks a PAC script about loopback hosts, so the split is made in
the bypass list. A fixed proxy has no direct retry: while the node is
unreachable the page fails, rather than loading the desktop's port of the same
number. `0.0.0.0` and `[::]` are not loopback to Chromium; requests to them are
redirected to `localhost`, and WebSocket handshakes to them, which cannot be
redirected, are cancelled.

A node partition also trusts any certificate for a loopback host
(`loopbackCertificateVerdict`): such a host is reached only through the node
connection, which already authenticates the node, so a dev server's
self-signed certificate loads without a warning. That matters for speed: an
HTTPS dev server is served over HTTP/2, one connection carrying every
request, while plain HTTP/1.1 waits a round trip per request on each of a few
connections (§5). Every other host keeps Chromium's check.

The proxy is a property of the Electron session, so a node's tabs need their
own partition. That also keeps the node's `http://localhost:3000` storage apart
from the desktop's origin of the same name. The cost is that a tab targeting a
node does not share cookies with the profile's own tabs, public sites included.
This is why only loopback URLs default to the node. The renderer mounts a
node's webview only after `ensureBrowserProfileSession(profileId, connectionId)`
resolved, and `will-attach-webview` refuses one whose route is not in place.
Clearing a profile's data clears its node partitions too.

## 3. Tunnel protocol

A tunnel frame is binary: flag `5`, op (u8), stream id (u32 BE), payload. On
the encrypted channel it is the plaintext of one sealed frame; on a plain
ticketed socket it is one binary WebSocket message, where every other message
is text. The flag is outside the wire framing flags of
[remote-node-service.md](../architecture/remote-node-service.md#wire-framing).

| Op | Direction | Payload |
|---|---|---|
| `open` | controller → node | JSON `{ "port": n }` |
| `opened` | node → controller | none |
| `data` | both | bytes, at most 32 KiB |
| `window` | both | u32 credit |
| `end` | both | none; half-close |
| `reset` | both | reason text |

Only the controller opens streams. The target is a port, never a host. Each
direction of a stream has a 256 KiB credit window; the receiver returns credit
once its local socket took the bytes. One connection holds at most 256 streams.

Streams share the node connection instead of a socket of their own: a relay
route pays seconds for each channel setup, and the tunnel ends and reconnects
with the connection it depends on. On the node, tunnel frames take the lowest
lane of the connection outbox (`wire-outbox.ts`). They leave only while the
socket holds less than 256 KiB and are not counted as congestion, so a page
load does not delay RPC replies or session events.

The stream is raw TCP. HTTP, WebSocket upgrades (HMR) and TLS pass unchanged.
A stream ends with its socket: a reconnect does not resume it, and the browser
retries the request.

## 4. Security

| Control | Where |
|---|---|
| Capability `loopbackTunnelV1`; the desktop sends no tunnel frame without it | `capabilities.ts`, `EnvironmentHost.openLoopbackStream` |
| `terminal:operate` scope; revoked clients are refused per stream | `node-server.ts` |
| Loopback only: SOCKS requests for other hosts are refused, and the node dials `127.0.0.1` then `::1` and nothing else | `loopback-proxy.ts`, `loopback-tunnel.ts` |
| The node's own RPC port is not reachable through the tunnel | `node-server.ts` |
| Certificates are waived for loopback hosts in node partitions only; other hosts and the desktop's own partitions keep Chromium's check | `loopback-browser-route.ts` |
| Node switch `SUPERONE_NODE_LOOPBACK_TUNNEL=0` | `apps/cli/src/config.ts` |
| The SOCKS listener binds `127.0.0.1` and serves only sockets of this OS user | `loopback-peer-owner.ts` |

The scope is the terminal one because a client that may run a terminal on the
node can already reach every local port there. Chromium's SOCKS client cannot
authenticate, so the listener identifies its peer by socket ownership:
`/proc/net/tcp*` on Linux, `lsof` on macOS. A connection whose owner cannot be
read is refused. Windows has no such lookup and is not checked: another local
account on a shared Windows desktop could use the listener.

A node older than the capability is never sent a tunnel frame. It would not be
able to read one and would close the connection.

## 5. Limits

- `host=chrome` tabs and the system browser are not routed.
- Agent downloads by URL (`browser_network` download) use the profile's own
  partition and reach the desktop's loopback.
- Plain HTTP is HTTP/1.1: each request costs a round trip to the node, on
  at most six connections per host (Chromium uses about three for module
  scripts). An unbundled dev server with hundreds of modules is slow on a
  distant node; the same server over HTTPS uses HTTP/2 and loads in a few
  round trips. On a ~320 ms link, 200 modules took 42 s over HTTP/1.1 and
  2 s over HTTP/2.
- Over the relay every byte crosses the relay as well.
- The phone app does not route loopback.
- A pairing made again gets a new connection id, and with it empty node
  partitions.
