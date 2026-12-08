import type { RequestHandler } from './$types';
import { getDockerEvents, EnvironmentNotFoundError } from '$lib/server/docker';
import { getEnvironment } from '$lib/server/db';
import { authorize } from '$lib/server/authorize';
import { parseEnvList, filterAccessibleEnvs } from '$lib/server/vuln-access-core';
import { mapDockerEvent, createLineSplitter, eventsRetryDelayMs } from '$lib/server/docker-events-core';

/**
 * @openapi
 * summary: Stream live Docker events (container/image/volume/network) for an environment via SSE, with periodic heartbeats
 * query: env:string Environment id, or a comma-separated list of ids (the multi-environment view: one stream for all of them, each "docker" event then carries envId) - without it, an "info" SSE message is sent and the stream ends (from GET /api/environments)
 * resp-200: text/event-stream SSE stream ("connected", "heartbeat" every 5s, "docker" events with {type,action,actor,time,timeNano}, or an "error"/"info" event for edge environments, missing/unknown environment, or a lost Docker connection; with a list, per-environment "env-error" {envId,message} while that daemon is retried and "env-skip" {envId} for edge environments)
 * resp-400: The environment list is malformed, empty, or longer than 500
 * resp-403: Permission denied (activity:view on the environment, or on none of the listed ones), or no access to the environment; listed environments the caller may not watch are left out of the stream
 */
export const GET: RequestHandler = async ({ url, cookies }) => {
	const auth = await authorize(cookies);

	const permDenied = await auth.requirePermission('activity', 'view');
	if (permDenied) return permDenied;

	const envId = url.searchParams.get('env');
	// Several environments (the multi-environment view): one stream for all of them.
	if (envId?.includes(',')) return scopedEvents(auth, envId);
	const envIdNum = envId ? parseInt(envId) : undefined;

	const envDenied = await auth.requireEnvAccess(envIdNum);
	if (envDenied) return envDenied;
	if (envIdNum && auth.authEnabled && !(await auth.can('activity', 'view', envIdNum))) {
		return new Response(JSON.stringify({ error: 'Permission denied' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
	}

	// Early return if no environment specified
	if (!envIdNum) {
		return new Response(
			`event: info\ndata: ${JSON.stringify({ message: 'No environment selected' })}\n\n`,
			{
				headers: {
					'Content-Type': 'text/event-stream',
					'Cache-Control': 'no-cache'
				}
			}
		);
	}

	// Check if this is an edge mode environment - events are pushed by the agent, not pulled
	const env = await getEnvironment(envIdNum);
	if (env?.connectionType === 'hawser-edge') {
		return new Response(
			`event: error\ndata: ${JSON.stringify({ message: 'Edge environments receive events via agent push, not this endpoint' })}\n\n`,
			{
				headers: {
					'Content-Type': 'text/event-stream',
					'Cache-Control': 'no-cache'
				}
			}
		);
	}

	let heartbeatInterval: ReturnType<typeof setInterval>;
	let controllerClosed = false;
	let eventReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

	const stream = new ReadableStream({
		async start(controller) {
			const encoder = new TextEncoder();

			// Safe close helper - prevents "Controller is already closed" errors
			const safeClose = () => {
				if (controllerClosed) return;
				try {
					controller.close();
					controllerClosed = true;
				} catch {
					// Controller already closed - ignore
					controllerClosed = true;
				}
			};

			// Send SSE event
			const sendEvent = (type: string, data: any) => {
				if (controllerClosed) return;
				try {
					const event = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
					controller.enqueue(encoder.encode(event));
				} catch {
					// Controller closed or errored - mark as closed
					controllerClosed = true;
				}
			};

			// Send heartbeat to keep connection alive (every 5s to prevent Traefik 10s idle timeout)
			heartbeatInterval = setInterval(() => {
				try {
					sendEvent('heartbeat', { timestamp: new Date().toISOString() });
				} catch {
					clearInterval(heartbeatInterval);
				}
			}, 5000);

			// Send initial connection event
			sendEvent('connected', { timestamp: new Date().toISOString(), envId: envIdNum });

			try {
				// Get Docker events stream
				const eventStream = await getDockerEvents(
					{ type: ['container', 'image', 'volume', 'network'] },
					envIdNum
				);

				if (!eventStream) {
					sendEvent('error', { message: 'Failed to connect to Docker events' });
					clearInterval(heartbeatInterval);
					safeClose();
					return;
				}

				eventReader = eventStream.getReader();
				const decoder = new TextDecoder();
				let buffer = '';

				const processEvents = async () => {
					try {
						while (true) {
							const { done, value } = await eventReader!.read();
							if (done) break;

							buffer += decoder.decode(value, { stream: true });
							const lines = buffer.split('\n');
							buffer = lines.pop() || '';

							for (const line of lines) {
								if (line.trim()) {
									try {
										const event = JSON.parse(line);

										// Map Docker event to our format
										const mappedEvent = {
											type: event.Type,
											action: event.Action,
											actor: {
												id: event.Actor?.ID,
												name: event.Actor?.Attributes?.name || event.Actor?.Attributes?.image,
												attributes: event.Actor?.Attributes
											},
											time: event.time,
											timeNano: event.timeNano
										};

										sendEvent('docker', mappedEvent);
									} catch {
										// Ignore parse errors for partial chunks
									}
								}
							}
						}
					} catch (error: any) {
						// Don't log full stack trace for expected connection errors
						const isConnectionError = error?.code === 'ECONNRESET' || error?.code === 'ECONNREFUSED';
						if (!isConnectionError) {
							console.error('Docker event stream error:', error?.message || error);
						}
						sendEvent('error', { message: error?.message || 'Stream connection lost' });
					} finally {
						clearInterval(heartbeatInterval);
						safeClose();
					}
				};

				processEvents();
			} catch (error: any) {
				if (error instanceof EnvironmentNotFoundError) {
					// Expected error when environment doesn't exist - don't spam logs
					sendEvent('error', { message: 'Environment not found' });
				} else {
					// Don't log full stack trace for expected connection errors
					const isConnectionError = error?.code === 'ECONNRESET' || error?.code === 'ECONNREFUSED';
					if (!isConnectionError) {
						console.error('Failed to connect to Docker events:', error?.message || error);
					}
					sendEvent('error', { message: error?.message || 'Failed to connect to Docker' });
				}
				clearInterval(heartbeatInterval);
				safeClose();
			}
		},
		cancel() {
			controllerClosed = true;
			clearInterval(heartbeatInterval);
			eventReader?.cancel().catch(() => {});
		}
	});

	return new Response(stream, {
		headers: {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache',
			'Connection': 'keep-alive',
			'X-Accel-Buffering': 'no' // Disable nginx buffering
		}
	});
};

const SSE_HEADERS = {
	'Content-Type': 'text/event-stream',
	'Cache-Control': 'no-cache',
	'Connection': 'keep-alive',
	'X-Accel-Buffering': 'no'
};

/**
 * Docker events of several environments over ONE browser connection (a browser on HTTP/1.1
 * allows six per origin; a stream per environment would starve the rest of the app). Each
 * `docker` event carries its envId. An environment whose daemon is unreachable is retried
 * in the background (5s doubling to 30s) without affecting the others; edge environments
 * are skipped (their agent pushes events).
 */
async function scopedEvents(auth: Awaited<ReturnType<typeof authorize>>, raw: string): Promise<Response> {
	const { ids, invalid } = parseEnvList(raw);
	if (invalid || ids.length === 0 || ids.length > 500) {
		return new Response(JSON.stringify({ error: 'Invalid environment list' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
	}
	// Environments the caller may not watch are left out (drop-not-fail, like the
	// vulnerability lists): an env-scoped role may grant activity:view on some only.
	const envIds = await filterAccessibleEnvs([...new Set(ids)], async (id) =>
		!(await auth.requireEnvAccess(id)) && (!auth.authEnabled || (await auth.can('activity', 'view', id)))
	);
	if (envIds.length === 0) {
		return new Response(JSON.stringify({ error: 'Permission denied' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
	}

	let closed = false;
	let heartbeat: ReturnType<typeof setInterval> | null = null;
	const readers = new Set<ReadableStreamDefaultReader<Uint8Array>>();
	const timers = new Set<ReturnType<typeof setTimeout>>();

	const stream = new ReadableStream({
		start(controller) {
			const encoder = new TextEncoder();
			const send = (type: string, data: unknown) => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
				} catch {
					closed = true;
				}
			};
			send('connected', { timestamp: new Date().toISOString(), envIds });
			heartbeat = setInterval(() => send('heartbeat', { timestamp: new Date().toISOString() }), 5000);

			const follow = async (envId: number, attempt: number): Promise<void> => {
				if (closed) return;
				let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
				try {
					const env = await getEnvironment(envId);
					if (!env) return void send('env-error', { envId, message: 'Environment not found' });
					if (env.connectionType === 'hawser-edge') return void send('env-skip', { envId });
					const eventStream = await getDockerEvents({ type: ['container', 'image', 'volume', 'network'] }, envId);
					if (!eventStream) throw new Error('Failed to connect to Docker events');
					// The client may have gone while the daemon answered: never keep that stream.
					if (closed) {
						await eventStream.cancel().catch(() => {});
						return;
					}
					reader = eventStream.getReader();
					readers.add(reader);
					attempt = 0;
					const decoder = new TextDecoder();
					const split = createLineSplitter();
					while (!closed) {
						const { done, value } = await reader.read();
						if (done) break;
						for (const line of split(decoder.decode(value, { stream: true }))) {
							try {
								send('docker', { ...mapDockerEvent(JSON.parse(line)), envId });
							} catch {
								// a partial or malformed line is skipped
							}
						}
					}
				} catch (error: any) {
					if (!(error instanceof EnvironmentNotFoundError)) send('env-error', { envId, message: error?.message || 'Stream connection lost' });
				} finally {
					if (reader) {
						readers.delete(reader);
						if (closed) reader.cancel().catch(() => {});
					}
				}
				if (closed) return;
				const timer = setTimeout(() => {
					timers.delete(timer);
					void follow(envId, attempt + 1);
				}, eventsRetryDelayMs(attempt));
				timers.add(timer);
			};
			for (const id of envIds) void follow(id, 0);
		},
		cancel() {
			closed = true;
			if (heartbeat) clearInterval(heartbeat);
			for (const t of timers) clearTimeout(t);
			for (const r of readers) r.cancel().catch(() => {});
		}
	});
	return new Response(stream, { headers: SSE_HEADERS });
}

