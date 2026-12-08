import { describe, test, expect } from 'bun:test';
import {
	mergeScopedResources,
	singleFlight,
	progressiveRows,
	replaceEnvRows,
	replaceEnvKeys,
	scopedRowKey,
	type ScopedResult,
	keepNewerEnvs,
	pickEnvKeys,
	createEnvFetchGuard
} from '../src/lib/utils/scoped-fetch-core';

interface Vol {
	name: string;
	driver: string;
}

const ok = (envId: number, envName: string, rows: Vol[]): ScopedResult<Vol> => ({
	envId,
	envName,
	rows
});
const fail = (envId: number, envName: string, error?: string): ScopedResult<Vol> => ({
	envId,
	envName,
	rows: null,
	error
});

describe('mergeScopedResources', () => {
	test('tags every row with its environment, in scope order', () => {
		const merged = mergeScopedResources(
			[
				ok(1, 'prod', [{ name: 'data', driver: 'local' }]),
				ok(2, 'staging', [{ name: 'cache', driver: 'local' }])
			],
			(v) => v.name
		);
		expect(merged.rows.map((r) => [r.envId, r.envName, r.name])).toEqual([
			[1, 'prod', 'data'],
			[2, 'staging', 'cache']
		]);
		expect(merged.failed).toEqual([]);
	});

	test('a name shared across environments produces distinct rowKeys', () => {
		const merged = mergeScopedResources(
			[
				ok(1, 'prod', [{ name: 'postgres', driver: 'local' }]),
				ok(2, 'staging', [{ name: 'postgres', driver: 'local' }])
			],
			(v) => v.name
		);
		expect(merged.rows).toHaveLength(2);
		expect(merged.rows[0].rowKey).not.toBe(merged.rows[1].rowKey);
		expect(merged.rows[0].rowKey).toBe(scopedRowKey(1, 'postgres'));
		expect(merged.rows[1].rowKey).toBe(scopedRowKey(2, 'postgres'));
	});

	test('the separator keeps (env, identity) pairs that concatenate to the same string distinct', () => {
		// Without a separator scopedRowKey(11,'x') and scopedRowKey(1,'1x') both read '11x',
		// collapsing two different rows to one keyField; pin the boundary independent of SEP.
		expect(scopedRowKey(11, 'x')).not.toBe(scopedRowKey(1, '1x'));
		expect(scopedRowKey(1, 'postgres')).toContain('\u001f');
	});

	test('rowKey carries the environment, so the same daemon added twice stays distinct', () => {
		// Two environments pointing at the same daemon return the same volume name; the
		// environment id in the rowKey is what keeps the two rows apart.
		const merged = mergeScopedResources(
			[ok(7, 'env-a', [{ name: 'v', driver: 'local' }]), ok(8, 'env-b', [{ name: 'v', driver: 'local' }])],
			(v) => v.name
		);
		const keys = new Set(merged.rows.map((r) => r.rowKey));
		expect(keys.size).toBe(2);
	});

	test('a failed environment is reported, not dropped silently, and does not sink the others', () => {
		const merged = mergeScopedResources(
			[
				ok(1, 'prod', [{ name: 'data', driver: 'local' }]),
				fail(2, 'staging', 'host offline'),
				ok(3, 'dev', [{ name: 'tmp', driver: 'local' }])
			],
			(v) => v.name
		);
		expect(merged.rows.map((r) => r.name)).toEqual(['data', 'tmp']);
		expect(merged.failed).toEqual([{ envId: 2, envName: 'staging', error: 'host offline' }]);
	});

	test('a failure with no message gets a default reason', () => {
		const merged = mergeScopedResources([fail(2, 'staging')], (v) => v.name);
		expect(merged.failed[0].error).toBe('failed to load');
	});

	test('empty scope yields no rows and no failures', () => {
		const merged = mergeScopedResources<Vol>([], (v) => v.name);
		expect(merged.rows).toEqual([]);
		expect(merged.failed).toEqual([]);
	});

	test('does not mutate the source rows', () => {
		const row = { name: 'data', driver: 'local' };
		mergeScopedResources([ok(1, 'prod', [row])], (v) => v.name);
		expect(row).toEqual({ name: 'data', driver: 'local' });
		expect('envId' in row).toBe(false);
	});
});

describe('singleFlight', () => {
	const tick = () => new Promise((r) => setTimeout(r, 0));
	function deferredTask() {
		const pending: (() => void)[] = [];
		let active = 0;
		let maxActive = 0;
		let runs = 0;
		const task = () => {
			runs++;
			active++;
			maxActive = Math.max(maxActive, active);
			return new Promise<void>((resolve) => pending.push(() => { active--; resolve(); }));
		};
		return { task, finishNext: () => pending.shift()?.(), stats: () => ({ runs, maxActive, waiting: pending.length }) };
	}

	test('calls during a run never overlap and coalesce into exactly one more run', async () => {
		const d = deferredTask();
		const run = singleFlight(d.task);
		const calls = [run(), run(), run(), run()];
		let lateSettled = false;
		calls[3].then(() => { lateSettled = true; });
		expect(d.stats()).toEqual({ runs: 1, maxActive: 1, waiting: 1 });
		d.finishNext();
		await tick();
		expect(d.stats()).toEqual({ runs: 2, maxActive: 1, waiting: 1 });
		// A call made during the first run waits for the run that started after it.
		expect(lateSettled).toBe(false);
		d.finishNext();
		await Promise.all(calls);
		expect(d.stats()).toEqual({ runs: 2, maxActive: 1, waiting: 0 });
	});

	test('abort when the page goes away cancels the run and drops the queued one', async () => {
		const d = deferredTask();
		const run = singleFlight(d.task);
		const first = run();
		run(); // a change arrived mid-run
		run.abort();
		d.finishNext();
		await tick();
		expect(d.stats()).toEqual({ runs: 1, maxActive: 1, waiting: 0 });
		await first;
	});

	test('abort then run (a scope change) still loads once more', async () => {
		const d = deferredTask();
		const run = singleFlight(d.task);
		const first = run();
		run.abort();
		run();
		d.finishNext();
		await tick();
		expect(d.stats().runs).toBe(2);
		d.finishNext();
		await first;
	});

	test('the last write comes from a run that started after the latest call', async () => {
		let scope = 'A';
		let shown = '';
		const resolvers: (() => void)[] = [];
		const run = singleFlight(async () => {
			const seen = scope;
			await new Promise<void>((r) => resolvers.push(r));
			shown = seen;
		});
		const first = run();
		scope = 'B';
		const second = run();
		resolvers.shift()!();
		await tick();
		expect(shown).toBe('A');
		resolvers.shift()!();
		await Promise.all([first, second]);
		expect(shown).toBe('B');
	});

	test('a call after the work settles starts a new run', async () => {
		let runs = 0;
		const run = singleFlight(async () => { runs++; });
		await run();
		await run();
		expect(runs).toBe(2);
	});

	test('a failing run does not wedge it', async () => {
		let fail = true;
		let runs = 0;
		const run = singleFlight(async () => { runs++; if (fail) throw new Error('boom'); });
		await expect(run()).rejects.toThrow('boom');
		fail = false;
		await run();
		expect(runs).toBe(2);
	});

	test('abort cuts a slow run short; the follow-up runs at once with a fresh signal and writes', async () => {
		let scope = 'A';
		let shown = '';
		const signals: AbortSignal[] = [];
		const run = singleFlight(async (signal) => {
			signals.push(signal);
			const seen = scope;
			// A slow host: settles only when aborted, or after a long time.
			await new Promise<void>((r) => {
				const t = setTimeout(r, 10_000);
				signal.addEventListener('abort', () => { clearTimeout(t); r(); });
				if (seen === 'B') { clearTimeout(t); r(); }
			});
			if (signal.aborted) return;
			shown = seen;
		});
		const first = run();
		scope = 'B';
		run.abort();
		const second = run();
		await Promise.all([first, second]);
		expect(signals.length).toBe(2);
		expect(signals[0].aborted).toBe(true);
		expect(signals[1].aborted).toBe(false);
		expect(shown).toBe('B');
	});

	test('abort with nothing running is a no-op', async () => {
		let runs = 0;
		const run = singleFlight(async () => { runs++; });
		run.abort();
		await run();
		expect(runs).toBe(1);
	});
});

describe('progressiveRows', () => {
	const row = (envId: number | undefined, name: string) => ({ envId, name });

	test('shows the finished environments next to what is on screen for those still loading', () => {
		const previous = [row(1, 'old-a'), row(2, 'old-b'), row(3, 'old-c')];
		const done = [row(1, 'new-a')];
		expect(progressiveRows(done, previous, [2, 3])).toEqual([row(1, 'new-a'), row(2, 'old-b'), row(3, 'old-c')]);
	});

	test('a finished environment replaces its old rows instead of doubling them', () => {
		const out = progressiveRows([row(1, 'a')], [row(1, 'a'), row(2, 'b')], [2]);
		expect(out.filter((r) => r.envId === 1)).toHaveLength(1);
	});

	test('an environment that left the scope disappears at once', () => {
		// 9 was unticked: not pending, not done.
		expect(progressiveRows([row(1, 'a')], [row(9, 'gone'), row(2, 'b')], [2])).toEqual([row(1, 'a'), row(2, 'b')]);
	});

	test('single-view rows (no env) never leak into a multi-view load', () => {
		expect(progressiveRows([], [row(undefined, 'single')], [1, 2])).toEqual([]);
	});

	test('a newly ticked environment has nothing to keep and shows up when it finishes', () => {
		expect(progressiveRows([], [row(1, 'a')], [1, 4])).toEqual([row(1, 'a')]);
		expect(progressiveRows([row(4, 'd')], [row(1, 'a')], [1])).toEqual([row(4, 'd'), row(1, 'a')]);
	});
});

describe('replaceEnvRows', () => {
	const r = (envId: number, name: string) => ({ envId, name });
	const f = (envId: number) => ({ envId, envName: `e${envId}`, error: 'down' });

	test('an event on one host swaps that host\'s rows and leaves the others untouched', () => {
		const current = { rows: [r(1, 'a'), r(2, 'b1'), r(2, 'b2'), r(3, 'c')], failed: [] };
		const out = replaceEnvRows(current, { envIds: [2], rows: [r(2, 'b1'), r(2, 'b3')], failed: [] }, [1, 2, 3]);
		expect(out.rows).toEqual([r(1, 'a'), r(3, 'c'), r(2, 'b1'), r(2, 'b3')]);
	});

	test('a host that now answers clears its failure; one that now fails loses its rows', () => {
		const current = { rows: [r(1, 'a'), r(2, 'b')], failed: [f(3)] };
		const out = replaceEnvRows(current, { envIds: [2, 3], rows: [r(3, 'c')], failed: [f(2)] }, [1, 2, 3]);
		expect(out.rows).toEqual([r(1, 'a'), r(3, 'c')]);
		expect(out.failed).toEqual([f(2)]);
	});

	test('an environment unticked while it was refetched takes nothing back', () => {
		const current = { rows: [r(1, 'a'), r(2, 'b')], failed: [] };
		const out = replaceEnvRows(current, { envIds: [2], rows: [r(2, 'b-new')], failed: [] }, [1]);
		expect(out.rows).toEqual([r(1, 'a')]);
	});

	test('an empty refetch empties only its own host', () => {
		const out = replaceEnvRows({ rows: [r(1, 'a'), r(2, 'b')], failed: [] }, { envIds: [1], rows: [], failed: [] }, [1, 2]);
		expect(out.rows).toEqual([r(2, 'b')]);
	});

	test('rows and failures of environments that left the scope are dropped, refetched or not', () => {
		const current = { rows: [r(1, 'a'), r(4, 'gone')], failed: [f(5)] };
		const out = replaceEnvRows(current, { envIds: [1], rows: [r(1, 'a2')], failed: [f(6)] }, [1]);
		expect(out.rows).toEqual([r(1, 'a2')]);
		expect(out.failed).toEqual([]);
	});

	test('a failure of an environment that was not refetched stays', () => {
		const out = replaceEnvRows({ rows: [], failed: [f(3)] }, { envIds: [1], rows: [r(1, 'a')], failed: [] }, [1, 3]);
		expect(out.failed).toEqual([f(3)]);
	});
});

describe('replaceEnvKeys', () => {
	const k = (env: number, name: string) => scopedRowKey(env, name);

	test('swaps one environment\'s entries and keeps the others', () => {
		const current = { [k(1, 'web')]: 'a1', [k(2, 'web')]: 'b1', [k(2, 'db')]: 'b2' };
		expect(replaceEnvKeys(current, [2], { [k(2, 'web')]: 'b9' })).toEqual({ [k(1, 'web')]: 'a1', [k(2, 'web')]: 'b9' });
	});

	test('environment 1 is not mistaken for 12 or 21', () => {
		const current = { [k(1, 'x')]: 1, [k(12, 'x')]: 12, [k(21, 'x')]: 21 };
		expect(replaceEnvKeys(current, [1], {})).toEqual({ [k(12, 'x')]: 12, [k(21, 'x')]: 21 });
	});
});

describe('keepNewerEnvs', () => {
	const r = (envId: number, name: string) => ({ envId, name });
	const f = (envId: number) => ({ envId, envName: `e${envId}`, error: 'down' });

	test('an env refetched during the full load keeps its newer rows on screen', () => {
		const loaded = { rows: [r(1, 'a-old'), r(2, 'b')], failed: [] };
		const onScreen = { rows: [r(1, 'a-new'), r(2, 'b-stale')], failed: [] };
		const out = keepNewerEnvs(loaded, onScreen, [1], [1, 2]);
		expect(out.rows).toEqual([r(2, 'b'), r(1, 'a-new')]);
	});

	test('with nothing newer the load is taken as is', () => {
		const loaded = { rows: [r(1, 'a'), r(2, 'b')], failed: [f(3)] };
		expect(keepNewerEnvs(loaded, { rows: [r(1, 'x')], failed: [] }, [], [1, 2, 3])).toEqual(loaded);
	});

	test('a failure on screen for an env that is not newer is dropped when the load answers', () => {
		const out = keepNewerEnvs({ rows: [r(2, 'b')], failed: [] }, { rows: [r(1, 'a')], failed: [f(2)] }, [1], [1, 2]);
		expect(out.failed).toEqual([]);
		expect(out.rows).toEqual([r(2, 'b'), r(1, 'a')]);
	});

	test('a newer env that is now failing keeps its failure, not the loaded rows', () => {
		const loaded = { rows: [r(1, 'a')], failed: [] };
		const onScreen = { rows: [], failed: [f(1)] };
		const out = keepNewerEnvs(loaded, onScreen, [1], [1]);
		expect(out.rows).toEqual([]);
		expect(out.failed).toEqual([f(1)]);
	});
});

describe('pickEnvKeys', () => {
	test('keeps only the keys of the given environments, never a prefix-alike id', () => {
		const map = { [scopedRowKey(1, 'a')]: 1, [scopedRowKey(12, 'b')]: 2, [scopedRowKey(2, 'c')]: 3 };
		expect(pickEnvKeys(map, [1])).toEqual({ [scopedRowKey(1, 'a')]: 1 });
	});
});


describe('createEnvFetchGuard (single-env switch-while-loading race)', () => {
	test('a fresh token is not stale', () => {
		const g = createEnvFetchGuard();
		const t = g.begin(5)!;
		expect(g.isStale(t)).toBe(false);
		expect(t.envId).toBe(5);
		expect(t.signal.aborted).toBe(false);
	});

	test('a newer begin makes the previous token stale AND aborts its fetch', () => {
		const g = createEnvFetchGuard();
		const a = g.begin(5)!; // env A, slow
		const b = g.begin(7)!; // user switches to env B
		// A is superseded: its result must be dropped, and its in-flight fetch aborted.
		expect(g.isStale(a)).toBe(true);
		expect(a.signal.aborted).toBe(true);
		// B is the live load.
		expect(g.isStale(b)).toBe(false);
		expect(b.signal.aborted).toBe(false);
	});

	test('a refresh of the same env while it loads does not cut it short, and runs once after', () => {
		const g = createEnvFetchGuard();
		const first = g.begin(5)!;
		expect(g.begin(5)).toBeNull();
		expect(g.begin(5)).toBeNull();
		expect(first.signal.aborted).toBe(false);
		expect(g.isStale(first)).toBe(false);
		expect(g.end(first)).toBe(true); // load once more for the changes that came meanwhile
		const second = g.begin(5)!;
		expect(second).not.toBeNull();
		expect(g.end(second)).toBe(false);
	});

	test('a refresh queued for the old env does not rerun the env switched to', () => {
		const g = createEnvFetchGuard();
		g.begin(5);
		expect(g.begin(5)).toBeNull();
		const b = g.begin(7)!;
		expect(g.end(b)).toBe(false);
	});

	test('a same-env load running past the limit counts as hung and is replaced', () => {
		let clock = 0;
		const g = createEnvFetchGuard(undefined, () => clock); // the default limit every page uses
		const hung = g.begin(5)!;
		clock = 59_999;
		expect(g.begin(5)).toBeNull();
		clock = 60_000;
		const fresh = g.begin(5)!;
		expect(fresh).not.toBeNull();
		expect(hung.signal.aborted).toBe(true);
		expect(g.isStale(hung)).toBe(true);
		expect(g.end(hung)).toBe(false);
	});

	test('a finished load lets the next refresh of the same env start at once', () => {
		const g = createEnvFetchGuard();
		const first = g.begin(5)!;
		expect(g.end(first)).toBe(false);
		expect(g.begin(5)).not.toBeNull();
	});

	test('a stale token ending does not trigger a rerun or end the newer load', () => {
		const g = createEnvFetchGuard();
		const a = g.begin(5)!;
		g.begin(5); // queued rerun for env 5
		const b = g.begin(7)!; // switch: env 5's rerun no longer wanted
		expect(g.end(a)).toBe(false);
		expect(g.begin(7)).toBeNull(); // b is still running
		expect(g.end(b)).toBe(true);
	});

	test('a slow host refreshed faster than it answers still updates the list', async () => {
		const g = createEnvFetchGuard();
		let applied = 0;
		const load = async (): Promise<void> => {
			const token = g.begin(7);
			if (!token) return;
			await new Promise((r) => setTimeout(r, 15));
			if (!g.isStale(token)) applied++;
			if (g.end(token)) await load();
		};
		const calls: Promise<void>[] = [];
		for (let i = 0; i < 10; i++) {
			calls.push(load());
			await new Promise((r) => setTimeout(r, 10));
		}
		await Promise.all(calls);
		await new Promise((r) => setTimeout(r, 40));
		expect(applied).toBeGreaterThanOrEqual(5);
	});

	test('abort marks the current token stale and aborts its signal (env cleared)', () => {
		const g = createEnvFetchGuard();
		const t = g.begin(5)!;
		g.abort();
		expect(g.isStale(t)).toBe(true);
		expect(t.signal.aborted).toBe(true);
	});

	test('a null-env load is tracked like any other', () => {
		const g = createEnvFetchGuard();
		const t = g.begin(null)!;
		expect(t.envId).toBeNull();
		expect(g.isStale(t)).toBe(false);
	});
});
