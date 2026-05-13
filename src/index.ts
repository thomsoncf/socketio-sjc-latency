import { Container, getContainer } from "@cloudflare/containers";

interface Env {
	SOCKET_CONTAINER: DurableObjectNamespace<SocketContainer>;
}

/**
 * SocketContainer wraps a single Node.js socket.io server. Cloudflare
 * places the container instance at the nearest pre-warmed location to
 * the originating request, so latency naturally tracks the client metro.
 */
export class SocketContainer extends Container<Env> {
	defaultPort = 3000;
	// Stay warm for an hour between requests so back-to-back latency runs hit a
	// hot container, not a cold start.
	sleepAfter = "1h";

	override onStart(): void {
		console.log("SocketContainer started");
	}

	override onStop(params: { exitCode: number; reason: string }): void {
		console.log("SocketContainer stopped", params);
	}

	override onError(error: unknown): void {
		console.error("SocketContainer error:", error);
	}
}

export default {
	/**
	 * Forward every request — HTTP, WebSocket upgrades, socket.io polling — to
	 * the same singleton container instance. The `@cloudflare/containers`
	 * helper handles WebSocket forwarding automatically when the request
	 * carries an Upgrade header.
	 */
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);

		// Top-level health endpoint that doesn't wake the container — useful when
		// you just want to confirm the Worker is deployed.
		if (url.pathname === "/_worker_health") {
			return Response.json({ ok: true, worker: "socketio-sjc-latency" });
		}

		// One singleton container; every request lands on the same instance.
		return getContainer(env.SOCKET_CONTAINER).fetch(request);
	},
} satisfies ExportedHandler<Env>;
