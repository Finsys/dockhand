import { writable, get } from 'svelte/store';
import { currentEnvironment, environments } from './environment';

export interface DockerEvent {
	type: 'container' | 'image' | 'volume' | 'network';
	action: string;
	actor: {
		id: string;
		name: string;
		attributes: Record<string, string>;
	};
	time: number;
	timeNano: string;
}

export type EventCallback = (event: DockerEvent) => void;

// Connection state. The stream is open only while a page listens (onDockerEvent).
export const sseConnected = writable<boolean>(false);
export const dockerEventsActive = writable<boolean>(false);
export const sseError = writable<string | null>(null);
export const lastEvent = writable<DockerEvent | null>(null);

// Event listeners
const listeners: Set<EventCallback> = new Set();

let eventSource: EventSource | null = null;
let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
let wantsConnection = false; // Track intent to be connected (even for edge envs without eventSource)
let isEdgeMode = false; // Track if current env is edge (no SSE needed)
const MAX_RECONNECT_ATTEMPTS = 5;
const RECONNECT_DELAY = 3000;

// Check if environment is edge type (events come via Hawser WebSocket, not SSE)
function isEdgeEnvironment(envId: number | null | undefined): boolean {
	if (!envId) return false;
	const envList = get(environments);
	const env = envList.find(e => e.id === envId);
	return env?.connectionType === 'hawser-edge';
}

/** Follow docker events of the current environment; the first listener opens the stream, the last one closes it. */
export function onDockerEvent(callback: EventCallback): () => void {
	listeners.add(callback);
	if (listeners.size === 1) {
		dockerEventsActive.set(true);
		connectSSE(get(currentEnvironment)?.id);
	}
	return () => {
		if (!listeners.delete(callback) || listeners.size > 0) return;
		dockerEventsActive.set(false);
		wantsConnection = false;
		disconnectSSE();
	};
}

// Notify all listeners
function notifyListeners(event: DockerEvent) {
	lastEvent.set(event);
	listeners.forEach(callback => {
		try {
			callback(event);
		} catch (e) {
			console.error('Event listener error:', e);
		}
	});
}

function connectSSE(envId?: number | null) {
	// Close existing connection
	disconnectSSE();

	// Mark that we want to be connected
	wantsConnection = true;
	reconnectAttempts = 0;

	// Don't connect if no environment is selected
	if (!envId) {
		sseConnected.set(false);
		sseError.set(null);
		return;
	}

	// Edge environments receive events via Hawser agent WebSocket, not SSE
	if (isEdgeEnvironment(envId)) {
		isEdgeMode = true;
		// For edge environments, we're "connected" but via a different mechanism
		sseConnected.set(true);
		sseError.set(null);
		return;
	}

	isEdgeMode = false;
	const url = `/api/events?env=${envId}`;

	try {
		eventSource = new EventSource(url);

		eventSource.addEventListener('connected', (e) => {
			console.log('SSE connected:', JSON.parse(e.data));
			sseConnected.set(true);
			sseError.set(null);
			reconnectAttempts = 0;
		});

		eventSource.addEventListener('docker', (e) => {
			try {
				const event: DockerEvent = JSON.parse(e.data);
				notifyListeners(event);
			} catch (err) {
				console.error('Failed to parse docker event:', err);
			}
		});

		eventSource.addEventListener('heartbeat', () => {
			// Connection is alive
		});

		// Handle SSE error events (both server-sent and connection errors)
		eventSource.addEventListener('error', (e: Event) => {
			// Check if this is a server-sent error message (MessageEvent with data)
			const messageEvent = e as MessageEvent;
			if (messageEvent.data) {
				try {
					const data = JSON.parse(messageEvent.data);
					// Check if this is the edge environment message (fallback if env list wasn't loaded)
					if (data.message?.includes('Edge environments')) {
						isEdgeMode = true;
						sseConnected.set(true);
						sseError.set(null);
						if (eventSource) {
							eventSource.close();
							eventSource = null;
						}
						return;
					}
				} catch {
					// Not JSON, fall through to generic error handling
				}
			}

			// Skip reconnection if we're in edge mode
			if (isEdgeMode) {
				return;
			}

			console.error('SSE error:', e);
			sseConnected.set(false);

			// Attempt reconnection
			if (reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
				reconnectAttempts++;
				sseError.set(`Connection lost. Reconnecting (${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})...`);
				reconnectTimeout = setTimeout(() => {
					if (listeners.size === 0) return;
					const env = get(currentEnvironment);
					connectSSE(env?.id);
				}, RECONNECT_DELAY);
			} else {
				sseError.set('Connection failed. Refresh the page to retry.');
			}
		});

		eventSource.onerror = () => {
			// Handled by error event listener
		};

	} catch (error: any) {
		console.error('Failed to create EventSource:', error);
		sseError.set(error.message || 'Failed to connect');
		sseConnected.set(false);
	}
}

function disconnectSSE() {
	if (reconnectTimeout) {
		clearTimeout(reconnectTimeout);
		reconnectTimeout = null;
	}
	if (eventSource) {
		eventSource.close();
		eventSource = null;
	}
	// Don't reset wantsConnection here - it's reset by explicit calls
	sseConnected.set(false);
	isEdgeMode = false;
}

// Subscribe to environment changes and reconnect
let currentEnvId: number | null = null;
currentEnvironment.subscribe((env) => {
	const newEnvId = env?.id ?? null;
	if (newEnvId !== currentEnvId) {
		currentEnvId = newEnvId;
		// If no environment, disconnect
		if (!newEnvId) {
			disconnectSSE();
		} else if (wantsConnection && listeners.size > 0) {
			// Reconnect with new environment if we want to be connected
			// (using wantsConnection because eventSource is null for edge envs)
			connectSSE(newEnvId);
		}
	}
});

// --- Multi-environment view: ONE stream for every ticked environment ---
// A stream per environment would hold one of the six HTTP/1.1 connections a browser
// allows per origin each, starving the rest of the app; the server fans out instead.

export const scopedEventsActive = writable<boolean>(false);
export const scopedEventsConnected = writable<boolean>(false);

let scopedSubs = 0;

/** Follow docker events of the given environments until the returned stop is called. */
export function onScopedDockerEvents(
	envIds: readonly number[],
	callback: (envId: number, event: DockerEvent) => void
): () => void {
	const ids = envIds.filter((id) => !isEdgeEnvironment(id)); // edge agents push their own
	let closed = false;
	let es: EventSource | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let attempts = 0;
	scopedSubs++;
	scopedEventsActive.set(true);
	scopedEventsConnected.set(ids.length === 0);

	const open = () => {
		if (closed || ids.length === 0) return;
		// Always the list form (a trailing comma for one id), so every event carries its envId.
		es = new EventSource(`/api/events?env=${ids.join(',')}${ids.length === 1 ? ',' : ''}`);
		es.addEventListener('connected', () => {
			attempts = 0;
			scopedEventsConnected.set(true);
		});
		es.addEventListener('docker', (e) => {
			try {
				const data = JSON.parse((e as MessageEvent).data) as DockerEvent & { envId: number };
				callback(data.envId, data);
			} catch {
				// a malformed event is skipped
			}
		});
		// The connection itself failed; one environment's daemon being down arrives as
		// 'env-error' and is retried by the server.
		es.onerror = () => {
			es?.close();
			es = null;
			scopedEventsConnected.set(false);
			if (!closed && attempts++ < MAX_RECONNECT_ATTEMPTS) timer = setTimeout(open, RECONNECT_DELAY);
		};
	};
	open();

	return () => {
		closed = true;
		if (timer) clearTimeout(timer);
		es?.close();
		if (--scopedSubs === 0) {
			scopedEventsActive.set(false);
			scopedEventsConnected.set(false);
		}
	};
}

// Helper to check if action affects image list
export function isImageListChange(event: DockerEvent): boolean {
	if (event.type !== 'image') return false;
	return ['pull', 'push', 'delete', 'tag', 'untag', 'import'].includes(event.action);
}

// Helper to check if action affects volume list
export function isVolumeListChange(event: DockerEvent): boolean {
	if (event.type !== 'volume') return false;
	return ['create', 'destroy'].includes(event.action);
}

// Helper to check if action affects network list
export function isNetworkListChange(event: DockerEvent): boolean {
	if (event.type !== 'network') return false;
	return ['create', 'destroy', 'connect', 'disconnect'].includes(event.action);
}
