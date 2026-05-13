# socketio-sjc-latency

A minimal Cloudflare **Containers + Worker + socket.io** latency tester. A small Node client measures `ping`→`ack` round-trip time over a persistent WebSocket to a Worker that proxies into a containerized socket.io server.

Built to establish a reproducible baseline for real-time WebSocket latency from a same-metro client through a Cloudflare Container. The numbers below show clean ~13 ms median RTT and a tight distribution from a wired client.

---

## Results — SFO client → SJC container

WebSocket transport only (no polling fallback), 200 samples, 5 warmups discarded, 50 ms gap between pings. Client on a wired connection in SFO. The Worker is on `workers.dev`, the container is `instance_type: "dev"` running `node:22-slim` + `socket.io@4.8.1`.

```
target:    https://socketio-sjc-latency.<subdomain>.workers.dev
pings:     200 (after 5 warmup, 50ms gap)

connected: 162.44 ms  (socket=...)

── results ──
server city: sjc11
server host: cloudchamber
samples:     200
connect:     162.44 ms
min:         10.72 ms
mean:        14.28 ms
stddev:       5.55 ms
p50:         12.69 ms
p90:         16.86 ms
p95:         22.11 ms
p99:         41.09 ms
max:         59.51 ms
```

### Reading the numbers

- **Median (~13 ms)** matches what you'd expect for SFO → SJC physical (~50 mi) plus the Worker → DO → container hop.
- **Tight single-mode distribution**: stddev is **5.55 ms**, and p50→p95 spread is only ~9 ms (12.69 → 22.11).
- **`p95` of 22 ms** is well under the typical 100 ms bar for real-time workloads. p99 is 41 ms; max in the 200-sample run was 60 ms.
- **Connect cost (~162 ms)** is one-time (TLS + WebSocket upgrade) — amortized to zero after that.
- **Use a wired client.** Wi-Fi adds variable jitter that swamps the platform signal we're trying to measure. If your numbers look noisier than these, suspect the client link before suspecting Cloudflare.
- **Bare HTTP GETs** to the same `/health` endpoint (no keepalive) ran 135–220 ms each, dominated by TLS handshake per request — which is why the persistent WebSocket gives a cleaner read on steady-state latency.

### Where the ping handler runs

The `ping` handler is the socket.io server **inside the container** (`docker/server.js`). The Durable Object (`SocketContainer extends Container`) is a transparent WebSocket forwarder, not the responder. Every ping traverses the full pipeline:

```
client (SFO)
  ↓  WSS frame
  Cloudflare PoP / Worker (SJC)
  ↓  RPC to DO
  Durable Object (placed near SJC)
  ↓  internal WS forward to container port 3000
  Container (sjc11) — socket.io decodes → "ping" handler → ack
  ↓ reverse path
client (SFO)
```

Because every hop is on the wire for every ping, the measured RTT folds in client↔Worker WS, Worker↔DO RPC, DO↔container forwarder, and the container itself.

---

## Architecture

```
┌──────────────┐    WSS     ┌────────────────┐    RPC    ┌──────────────────┐    WS    ┌────────────┐
│  Node client │ ────────▶ │  Worker (edge) │ ────────▶ │  Durable Object  │ ────────▶│ Container  │
│ socket.io v4 │           │   (Workers JS)  │           │ Container class │           │ node:22 +  │
│              │           │                 │           │   sleepAfter 1h │           │ socket.io  │
└──────────────┘           └────────────────┘           └──────────────────┘           └────────────┘
```

- **Worker** (`src/index.ts`) calls `getContainer(env.SOCKET_CONTAINER).fetch(request)` and lets `@cloudflare/containers` handle WebSocket forwarding.
- **DO + Container** (`SocketContainer extends Container`) extends the standard Container helper. No custom routing inside the DO; default `fetch` proxies the WS upgrade to port 3000.
- **Container image** (`docker/`) is `node:22-slim` + `socket.io@4.8.1`, no Express, no extras. Ships at ~70 MB.

Cloudflare runs the container at the nearest pre-warmed location to the request, so the latency you measure naturally tracks the client metro. The container reports its assigned location via `process.env.CLOUDFLARE_LOCATION`, which is how `server.js` returns the `city` field in each ack (e.g. `sjc11` when run from a San Francisco client).

---

## Setup

### Prerequisites

- Node.js 22+ and pnpm (or npm/yarn — the project uses pnpm but isn't strict about it)
- Docker Desktop running locally (Wrangler builds the container image on deploy)
- A Cloudflare account with **Workers + Containers** enabled
- A Cloudflare API token with `Workers Scripts:Edit` + `Account:Containers:Edit` permissions

### Install

```bash
pnpm install
# or: npm install
```

### Configure auth

```bash
export CLOUDFLARE_API_TOKEN=<your-token>
export CLOUDFLARE_ACCOUNT_ID=<your-account-id>
```

### Deploy

```bash
pnpm deploy   # builds docker image, pushes to CF registry, deploys Worker + DO
```

First deploy will take a few minutes (image build + push). Subsequent deploys reuse cached layers.

The deploy output prints your Worker URL, e.g. `https://socketio-sjc-latency.<your-subdomain>.workers.dev`.

### Run the latency test

```bash
# Single 50-sample sanity check:
pnpm latency --url=https://socketio-sjc-latency.<your-subdomain>.workers.dev

# Full 200-sample run matching the results above:
node client/latency.js --url=https://...workers.dev --count=200 --interval=50

# Or via env var:
LATENCY_URL=https://...workers.dev pnpm latency
```

Flags:

| Flag | Default | Purpose |
|---|---|---|
| `--url=` | (required) | Target Worker URL. `https://` upgrades to `wss://` for the WS transport. |
| `--count=` | `50` | Number of pings to measure (after warmup). |
| `--interval=` | `100` | Milliseconds between pings. Bump down for stress, up for stable medians. |
| `--warmup=` | `5` | Pings to discard before measurement starts. |

### Tail logs (optional)

```bash
pnpm tail
```

---

## Files

```
.
├── README.md             ← this file
├── package.json          ← deps: @cloudflare/containers, socket.io-client, wrangler
├── tsconfig.json         ← self-contained TS config for the Worker
├── wrangler.jsonc        ← Worker + Container config
├── src/
│   └── index.ts          ← Worker: getContainer().fetch(req) — WS forwarder
├── docker/
│   ├── Dockerfile        ← node:22-slim, linux/amd64
│   ├── package.json      ← socket.io@4.8.1
│   └── server.js         ← HTTP /health + socket.io ping/ack handler
└── client/
    └── latency.js        ← Node test client. emitWithAck + percentile stats.
```

---

## How the ping is measured

Client side, the critical loop:

```js
const t = performance.now();
const reply = await socket.emitWithAck("ping", { seq, clientSentAt: Date.now() });
const rtt = performance.now() - t;
```

`emitWithAck` is socket.io v4's promise-based form of the classic ack callback. RTT is measured strictly around the network round-trip — no test-harness time leaks in.

Server side (`docker/server.js`):

```js
socket.on("ping", (payload, ack) => {
  if (typeof ack === "function") {
    ack({
      ...payload,
      serverReceivedAt: Date.now(),
      city: CITY,          // CLOUDFLARE_LOCATION
      host: HOSTNAME,      // os.hostname()
    });
  }
});
```

The server-side path is one synchronous JS function — no I/O, no async hops — so all RTT variance comes from the wire and the platform.

---

## License

Apache-2.0
