// @ts-expect-error -- bun:test is a runtime built-in with no types installed
import { describe, test, expect } from 'bun:test';
import {
	withPreviousSample,
	createStatsCache,
	toContainerStats,
	sampleWithCpu,
	topContainersByCpu,
	reportedTopContainers,
	topFromSnapshotAllowed,
	TOP_SNAPSHOT_MAX_RUNNING
} from '../src/lib/server/stats-cache-core';
import { calculateCpuPercent } from '../src/lib/server/stats-calc-core';
import { DISPLAY_NAME_LABEL } from '../src/lib/utils/container-display-name';
import type { DockerStatsPayload } from '../src/lib/server/stats-calc-core';

const ZERO_TIME = '0001-01-01T00:00:00Z';

/** A one-shot payload as a daemon on API 1.41+ returns it: empty precpu, zero preread. */
function oneShot(total: number, system: number, cpus = 4): DockerStatsPayload {
	return {
		read: new Date(system).toISOString(),
		preread: ZERO_TIME,
		cpu_stats: { cpu_usage: { total_usage: total }, system_cpu_usage: system, online_cpus: cpus },
		precpu_stats: { cpu_usage: { total_usage: 0 } },
		memory_stats: { usage: 100, limit: 1000 }
	};
}

describe('withPreviousSample', () => {
	test('a payload the daemon filled precpu for is used as-is', () => {
		const p = { ...oneShot(3e9, 110e9), preread: '2026-01-01T00:00:00Z', precpu_stats: { cpu_usage: { total_usage: 1e9 }, system_cpu_usage: 100e9 } };
		expect(withPreviousSample(p, undefined)).toBe(p);
	});

	test('a one-shot payload takes its precpu from the previous sample', () => {
		const out = withPreviousSample(oneShot(3e9, 110e9), oneShot(1e9, 100e9))!;
		expect(out.precpu_stats).toEqual({ cpu_usage: { total_usage: 1e9 }, system_cpu_usage: 100e9 });
	});

	test('a previous sample older than the limit is not used', () => {
		const prev = { ...oneShot(1e9, 100e9), read: '2026-01-01T00:00:00Z' };
		const recent = { ...oneShot(3e9, 110e9), read: '2026-01-01T00:00:15Z' };
		const late = { ...oneShot(3e9, 110e9), read: '2026-01-01T00:00:15.001Z' };
		expect(withPreviousSample(recent, prev, 15000)).not.toBeNull();
		expect(withPreviousSample(late, prev, 15000)).toBeNull();
	});

	test('a one-shot payload with no previous sample has no CPU to compute', () => {
		expect(withPreviousSample(oneShot(3e9, 110e9), undefined)).toBeNull();
	});

	test('a Windows payload with a real preread (daemon ignored one-shot) is used as-is', () => {
		const p: DockerStatsPayload = { read: '2026-01-01T00:00:01Z', preread: '2026-01-01T00:00:00Z', num_procs: 2, cpu_stats: { cpu_usage: { total_usage: 5e6 } }, precpu_stats: { cpu_usage: { total_usage: 0 } }, memory_stats: { privateworkingset: 10 } };
		expect(withPreviousSample(p, undefined)).toBe(p);
	});

	test('a Windows one-shot payload gets the previous read time as preread', () => {
		const prev: DockerStatsPayload = { read: '2026-01-01T00:00:00Z', preread: ZERO_TIME, num_procs: 2, cpu_stats: { cpu_usage: { total_usage: 0 } }, memory_stats: { privateworkingset: 10 } };
		const cur: DockerStatsPayload = { read: '2026-01-01T00:00:05Z', preread: ZERO_TIME, num_procs: 2, cpu_stats: { cpu_usage: { total_usage: 5e6 } }, memory_stats: { privateworkingset: 10 } };
		expect(withPreviousSample(cur, prev)!.preread).toBe('2026-01-01T00:00:00Z');
	});
});

/** A fake daemon: per sample the system counter advances 1e9 ns and the container counter `rate` of that. */
function fakeDaemon(opts: { ids: string[]; honoursOneShot?: boolean; rate?: number; cpus?: number; failing?: Set<string> }) {
	let rate = opts.rate ?? 0.1;
	const cpus = opts.cpus ?? 4;
	let clock = 100e9;
	let total = 0;
	let inFlight = 0;
	let maxInFlight = 0;
	const calls = { list: 0, fetch: 0, sleep: 0 };
	const sleeps: number[] = [];
	const payload = (): DockerStatsPayload => {
		clock += 1e9;
		total += 1e9 * rate;
		const read = new Date(now).toISOString();
		if (opts.honoursOneShot === false) {
			const preSystem = clock - 1e9;
			return {
				...oneShot(total, clock, cpus),
				read,
				preread: new Date(now - 1000).toISOString(),
				precpu_stats: { cpu_usage: { total_usage: total - 1e9 * rate }, system_cpu_usage: preSystem }
			};
		}
		return { ...oneShot(total, clock, cpus), read };
	};
	return {
		calls,
		sleeps,
		setRate: (r: number) => { rate = r; },
		maxInFlight: () => maxInFlight,
		deps: {
			listRunning: async () => {
				calls.list++;
				return opts.ids.map((id) => ({ id, name: `n-${id}`, labels: { 'com.docker.compose.project': 's' } }));
			},
			fetchRaw: async (_env: number, id: string) => {
				calls.fetch++;
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				await new Promise((r) => setTimeout(r, 1));
				inFlight--;
				if (id === 'throws') throw new Error('No such container');
				if (opts.failing?.has(id)) return null;
				return id === 'broken' ? null : payload();
			},
			now: () => now,
			sleep: async (ms: number) => { calls.sleep++; sleeps.push(ms); }
		}
	};
}
let now = 0;
const OPTS = { ttlMs: 4000, concurrency: 2, coldGapMs: 1000, maxPrevAgeMs: 15000 };

describe('createStatsCache', () => {
	test('a cold one-shot daemon is sampled twice so the first answer already has CPU', async () => {
		now = 0;
		const d = fakeDaemon({ ids: ['a', 'b'] });
		const cache = createStatsCache(d.deps, OPTS);
		const snap = await cache.get(1);
		expect(d.calls).toEqual({ list: 1, fetch: 4, sleep: 1 });
		expect(d.sleeps).toEqual([1000]);
		// rate 0.1 of the system counter across 4 CPUs: 0.1 * 4 * 100 = 40%.
		expect(snap.stats.map((s) => s.cpuPercent)).toEqual([40, 40]);
		expect(snap.stats.map((s) => s.stack)).toEqual(['s', 's']);
	});

	test('a daemon that ignores one-shot is sampled once and uses its own precpu', async () => {
		now = 0;
		const d = fakeDaemon({ ids: ['a'], honoursOneShot: false });
		const snap = await createStatsCache(d.deps, OPTS).get(1);
		expect(d.calls).toEqual({ list: 1, fetch: 1, sleep: 0 });
		expect(snap.stats[0].cpuPercent).toBe(40);
	});

	test('concurrent viewers share one sampling round', async () => {
		now = 0;
		const d = fakeDaemon({ ids: ['a', 'b', 'c'] });
		const cache = createStatsCache(d.deps, OPTS);
		const [x, y, z] = await Promise.all([cache.get(1), cache.get(1), cache.get(1)]);
		expect(d.calls.list).toBe(1);
		expect(d.calls.fetch).toBe(6);
		expect(x).toBe(y);
		expect(y).toBe(z);
	});

	test('a fresh snapshot is reused; a stale one is resampled once against the previous sample', async () => {
		now = 10000;
		const d = fakeDaemon({ ids: ['a'] });
		const cache = createStatsCache(d.deps, OPTS);
		const first = await cache.get(1);
		now = 13999;
		expect(await cache.get(1)).toBe(first);
		expect(d.calls.fetch).toBe(2);
		now = 14000;
		const second = await cache.get(1);
		expect(second).not.toBe(first);
		expect(d.calls).toEqual({ list: 2, fetch: 3, sleep: 1 });
		expect(second.stats[0].cpuPercent).toBe(40);
	});

	test('CPU covers only the interval since the last round, not since an older one', async () => {
		now = 0;
		const d = fakeDaemon({ ids: ['a'] });
		const cache = createStatsCache(d.deps, OPTS);
		await cache.get(1);
		now = 5000;
		await cache.get(1);
		d.setRate(0.2);
		now = 10000;
		// 0.2 of the system counter across 4 CPUs over the last interval only: 80%.
		expect((await cache.get(1)).stats[0].cpuPercent).toBe(80);
	});

	test('environments are sampled independently', async () => {
		now = 0;
		const d = fakeDaemon({ ids: ['a'] });
		const cache = createStatsCache(d.deps, OPTS);
		await cache.get(1);
		await cache.get(2);
		expect(d.calls.list).toBe(2);
	});

	test('stats calls stay within the concurrency limit', async () => {
		now = 0;
		const d = fakeDaemon({ ids: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] });
		await createStatsCache(d.deps, { ...OPTS, concurrency: 3 }).get(1);
		expect(d.maxInFlight()).toBe(3);
	});

	test('a container whose stats call fails is left out, the rest are kept', async () => {
		now = 0;
		const d = fakeDaemon({ ids: ['a', 'broken'] });
		const snap = await createStatsCache(d.deps, OPTS).get(1);
		expect(snap.stats.map((s) => s.id)).toEqual(['a']);
		expect(snap.running.map((c) => c.id)).toEqual(['a', 'broken']);
	});

	test('a container first seen in a warm round is re-sampled on its own so it has CPU at once', async () => {
		now = 0;
		const ids = ['a'];
		const d = fakeDaemon({ ids });
		const cache = createStatsCache(d.deps, OPTS);
		await cache.get(1);
		ids.push('new');
		now = 5000;
		const snap = await cache.get(1);
		// Round 2: both containers once, then only 'new' again.
		expect(d.calls).toEqual({ list: 2, fetch: 5, sleep: 2 });
		expect(snap.stats.map((s) => [s.id, s.cpuPercent])).toEqual([['a', 40], ['new', 40]]);
	});

	test('a warm round with no new containers does not wait', async () => {
		now = 0;
		const d = fakeDaemon({ ids: ['a', 'b'] });
		const cache = createStatsCache(d.deps, OPTS);
		await cache.get(1);
		now = 5000;
		await cache.get(1);
		expect(d.calls).toEqual({ list: 2, fetch: 6, sleep: 1 });
	});

	test('after a long unwatched gap CPU comes from a fresh 1s re-sample, not the whole gap', async () => {
		now = 0;
		const d = fakeDaemon({ ids: ['a'] });
		const cache = createStatsCache(d.deps, OPTS);
		await cache.get(1);
		d.setRate(0.2);
		now = 3_600_000;
		const snap = await cache.get(1);
		expect(d.calls.sleep).toBe(2);
		// Only the re-sample interval, at the new rate: 0.2 * 4 * 100.
		expect(snap.stats[0].cpuPercent).toBe(80);
	});

	test('a container whose stats call throws is left out without failing the round', async () => {
		now = 0;
		const d = fakeDaemon({ ids: ['a', 'throws'] });
		const snap = await createStatsCache(d.deps, OPTS).get(1);
		expect(snap.stats.map((s) => s.id)).toEqual(['a']);
		expect(snap.running.map((c) => c.id)).toEqual(['a', 'throws']);
	});

	test('a container whose stats call failed in one round keeps its earlier sample', async () => {
		now = 0;
		const failing = new Set<string>();
		const d = fakeDaemon({ ids: ['a', 'b'], failing });
		const cache = createStatsCache(d.deps, OPTS);
		await cache.get(1);
		failing.add('b');
		now = 5000;
		expect((await cache.get(1)).stats.map((s) => s.id)).toEqual(['a']);
		failing.delete('b');
		now = 10000;
		const snap = await cache.get(1);
		expect(d.calls.sleep).toBe(1);
		expect(snap.stats.map((s) => [s.id, s.cpuPercent])).toEqual([['a', 40], ['b', 40]]);
	});

	test('a failed list keeps the earlier samples for the next round', async () => {
		now = 0;
		let fail = false;
		const d = fakeDaemon({ ids: ['a'] });
		const cache = createStatsCache({ ...d.deps, listRunning: async () => { if (fail) throw new Error('Timed out listing containers'); return d.deps.listRunning(); } }, OPTS);
		await cache.get(1);
		fail = true;
		now = 5000;
		await expect(cache.get(1)).rejects.toThrow('Timed out');
		fail = false;
		now = 10000;
		await cache.get(1);
		expect(d.calls.sleep).toBe(1);
	});

	test('a failed round is not cached: the next viewer samples again', async () => {
		now = 0;
		let fail = true;
		const d = fakeDaemon({ ids: ['a'] });
		const cache = createStatsCache({ ...d.deps, listRunning: async (e: number) => { if (fail) throw new Error('down'); return d.deps.listRunning(); } }, OPTS);
		await expect(cache.get(1)).rejects.toThrow('down');
		fail = false;
		const snap = await cache.get(1);
		expect(snap.stats.length).toBe(1);
	});
});

describe('toContainerStats', () => {
	test('maps every field of a Linux payload, rounding the percentages', () => {
		const payload: DockerStatsPayload = {
			memory_stats: { usage: 3000, limit: 9000, stats: { inactive_file: 1000 } },
			networks: { eth0: { rx_bytes: 11, tx_bytes: 22 }, eth1: { rx_bytes: 100, tx_bytes: 200 } },
			blkio_stats: { io_service_bytes_recursive: [{ op: 'Read', value: 5 }, { op: 'Write', value: 7 }, { op: 'read', value: 1 }] }
		};
		const s = toContainerStats({ id: 'abc', name: 'web-1', labels: { 'com.docker.compose.project': 'web' } }, payload, 12.3456);
		expect(s).toEqual({
			id: 'abc',
			name: 'web-1',
			stack: 'web',
			cpuPercent: 12.35,
			memoryUsage: 2000,
			memoryRaw: 3000,
			memoryCache: 1000,
			memoryLimit: 9000,
			// 2000 / 9000 = 22.222...%
			memoryPercent: 22.22,
			networkRx: 111,
			networkTx: 222,
			blockRead: 6,
			blockWrite: 7
		});
	});

	test('no memory limit gives 0%, not NaN', () => {
		const s = toContainerStats({ id: 'a', name: 'a' }, { memory_stats: { usage: 10 } }, 0);
		expect(s.memoryPercent).toBe(0);
	});
});

// Real stream=false payloads from Podman 5.4.2, five seconds apart, of a container
// capped at 0.25 CPU running a busy loop. Podman leaves preread at the zero date and
// precpu empty in this mode, so a single sample carries no CPU delta.
const PODMAN_FIRST: DockerStatsPayload = { read: '2026-12-04T08:29:34.873678625+01:00', preread: ZERO_TIME, cpu_stats: { cpu: 0, cpu_usage: { total_usage: 778895000 }, system_cpu_usage: 16083427587000, online_cpus: 16 } as DockerStatsPayload['cpu_stats'], precpu_stats: { cpu_usage: { total_usage: 0 } }, memory_stats: { usage: 65536, limit: 1010159616 } };
const PODMAN_SECOND: DockerStatsPayload = { read: '2026-12-04T08:29:39.937501344+01:00', preread: ZERO_TIME, cpu_stats: { cpu: 0, cpu_usage: { total_usage: 2051624000 }, system_cpu_usage: 16084728462000, online_cpus: 16 } as DockerStatsPayload['cpu_stats'], precpu_stats: { cpu_usage: { total_usage: 0 } }, memory_stats: { usage: 65536, limit: 1010159616 } };

describe('sampleWithCpu', () => {
	test('a daemon that took its own pre-sample answers in one call', async () => {
		const docker: DockerStatsPayload = { ...oneShot(3e9, 110e9), preread: '2026-01-01T00:00:00Z', precpu_stats: { cpu_usage: { total_usage: 1e9 }, system_cpu_usage: 100e9 } };
		let calls = 0;
		const sleeps: number[] = [];
		const out = await sampleWithCpu(async () => { calls++; return docker; }, async (ms) => { sleeps.push(ms); }, 1000);
		expect(out).toBe(docker);
		expect(calls).toBe(1);
		expect(sleeps).toEqual([]);
	});

	test('Podman: a second sample after the gap gives the real CPU (~25% for a 0.25 CPU cap), not ~0%', async () => {
		const seq = [PODMAN_FIRST, PODMAN_SECOND];
		const sleeps: number[] = [];
		const out = await sampleWithCpu(async () => seq.shift()!, async (ms) => { sleeps.push(ms); }, 1000);
		expect(sleeps).toEqual([1000]);
		// 1.272729e9 ns of CPU over 5.0638s of wall clock: 25.13%.
		expect(calculateCpuPercent(out)).toBeCloseTo(25.13, 1);
		// A single Podman sample on its own reads ~0% (preread is the zero date).
		expect(calculateCpuPercent(PODMAN_SECOND)).toBeLessThan(0.01);
	});

	test('a container that is not running (zero-date read) is not sampled again', async () => {
		const stopped: DockerStatsPayload = { read: ZERO_TIME, preread: ZERO_TIME, cpu_stats: { cpu_usage: { total_usage: 0 } }, precpu_stats: { cpu_usage: { total_usage: 0 } } };
		let calls = 0;
		const sleeps: number[] = [];
		const out = await sampleWithCpu(async () => { calls++; return stopped; }, async (ms) => { sleeps.push(ms); }, 1000);
		expect(out).toBe(stopped);
		expect(calls).toBe(1);
		expect(sleeps).toEqual([]);
	});

	test('a container removed during the gap returns the first sample instead of failing', async () => {
		let calls = 0;
		const out = await sampleWithCpu(async () => {
			if (calls++ === 0) return PODMAN_FIRST;
			throw new Error('No such container');
		}, async () => {}, 1000);
		expect(out).toBe(PODMAN_FIRST);
	});
});

describe('topContainersByCpu', () => {
	const stat = (id: string, cpu: number) => ({ ...toContainerStats({ id, name: `n-${id}` }, { memory_stats: { usage: 1, limit: 4 } }, cpu) });

	test('picks the busiest containers out of every running one, not the first few listed', () => {
		const running = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, name: `n-c${i}` }));
		// The busiest container is the last one listed.
		const stats = running.map((c, i) => stat(c.id, i === 11 ? 216 : i));
		const top = topContainersByCpu({ running, stats }, 3);
		expect(top.map((t) => [t.id, t.cpuPercent])).toEqual([['c11', 216], ['c10', 10], ['c9', 9]]);
	});

	test('uses the display-name label and carries id and memory', () => {
		const running = [{ id: 'a', name: 'web-1', labels: { [DISPLAY_NAME_LABEL]: 'Web' } }];
		const [t] = topContainersByCpu({ running, stats: [stat('a', 5)] }, 8);
		expect(t).toEqual({ id: 'a', name: 'n-a', displayName: 'Web', cpuPercent: 5, memoryPercent: 25 });
	});

	test('skips stats for containers no longer running, and handles no snapshot', () => {
		expect(topContainersByCpu({ running: [], stats: [stat('gone', 50)] }, 8)).toEqual([]);
		// A stopped container's stale stat must not take a slot from a running one.
		const running = [{ id: 'a', name: 'n-a' }];
		expect(topContainersByCpu({ running, stats: [stat('gone', 99), stat('a', 1)] }, 1).map((t) => t.id)).toEqual(['a']);
		expect(topContainersByCpu(null, 8)).toEqual([]);
	});
});

describe('reportedTopContainers', () => {
	const r = (id: string, cpu: number) => ({ id, name: id, displayName: id, cpuPercent: cpu, memoryPercent: 0 });

	test('no report means use the cache', () => {
		expect(reportedTopContainers(null, new Set(['a']), 8)).toBeNull();
	});

	test('drops containers that are no longer running, then limits', () => {
		const out = reportedTopContainers([r('gone', 90), r('a', 50), r('b', 40), r('c', 30)], new Set(['a', 'b', 'c']), 2);
		expect(out!.map((t) => t.id)).toEqual(['a', 'b']);
	});

	test('an env with nothing running shows an empty list, not the stale report', () => {
		expect(reportedTopContainers([r('a', 50)], new Set(), 8)).toEqual([]);
	});
});

describe('topFromSnapshotAllowed', () => {
	test('a small environment may be sampled for its busiest containers', () => {
		expect(topFromSnapshotAllowed(0)).toBe(true);
		expect(topFromSnapshotAllowed(TOP_SNAPSHOT_MAX_RUNNING)).toBe(true);
	});

	test('the limit is 100 running containers', () => {
		expect(TOP_SNAPSHOT_MAX_RUNNING).toBe(100);
		expect(topFromSnapshotAllowed(100)).toBe(true);
		expect(topFromSnapshotAllowed(101)).toBe(false);
	});

	test('a large one is not sampled on every dashboard refresh', () => {
		expect(topFromSnapshotAllowed(TOP_SNAPSHOT_MAX_RUNNING + 1)).toBe(false);
		expect(topFromSnapshotAllowed(500)).toBe(false);
	});
});

