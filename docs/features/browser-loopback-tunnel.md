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
desktop's port, and a plain-`http` loopback page on a node without the HTTP/2
proxy (§2) gets one that suggests serving it over HTTPS, which loads over
HTTP/2 (§5); the `localhost` parameter's description points to that note. The choice has no meaning for a desktop session, and it is
refused for `host=chrome`: an extension-driven browser is not routed by SuperOne.

## 2. Path of a request

```mermaid
flowchart LR
    WV[webview<br/>partition per profile and node] -->|loopback hosts only| H2[HTTPS proxy, HTTP/2<br/>desktop 127.0.0.1]
    WV -.->|node without loopbackH2ProxyV1| SOCKS[SOCKS5 listener<br/>desktop 127.0.0.1]
    H2 -->|one stream, cleartext HTTP/2| MUX[tunnel streams<br/>on the node connection]
    SOCKS -->|one stream per TCP connection| MUX
    MUX --> NODE[node tunnel service<br/>and HTTP/2 proxy]
    NODE --> PORT[node 127.0.0.1:port]
```

A node that advertises `loopbackH2ProxyV1` gets an HTTPS proxy. Chromium
speaks HTTP/2 to a proxy only over TLS, and then sends every request for a
plain `http://localhost` page as a stream of one HTTP/2 session, past the few
HTTP/1.1 connections it opens per host. The page keeps its `http://` origin,
and cookies, cache and CORS stay in Chromium. TLS ends on the desktop; the
cleartext session rides one tunnel stream to the node's proxy, which sends each
request as HTTP/1.1 to the port on connections it keeps alive per port, a
local hop with no round trip of the route. CONNECT (an HTTPS dev server, a
WebSocket such as HMR) becomes a raw stream to the port. A port that does not
answer resets the request's stream instead of answering it, so the page sees
a network error (`ERR_HTTP2_PROTOCOL_ERROR`) as with a direct connection; a
502 would resolve the `fetch` a dev client polls a restarting server with.

Capabilities are known only while the node is connected: a partition starts on
SOCKS5 and switches to the HTTPS proxy once the node connects with
`loopbackH2ProxyV1`, closing the session's pooled connections; one that goes
offline keeps its proxy.

| Step | Source |
|---|---|
| Partition `persist:browser[-profile]@<connectionId>` | `browserPartitionForProfile` in `packages/shared/src/agent-types.ts` |
| Session proxy, loopback certificates, wildcard-address redirect, attach guard | `apps/desktop/src/main/browser/loopback-browser-route.ts`, `browser-popup-redirect.ts` |
| Proxy kind per partition, switched on connect | `loopback-browser-route.ts` |
| SOCKS5 or HTTPS listener, one per node and kind | `apps/desktop/src/main/browser/loopback-proxy.ts` |
| The HTTPS listener's certificate, made per run | `loopback-proxy-cert.ts` |
| Peer ownership check | `apps/desktop/src/main/browser/loopback-peer-owner.ts` |
| Frames and stream multiplexing | `packages/shared/src/environment/loopback-tunnel.ts` |
| Controller end of the connection | `NodeRpcClient.openTunnelStream` |
| Node end: dial loopback, pipe | `packages/runtime/src/server/loopback-tunnel.ts`, `connection-rpc.ts` |
| Node HTTP/2 proxy | `packages/runtime/src/server/loopback-h2-proxy.ts` |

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
self-signed certificate loads without a warning. On a node without the HTTP/2
proxy that matters for speed: an HTTPS dev server is served over HTTP/2, one
connection carrying every request, while plain HTTP/1.1 waits a round trip per
request on each of a few connections (§5). The same verdict accepts the HTTPS
proxy's own certificate, which names `127.0.0.1`. Every other host keeps
Chromium's check.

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
| `open` | controller → node | JSON `{ "port": n }`, or `{ "proxy": "h2c" }` with `loopbackH2ProxyV1`, or `{ "member": id }` (below) |
| `opened` | node → controller | none |
| `data` | both | bytes, at most 32 KiB |
| `window` | both | u32 credit |
| `end` | both | none; half-close |
| `reset` | both | reason text |

Only the controller opens streams. The target is a port, never a host, or
the node's HTTP/2 proxy, which applies the same rule per request. Each
direction of a stream has a 256 KiB credit window; the receiver returns credit
once its local socket took the bytes, and may grant more with a `window` frame
at any time. Both ends grant a proxy stream 4 MiB, since it carries a whole
page: 256 KiB a round trip caps a 300 ms route near 850 KiB/s. A proxy stream
needs no `opened` before its first bytes; the node serves it as it accepts it.
One connection holds at most 256 streams.

Streams share the node connection instead of a socket of their own: a relay
route pays seconds for each channel setup, and the tunnel ends and reconnects
with the connection it depends on. On the node, tunnel frames take the lowest
lane of the connection outbox (`wire-outbox.ts`). They leave only while the
socket holds less than 256 KiB and are not counted as congestion, so a page
load does not delay RPC replies or session events.

A `member` target is not a loopback port: it asks a desktop to carry this
member's own connection to another mesh member
([remote-node-service.md](../architecture/remote-node-service.md#19-device-mesh)).
A host that carries none answers `forbidden`.

The stream is raw TCP. HTTP, WebSocket upgrades (HMR) and TLS pass unchanged.
A stream ends with its socket: a reconnect does not resume it, and the browser
retries the request.

## 4. Security

| Control | Where |
|---|---|
| Capability `loopbackTunnelV1`; the desktop sends no tunnel frame without it | `capabilities.ts`, `EnvironmentHost.openLoopbackStream` |
| `terminal:operate` scope; revoked clients are refused per stream | `node-server.ts` |
| A device mesh member also needs the `agent` grant a terminal needs, read per stream | `connection-rpc.ts` |
| A `member` stream needs the step that passes `agent` on, checked when it opens and watched until it ends, not the loopback checks | `mesh/member-tunnel.ts` |
| Loopback only: SOCKS requests for other hosts are refused, and the node dials `127.0.0.1` then `::1` and nothing else | `loopback-proxy.ts`, `loopback-dial.ts` |
| The HTTP/2 proxy answers 403 for a non-loopback `:authority`, a blocked port and a client that lost access, per request | `loopback-h2-proxy.ts` |
| The node's own RPC port is not reachable through the tunnel | `node-server.ts` |
| Certificates are waived for loopback hosts in node partitions only; other hosts and the desktop's own partitions keep Chromium's check | `loopback-browser-route.ts` |
| Node switch `SUPERONE_NODE_LOOPBACK_TUNNEL=0` | `apps/cli/src/config.ts` |
| Both listeners bind `127.0.0.1` and serve only sockets of this OS user | `loopback-peer-owner.ts` |

The scope is the terminal one because a client that may run a terminal on the
node can already reach every local port there. A mesh member holds every
scope, so for it the same reasoning applies to its grant: a stream opens only
while it holds `agent`, the capability that covers terminals. Chromium's proxy clients do not
authenticate here, so a listener identifies its peer by socket ownership:
`/proc/net/tcp*` on Linux, `lsof` on macOS. A connection whose owner cannot be
read is refused. Windows has no such lookup and is not checked: another local
account on a shared Windows desktop could use the listener.

A node older than the capability is never sent a tunnel frame. It would not be
able to read one and would close the connection.

## 5. Limits

- `host=chrome` tabs and the system browser are not routed.
- Agent downloads by URL (`browser_network` download) use the profile's own
  partition and reach the desktop's loopback.
- On a node without `loopbackH2ProxyV1`, plain HTTP is HTTP/1.1: each
  request costs a round trip to the node, on at most six connections per host
  (Chromium uses about three for module scripts). An unbundled dev server with
  hundreds of modules is slow on a distant node: on a ~320 ms link, 200
  modules took 42 s over HTTP/1.1 and 2 s over HTTP/2 (an HTTPS dev server).
  With the HTTP/2 proxy, Chromium against the real listeners and tunnel
  server with a simulated 300 ms round trip loaded 200 modules in 2.1 s,
  against 11.9 s over SOCKS5.
- The HTTP/2 proxy still waits one round trip per request and per level of
  the import graph; only the concurrency changes.
- Over the relay every byte crosses the relay as well.
- The phone app does not route loopback.
- A pairing made again gets a new connection id, and with it empty node
  partitions.
