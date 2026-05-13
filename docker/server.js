// Minimal socket.io server for latency testing.
// - GET /health  -> "ok" (so the platform can confirm the port is live).
// - WS via /socket.io/  -> client sends `ping` event with a payload + ack callback.
//   Server echoes back immediately with server-side timestamp.

const http = require("node:http");
const os = require("node:os");
const { Server } = require("socket.io");

const PORT = Number(process.env.PORT || 3000);
// Cloudflare exposes the colocation/city via env vars when available.
const CITY = process.env.CLOUDFLARE_LOCATION || process.env.CF_COLO || "unknown";
const HOSTNAME = os.hostname();

const httpServer = http.createServer((req, res) => {
	if (req.url === "/health" || req.url === "/") {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(
			JSON.stringify({
				ok: true,
				city: CITY,
				host: HOSTNAME,
				now: Date.now(),
			}),
		);
		return;
	}
	res.writeHead(404);
	res.end();
});

const io = new Server(httpServer, {
	// Only WebSocket transport — no long-polling fallback.
	// Polling adds variable latency we don't want to measure.
	transports: ["websocket"],
	// Keep heartbeats relaxed so they don't perturb our own ping/ack timing.
	pingInterval: 25_000,
	pingTimeout: 60_000,
	// Allow any origin (test client runs locally).
	cors: { origin: "*" },
});

io.on("connection", (socket) => {
	console.log(`[connect] id=${socket.id} ip=${socket.handshake.address}`);

	// `ping` event: client supplies { seq, clientSentAt } and an ack callback.
	// Server hands back the same payload plus a server-side timestamp.
	socket.on("ping", (payload, ack) => {
		if (typeof ack === "function") {
			ack({
				...payload,
				serverReceivedAt: Date.now(),
				city: CITY,
				host: HOSTNAME,
			});
		}
	});

	socket.on("disconnect", (reason) => {
		console.log(`[disconnect] id=${socket.id} reason=${reason}`);
	});
});

httpServer.listen(PORT, "0.0.0.0", () => {
	console.log(`socket.io server listening on :${PORT} (city=${CITY})`);
});
