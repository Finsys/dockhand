// Shared per-environment container stats: one sampling round per environment at a time,
// reused by every viewer while fresh. Samples are one-shot (no 1s daemon-side CPU wait),
// so CPU is computed against this cache's previous sample. sampleWithCpu is the
// cache-less variant for a single container. No docker/db imports.

import type { ContainerStats } from '../types';
import {
	calculateCpuPercent,
	calculateMemoryUsage,
	calculateMemoryLimit,
	calculateNetworkIO,
	calculateBlockIO,
	type DockerStatsPayload
} from './stats-calc-core';
import { mapLimit } from '../utils/container-scope-core';
import { containerDisplayName } from '../utils/container-display-name';

export interface StatsContainer {
	id: string;
	name: string;
	labels?: Record<string, string>;
}

/**
 * A payload whose CPU can be computed: as-is when the daemon filled `precpu_stats`
 * (it ignored one-shot), else with `prev` as the earlier sample. Null when there is
 * no earlier sample, or it is more than `maxPrevAgeMs` older (CPU would be the average
 * over that whole gap, not the current load).
 */
export function withPreviousSample(
	cur: DockerStatsPayload,
	prev: DockerStatsPayload | undefined,
	maxPrevAgeMs = Infinity
): DockerStatsPayload | null {
	const pre = cur.precpu_stats;
	if (pre?.system_cpu_usage || (cur.preread && !cur.preread.startsWith('0001-'))) return cur;
	if (!prev) return null;
	const age = Date.parse(cur.read ?? '') - Date.parse(prev.read ?? '');
	if (age > maxPrevAgeMs) return null;
	return {
		...cur,
		preread: prev.read,
		precpu_stats: {
			cpu_usage: { total_usage: prev.cpu_stats?.cpu_usage?.total_usage },
			system_cpu_usage: prev.cpu_stats?.system_cpu_usage
		}
	};
}

/**
 * One container's stats with a CPU delta outside the shared cache. A daemon that took
 * its own pre-sample (Docker on stream=false) answers in one call; one that did not
 * (Podman leaves preread at the zero date) is sampled again after `gapMs` and diffed
 * against the first sample.
 */
export async function sampleWithCpu(
	fetchStats: () => Promise<DockerStatsPayload>,
	sleep: (ms: number) => Promise<void>,
	gapMs: number
): Promise<DockerStatsPayload> {
	const first = await fetchStats();
	// A zero-date read means the container is not running: a second sample cannot help.
	if (withPreviousSample(first, undefined) || first.read?.startsWith('0001-')) return first;
	await sleep(gapMs);
	const second = await fetchStats().catch(() => null);
	if (!second) return first;
	return withPreviousSample(second, first) ?? second;
}

export function toContainerStats(container: StatsContainer, stats: DockerStatsPayload, cpuPercent: number): ContainerStats {
	const memory = calculateMemoryUsage(stats.memory_stats);
	const memoryLimit = calculateMemoryLimit(stats);
	const memoryPercent = memoryLimit > 0 ? (memory.usage / memoryLimit) * 100 : 0;
	const networkIO = calculateNetworkIO(stats);
	const blockIO = calculateBlockIO(stats);
	return {
		id: container.id,
		name: container.name,
		stack: container.labels?.['com.docker.compose.project'] ?? null,
		cpuPercent: Math.round(cpuPercent * 100) / 100,
		memoryUsage: memory.usage,
		memoryRaw: memory.raw,
		memoryCache: memory.cache,
		memoryLimit,
		memoryPercent: Math.round(memoryPercent * 100) / 100,
		networkRx: networkIO.rx,
		networkTx: networkIO.tx,
		blockRead: blockIO.read,
		blockWrite: blockIO.write
	};
}

export interface StatsSnapshot<C extends StatsContainer = StatsContainer> {
	running: C[];
	stats: ContainerStats[];
}

/** Above this many running containers a full stats sample is too costly for a dashboard refresh. */
export const TOP_SNAPSHOT_MAX_RUNNING = 100;

/**
 * Whether the dashboard may fall back to sampling every running container for the busiest
 * ones, when the environment does not report them itself (edge agent, metrics off).
 */
export function topFromSnapshotAllowed(runningCount: number): boolean {
	return runningCount <= TOP_SNAPSHOT_MAX_RUNNING;
}

/** The `limit` busiest containers of a snapshot by CPU, out of every running container. */
export function topContainersByCpu(snapshot: StatsSnapshot | null, limit: number) {
	const byId = new Map((snapshot?.running ?? []).map((c) => [c.id, c]));
	return (snapshot?.stats ?? [])
		.filter((st) => byId.has(st.id))
		.sort((a, b) => b.cpuPercent - a.cpuPercent)
		.slice(0, limit)
		.map((st) => ({
			id: st.id,
			name: st.name,
			displayName: containerDisplayName(byId.get(st.id)!),
			cpuPercent: st.cpuPercent,
			memoryPercent: st.memoryPercent
		}));
}

/**
 * The collector's reported busiest containers, limited to ones still running on the
 * environment's current host, or null when there is no report (use the cache instead).
 */
export function reportedTopContainers<T extends { id: string }>(
	reported: T[] | null,
	runningIds: Set<string>,
	limit: number
): T[] | null {
	return reported ? reported.filter((t) => runningIds.has(t.id)).slice(0, limit) : null;
}

export interface StatsCacheDeps<C extends StatsContainer> {
	listRunning: (envId: number) => Promise<C[]>;
	/** One raw stats payload, or null on timeout/error. */
	fetchRaw: (envId: number, containerId: string) => Promise<DockerStatsPayload | null>;
	now: () => number;
	sleep: (ms: number) => Promise<void>;
}

export interface StatsCacheOptions {
	/** A snapshot younger than this is served without sampling again. */
	ttlMs: number;
	concurrency: number;
	/** Gap before re-sampling containers that have no usable earlier sample. */
	coldGapMs: number;
	/** An earlier sample older than this is not used for CPU. */
	maxPrevAgeMs: number;
}

interface EnvEntry {
	at: number;
	snapshot: StatsSnapshot<any> | null;
	raw: Map<string, DockerStatsPayload>;
	inflight: Promise<StatsSnapshot<any>> | null;
}

export function createStatsCache<C extends StatsContainer>(deps: StatsCacheDeps<C>, opts: StatsCacheOptions) {
	const envs = new Map<number, EnvEntry>();

	async function sampleRound(envId: number, running: C[]) {
		const payloads = await mapLimit(running, opts.concurrency, (c) => deps.fetchRaw(envId, c.id).catch(() => null));
		return new Map(running.flatMap((c, i) => (payloads[i] ? [[c.id, payloads[i]!] as const] : [])));
	}

	async function sample(envId: number, entry: EnvEntry): Promise<StatsSnapshot<C>> {
		const running = await deps.listRunning(envId);
		const raw = await sampleRound(envId, running);
		const prev = new Map(entry.raw);
		// Containers with no usable earlier sample (cold start, newly started, unwatched for
		// a while) are sampled again after a short gap so their CPU has a recent delta.
		const usable = (c: C) => withPreviousSample(raw.get(c.id)!, prev.get(c.id), opts.maxPrevAgeMs);
		const fresh = running.filter((c) => raw.has(c.id) && !usable(c));
		if (fresh.length > 0) {
			for (const c of fresh) prev.set(c.id, raw.get(c.id)!);
			await deps.sleep(opts.coldGapMs);
			for (const [id, p] of await sampleRound(envId, fresh)) raw.set(id, p);
		}
		const stats: ContainerStats[] = [];
		for (const c of running) {
			const cur = raw.get(c.id);
			if (!cur) continue;
			const payload = withPreviousSample(cur, prev.get(c.id), opts.maxPrevAgeMs);
			stats.push(toContainerStats(c, cur, payload ? calculateCpuPercent(payload) : 0));
		}
		// A running container whose stats call failed this round keeps its earlier sample.
		entry.raw = new Map(running.flatMap((c) => {
			const p = raw.get(c.id) ?? entry.raw.get(c.id);
			return p ? [[c.id, p] as const] : [];
		}));
		return { running, stats };
	}

	return {
		/** The environment's stats, sampled now or reused while younger than the TTL. */
		get(envId: number): Promise<StatsSnapshot<C>> {
			let entry = envs.get(envId);
			if (!entry) {
				entry = { at: 0, snapshot: null, raw: new Map(), inflight: null };
				envs.set(envId, entry);
			}
			if (entry.snapshot && deps.now() - entry.at < opts.ttlMs) return Promise.resolve(entry.snapshot);
			if (entry.inflight) return entry.inflight;
			const e = entry;
			e.inflight = sample(envId, e)
				.then((snapshot) => {
					e.snapshot = snapshot;
					e.at = deps.now();
					return snapshot;
				})
				.catch((err) => {
					// An id that never produced a snapshot (unknown or unreachable env) keeps no entry.
					if (!e.snapshot && envs.get(envId) === e) envs.delete(envId);
					throw err;
				})
				.finally(() => {
					e.inflight = null;
				});
			return e.inflight;
		}
	};
}
