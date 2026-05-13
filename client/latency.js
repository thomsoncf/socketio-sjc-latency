#!/usr/bin/env node
// Measure socket.io ping->ack RTT to the deployed Worker -> container.
// Usage:
//   node client/latency.js [--url=wss://host] [--count=50] [--warmup=5]

const { io } = require("socket.io-client");

const args = Object.fromEntries(
	process.argv.slice(2).map((arg) => {
		const [k, v = "true"] = arg.replace(/^--/, "").split("=");
		return [k, v];
	}),
);

const URL = args.url || process.env.LATENCY_URL;
if (!URL) {
	console.error(
		"usage: node client/latency.js --url=<wss-url> [--count=200] [--interval=50] [--warmup=5]",
	);
	console.error("   or: LATENCY_URL=<wss-url> node client/latency.js");
	process.exit(1);
}
const COUNT = Number(args.count || 50);
const WARMUP = Number(args.warmup || 5);
const INTERVAL_MS = Number(args.interval || 100);

console.log(`target:    ${URL}`);
console.log(`pings:     ${COUNT} (after ${WARMUP} warmup, ${INTERVAL_MS}ms gap)\n`);

function percentile(sortedAsc, p) {
	if (sortedAsc.length === 0) return Number.NaN;
	const idx = Math.min(
		sortedAsc.length - 1,
		Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1),
	);
	return sortedAsc[idx];
}

function fmt(n) {
	return Number.isFinite(n) ? `${n.toFixed(2)} ms` : "n/a";
}

async function sleep(ms) {
	return new Promise((r) => setTimeout(r, ms));
}

async function main() {
	const connectStart = performance.now();
	const socket = io(URL, {
		transports: ["websocket"],
		reconnection: false,
		timeout: 30_000,
	});

	await new Promise((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new Error("connect timeout (30s)")),
			30_000,
		);
		socket.once("connect", () => {
			clearTimeout(timer);
			resolve();
		});
		socket.once("connect_error", (err) => {
			clearTimeout(timer);
			reject(err);
		});
	});

	const connectMs = performance.now() - connectStart;
	console.log(`connected: ${fmt(connectMs)}  (socket=${socket.id})\n`);

	// ping with a callback ack — RTT measured around the emitWithAck.
	async function ping(seq) {
		const start = performance.now();
		const reply = await socket.emitWithAck("ping", {
			seq,
			clientSentAt: Date.now(),
		});
		const rtt = performance.now() - start;
		return { rtt, reply };
	}

	// Warmup — discard these so we don't measure first-frame overhead.
	for (let i = 0; i < WARMUP; i++) {
		await ping(`warmup-${i}`);
		await sleep(INTERVAL_MS);
	}

	let serverCity = "unknown";
	let serverHost = "unknown";
	const samples = [];

	for (let i = 0; i < COUNT; i++) {
		const { rtt, reply } = await ping(i);
		samples.push(rtt);
		serverCity = reply.city || serverCity;
		serverHost = reply.host || serverHost;
		// Light progress output every 10 samples.
		if ((i + 1) % 10 === 0) {
			console.log(`  ${i + 1}/${COUNT}  last=${fmt(rtt)}`);
		}
		await sleep(INTERVAL_MS);
	}

	socket.disconnect();

	const sorted = [...samples].sort((a, b) => a - b);
	const sum = samples.reduce((a, b) => a + b, 0);
	const mean = sum / samples.length;
	const variance =
		samples.reduce((acc, x) => acc + (x - mean) ** 2, 0) / samples.length;
	const stddev = Math.sqrt(variance);

	console.log("");
	console.log("── results ──────────────────────────────");
	console.log(`server city: ${serverCity}`);
	console.log(`server host: ${serverHost}`);
	console.log(`samples:     ${samples.length}`);
	console.log(`connect:     ${fmt(connectMs)}`);
	console.log(`min:         ${fmt(sorted[0])}`);
	console.log(`mean:        ${fmt(mean)}`);
	console.log(`stddev:      ${fmt(stddev)}`);
	console.log(`p50:         ${fmt(percentile(sorted, 50))}`);
	console.log(`p90:         ${fmt(percentile(sorted, 90))}`);
	console.log(`p95:         ${fmt(percentile(sorted, 95))}`);
	console.log(`p99:         ${fmt(percentile(sorted, 99))}`);
	console.log(`max:         ${fmt(sorted[sorted.length - 1])}`);
}

main().catch((err) => {
	console.error("latency test failed:", err);
	process.exit(1);
});
