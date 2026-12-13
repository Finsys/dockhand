import { listContainers, getContainerStats } from '$lib/server/docker';
import { withTimeout } from '$lib/server/container-stats';
import { createStatsCache, sampleWithCpu } from '$lib/server/stats-cache-core';
import type { DockerStatsPayload } from '$lib/server/stats-calc-core';

// Every viewer of an environment's container stats (list, stream, stack totals) shares
// one sampling round instead of each request fanning out a stats call per container.
export const containerStatsCache = createStatsCache(
	{
		listRunning: async (envId) => {
			// A timed-out list fails the round (nothing cached) rather than reading as an empty env.
			const containers = await withTimeout(listContainers(true, envId), 10000, null);
			if (!containers) throw new Error('Timed out listing containers');
			return containers.filter((c) => c.state === 'running');
		},
		fetchRaw: (envId, id) =>
			withTimeout(getContainerStats(id, envId, true) as Promise<DockerStatsPayload>, 8000, null),
		now: () => Date.now(),
		sleep: (ms) => new Promise((r) => setTimeout(r, ms))
	},
	{ ttlMs: 4000, concurrency: 64, coldGapMs: 1000, maxPrevAgeMs: 60000 }
);

/** One container's stats with a usable CPU delta, for callers outside the shared cache. */
export function getContainerStatsWithCpu(id: string, envId?: number | null): Promise<DockerStatsPayload> {
	return sampleWithCpu(
		() => getContainerStats(id, envId) as Promise<DockerStatsPayload>,
		(ms) => new Promise((r) => setTimeout(r, ms)),
		1000
	);
}
