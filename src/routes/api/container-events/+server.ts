import type { RequestHandler } from './$types';
import { json } from '@sveltejs/kit';
import { containerEventEmitter } from '$lib/server/event-collector';
import { authorize } from '$lib/server/authorize';
import { containerChangeFor, envsWithoutLiveEvents } from '$lib/server/container-events-core';
import { getEnvironments } from '$lib/server/db';
import { isCollectorDisabled } from '$lib/server/subprocess-manager';
import { collectionSwitches } from '$lib/server/collection-flags-core';

/**
 * GET /api/container-events - Live container changes across every environment
 *
 * @openapi
 * summary: Stream container changes (start, stop, pause, remove, health, ...) from every environment where the caller may view containers, over Server-Sent Events
 * description: Fed by the server-side event collection that also records Activity, so one stream covers all environments, edge included. `connected` carries `pollEnvIds`, the environments with no live events (collection off), which a list has to poll instead. Each `change` event carries `{envId, containerId, action}`; lists refetch the named environment. A `heartbeat` keeps proxies from closing the connection.
 * resp-200: Server-Sent Events stream (text/event-stream) emitting connected, heartbeat and change events
 * resp-403: Permission denied (requires the containers:view permission)
 */
export const GET: RequestHandler = async ({ cookies }) => {
	const auth = await authorize(cookies);
	if (auth.authEnabled && !await auth.can('containers', 'view')) {
		return json({ error: 'Permission denied' }, { status: 403 });
	}

	// null = every environment; Enterprise non-admins see only the environments where a
	// role grants them containers:view, not every environment they can reach.
	let accessibleEnvIds: number[] | null = null;
	if (auth.isEnterprise && auth.authEnabled && !auth.isAdmin) {
		const reachable = (await auth.getAccessibleEnvironmentIds()) ?? (await getEnvironments()).map((e) => e.id);
		const allowed = await Promise.all(reachable.map((id) => auth.can('containers', 'view', id)));
		accessibleEnvIds = reachable.filter((_, i) => allowed[i]);
	}

	const pollEnvIds = envsWithoutLiveEvents(await getEnvironments(), isCollectorDisabled(), collectionSwitches(), accessibleEnvIds);

	let heartbeat: ReturnType<typeof setInterval> | null = null;
	let onEvent: ((event: any) => void) | null = null;

	const stream = new ReadableStream({
		start(controller) {
			const encoder = new TextEncoder();
			const send = (type: string, data: unknown) => {
				try {
					controller.enqueue(encoder.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
				} catch {
					// The client went away; cancel() cleans up.
				}
			};
			send('connected', { timestamp: new Date().toISOString(), pollEnvIds });
			// Every 5s, under the 10s idle timeout of the reverse proxy.
			heartbeat = setInterval(() => send('heartbeat', {}), 5000);
			onEvent = (event) => {
				const change = containerChangeFor(event, accessibleEnvIds);
				if (change) send('change', change);
			};
			containerEventEmitter.on('event', onEvent);
		},
		cancel() {
			if (heartbeat) clearInterval(heartbeat);
			if (onEvent) containerEventEmitter.off('event', onEvent);
			heartbeat = null;
			onEvent = null;
		}
	});

	return new Response(stream, {
		headers: {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache',
			'Connection': 'keep-alive',
			'X-Accel-Buffering': 'no'
		}
	});
};
