import type { RequestHandler } from './$types';
import { EnvironmentNotFoundError } from '$lib/server/docker';
import { authorize } from '$lib/server/authorize';
import { hasEnvironments } from '$lib/server/db';
import { containerStatsCache } from '$lib/server/container-stats-cache';

/**
 * @openapi
 * summary: Stream live CPU/memory/network/block-IO stats for all running containers in an environment (one snapshot round, then closes)
 * query: env:integer Environment id — an immediate "done" event is sent if omitted or no environments are configured (from GET /api/environments)
 * resp-200: text/event-stream SSE stream ("stat" events per container with {id,name,stack,cpuPercent,memoryUsage,memoryRaw,memoryCache,memoryLimit,memoryPercent,networkRx,networkTx,blockRead,blockWrite}, an "error" event on environment-not-found, then a final "done" event)
 * resp-403: Permission denied
 */
export const GET: RequestHandler = async ({ url, cookies }) => {
	const auth = await authorize(cookies);

	const envId = url.searchParams.get('env');
	const envIdNum = envId ? parseInt(envId) : undefined;

	if (auth.authEnabled && !await auth.can('containers', 'view', envIdNum)) {
		return new Response(JSON.stringify({ error: 'Permission denied' }), {
			status: 403,
			headers: { 'Content-Type': 'application/json' }
		});
	}

	if (!await hasEnvironments() || !envIdNum) {
		return new Response('event: done\ndata: {}\n\n', {
			headers: {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache',
				'Connection': 'keep-alive',
				'X-Accel-Buffering': 'no'
			}
		});
	}

	let controllerClosed = false;
	const stream = new ReadableStream({
		async start(controller) {
			const encoder = new TextEncoder();

			const safeEnqueue = (data: string) => {
				if (!controllerClosed) {
					try {
						controller.enqueue(encoder.encode(data));
					} catch {
						controllerClosed = true;
					}
				}
			};

			try {
				const { stats } = await containerStatsCache.get(envIdNum);
				for (const stat of stats) safeEnqueue(`event: stat\ndata: ${JSON.stringify(stat)}\n\n`);
			} catch (error: any) {
				if (error instanceof EnvironmentNotFoundError) {
					safeEnqueue(`event: error\ndata: ${JSON.stringify({ error: 'Environment not found' })}\n\n`);
				}
			}

			if (!controllerClosed) {
				safeEnqueue(`event: done\ndata: {}\n\n`);
				try {
					controller.close();
				} catch {
					// Already closed
				}
			}
		},
		cancel() {
			controllerClosed = true;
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
