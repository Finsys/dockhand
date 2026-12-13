import { writable } from 'svelte/store';
import type { ContainerChange } from '$lib/utils/container-change-core';

// One shared connection to /api/container-events for every page that lists containers.
// A listener gets each change, or null after a reconnect: changes may have been missed
// while disconnected, so the list should refresh in full once.
type Listener = (change: ContainerChange | null) => void;

const listeners = new Set<Listener>();
export const containerEventsActive = writable(false);
export const containerEventsConnected = writable(false);
// Environments the server has no live events for: a list polls these instead.
let pollEnvIds: number[] = [];
export function envsToPoll(): readonly number[] {
	return pollEnvIds;
}
let source: EventSource | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
let attempts = 0;
let connectedOnce = false;

function connect() {
	source = new EventSource('/api/container-events');
	source.addEventListener('connected', (e) => {
		attempts = 0;
		try {
			pollEnvIds = (JSON.parse((e as MessageEvent).data).pollEnvIds as number[]) ?? [];
		} catch {
			pollEnvIds = [];
		}
		containerEventsConnected.set(true);
		if (connectedOnce) listeners.forEach((l) => l(null));
		connectedOnce = true;
	});
	source.addEventListener('change', (e) => {
		try {
			const change = JSON.parse((e as MessageEvent).data) as ContainerChange;
			listeners.forEach((l) => l(change));
		} catch {
			// A malformed frame changes nothing.
		}
	});
	source.onerror = () => {
		containerEventsConnected.set(false);
		source?.close();
		source = null;
		if (listeners.size === 0) return;
		// 1s, 2s, 4s ... capped at 30s.
		retry = setTimeout(connect, Math.min(30000, 1000 * 2 ** attempts++));
	};
}

function disconnect() {
	if (retry) clearTimeout(retry);
	retry = null;
	source?.close();
	source = null;
	attempts = 0;
	connectedOnce = false;
	containerEventsConnected.set(false);
}

/** Follow container changes in every environment the user can see. Returns the unsubscribe. */
export function onContainerChange(listener: Listener): () => void {
	listeners.add(listener);
	containerEventsActive.set(true);
	if (!source && !retry) connect();
	return () => {
		listeners.delete(listener);
		if (listeners.size === 0) {
			containerEventsActive.set(false);
			disconnect();
		}
	};
}
