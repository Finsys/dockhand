// @ts-expect-error -- bun:test is a runtime built-in with no types installed
import { describe, test, expect } from 'bun:test';
import { mergeScopedStates, createScopedMerger, scopedNameKey, forEachLimited, mapLimit, groupUpdateIdsByEnv, groupUpdateRowsByEnv, visibleContainerRows, createScopeOverlay } from '../src/lib/utils/container-scope-core';

function state(over: Record<string, unknown> = {}) {
	return {
		data: [] as { id: string; name: string }[],
		stats: new Map<string, number>(),
		previousStats: new Map<string, number>(),
		autoUpdateSettings: new Map<string, string>(),
		pendingUpdateIds: [] as string[],
		pendingUpdateNames: new Map<string, string>(),
		failedUpdateIds: [] as string[],
		failedUpdateErrors: new Map<string, string>(),
		newerVersions: new Map<string, unknown>(),
		coolingDown: new Map<string, number>(),
		pinnedDigest: new Set<string>(),
		newImageVersions: new Map<string, string>(),
		loading: false,
		loadError: null as string | null,
		...over
	};
}

describe('mergeScopedStates', () => {
	test('rows from every environment, each tagged with its environment', () => {
		const merged = mergeScopedStates([
			{ envId: 1, envName: 'a', state: state({ data: [{ id: 'x1', name: 'nginx' }] }) },
			{ envId: 2, envName: 'b', state: state({ data: [{ id: 'x2', name: 'nginx' }, { id: 'x3', name: 'db' }] }) }
		]);
		expect(merged.data).toEqual([
			{ id: 'x1', name: 'nginx', envId: 1, envName: 'a', rowKey: scopedNameKey(1, 'x1') },
			{ id: 'x2', name: 'nginx', envId: 2, envName: 'b', rowKey: scopedNameKey(2, 'x2') },
			{ id: 'x3', name: 'db', envId: 2, envName: 'b', rowKey: scopedNameKey(2, 'x3') }
		]);
	});

	test('the same daemon added as two environments gives distinct row keys', () => {
		const merged = mergeScopedStates([
			{ envId: 1, envName: 'a', state: state({ data: [{ id: 'same', name: 'n' }] }) },
			{ envId: 2, envName: 'b', state: state({ data: [{ id: 'same', name: 'n' }] }) }
		]);
		expect(new Set(merged.data.map((r) => r.rowKey)).size).toBe(2);
	});

	test('name-keyed settings keep both environments apart when names repeat', () => {
		const merged = mergeScopedStates([
			{ envId: 1, envName: 'a', state: state({ autoUpdateSettings: new Map([['nginx', 'daily']]) }) },
			{ envId: 2, envName: 'b', state: state({ autoUpdateSettings: new Map([['nginx', 'off']]) }) }
		]);
		expect(merged.autoUpdateSettings.get(scopedNameKey(1, 'nginx'))).toBe('daily');
		expect(merged.autoUpdateSettings.get(scopedNameKey(2, 'nginx'))).toBe('off');
		expect(merged.autoUpdateSettings.get('nginx')).toBeUndefined();
	});

	test('id-keyed maps and lists are combined', () => {
		const merged = mergeScopedStates([
			{ envId: 1, envName: 'a', state: state({ stats: new Map([['x1', 5]]), pendingUpdateIds: ['x1'], pinnedDigest: new Set(['x1']) }) },
			{ envId: 2, envName: 'b', state: state({ stats: new Map([['x2', 7]]), pendingUpdateIds: ['x2'], coolingDown: new Map([['x2', 3]]), newImageVersions: new Map([['x2', '1.2.3']]) }) }
		]);
		expect([...merged.stats]).toEqual([['x1', 5], ['x2', 7]]);
		expect(merged.pendingUpdateIds).toEqual(['x1', 'x2']);
		expect([...merged.pinnedDigest]).toEqual(['x1']);
		expect(merged.coolingDown.get('x2')).toBe(3);
		expect(merged.newImageVersions.get('x2')).toBe('1.2.3');
	});

	test('a failed environment is reported and the others still show', () => {
		const merged = mergeScopedStates([
			{ envId: 1, envName: 'a', state: state({ data: [{ id: 'x1', name: 'n' }] }) },
			{ envId: 2, envName: 'b', state: state({ loadError: 'HTTP 503' }) }
		]);
		expect(merged.data).toHaveLength(1);
		expect(merged.failed).toEqual([{ envId: 2, envName: 'b', error: 'HTTP 503' }]);
	});

	test('loading only until the first environment delivers', () => {
		expect(mergeScopedStates([
			{ envId: 1, envName: 'a', state: state({ loading: true }) },
			{ envId: 2, envName: 'b', state: state({ loading: true }) }
		]).loading).toBe(true);
		expect(mergeScopedStates([
			{ envId: 1, envName: 'a', state: state({ loading: true }) },
			{ envId: 2, envName: 'b', state: state({ loading: false }) }
		]).loading).toBe(false);
		expect(mergeScopedStates([]).loading).toBe(false);
		// A still-loading env that has already delivered rows counts as loaded, so the
		// merged view shows its data instead of staying blank behind a spinner.
		expect(mergeScopedStates([
			{ envId: 1, envName: 'a', state: state({ loading: true, data: [{ id: 'x', name: 'n' }] }) }
		]).loading).toBe(false);
	});
});

describe('forEachLimited', () => {
	test('never runs more than the limit at once, and runs every item', async () => {
		let running = 0;
		let peak = 0;
		const done: number[] = [];
		await forEachLimited([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
			running++;
			peak = Math.max(peak, running);
			await new Promise((r) => setTimeout(r, 5));
			running--;
			done.push(n);
		});
		expect(peak).toBe(3);
		expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
	});

	test('a failing item does not stop the rest', async () => {
		const done: number[] = [];
		await forEachLimited([1, 2, 3], 2, async (n) => {
			if (n === 2) throw new Error('down');
			done.push(n);
		});
		expect(done.sort()).toEqual([1, 3]);
	});
});

describe('mapLimit', () => {
	test('results follow INPUT order, not completion order', async () => {
		// Earlier items resolve later; the result array must still be in input order.
		const out = await mapLimit([30, 10, 20], 3, async (ms) => {
			await new Promise((r) => setTimeout(r, ms));
			return ms;
		});
		expect(out).toEqual([30, 10, 20]);
	});

	test('never runs more than the limit at once, and maps every item', async () => {
		let running = 0;
		let peak = 0;
		const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
			running++;
			peak = Math.max(peak, running);
			await new Promise((r) => setTimeout(r, 5));
			running--;
			return n * 2;
		});
		expect(peak).toBe(3);
		expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
	});

	test('a rejecting task rejects the whole call (does NOT swallow like forEachLimited)', async () => {
		await expect(
			mapLimit([1, 2, 3], 2, async (n) => {
				if (n === 2) throw new Error('down');
				return n;
			})
		).rejects.toThrow('down');
	});

	test('empty input yields an empty array without running the task', async () => {
		let calls = 0;
		const out = await mapLimit([], 4, async (n) => { calls++; return n; });
		expect(out).toEqual([]);
		expect(calls).toBe(0);
	});
});

describe('groupUpdateIdsByEnv', () => {
	const rows: Record<string, { systemContainer?: boolean; envId?: number; envName?: string }> = {
		a1: { envId: 1, envName: 'prod' },
		a2: { envId: 1, envName: 'prod' },
		b1: { envId: 2, envName: 'staging' },
		sys: { envId: 1, envName: 'prod', systemContainer: true },
		noenv: { envName: 'x' }, // envId undefined
	};
	const rowFor = (id: string) => rows[id];

	test('groups ids by their environment, preserving per-env order', () => {
		const groups = groupUpdateIdsByEnv(['a1', 'b1', 'a2'], rowFor);
		expect(groups).toEqual([
			{ envId: 1, envName: 'prod', containerIds: ['a1', 'a2'] },
			{ envId: 2, envName: 'staging', containerIds: ['b1'] }
		]);
	});

	test('excludes system containers, missing rows and rows with no envId', () => {
		const groups = groupUpdateIdsByEnv(['a1', 'sys', 'noenv', 'ghost'], rowFor);
		expect(groups).toEqual([{ envId: 1, envName: 'prod', containerIds: ['a1'] }]);
	});

	test('empty input yields an empty array', () => {
		expect(groupUpdateIdsByEnv([], rowFor)).toEqual([]);
	});

	test('falls back to the stringified id when envName is absent', () => {
		const groups = groupUpdateIdsByEnv(['x'], () => ({ envId: 7 }));
		expect(groups).toEqual([{ envId: 7, envName: '7', containerIds: ['x'] }]);
	});
});

describe('groupUpdateRowsByEnv', () => {
	test('the same container id selected in two environments stays in both, once each', () => {
		// One daemon registered twice: identical ids, different environments.
		const groups = groupUpdateRowsByEnv([
			{ id: 'c1', envId: 1, envName: 'a' },
			{ id: 'c1', envId: 2, envName: 'b' },
			{ id: 'c2', envId: 1, envName: 'a' },
			{ id: 'c1', envId: 1, envName: 'a' }
		]);
		expect(groups).toEqual([
			{ envId: 1, envName: 'a', containerIds: ['c1', 'c2'] },
			{ envId: 2, envName: 'b', containerIds: ['c1'] }
		]);
	});

	test('skips system containers and rows without an environment', () => {
		expect(groupUpdateRowsByEnv([{ id: 's', envId: 1, systemContainer: true }, { id: 'n' }])).toEqual([]);
	});
});

describe('createScopedMerger', () => {
	const rows = (env: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${env}${i}`, name: `c${i}` }));

	test('a stats-only change keeps the row list and the other fields by reference', () => {
		const merge = createScopedMerger();
		const a = state({ data: rows('a', 3) });
		const b = state({ data: rows('b', 2) });
		const first = merge([{ envId: 1, envName: 'a', state: a }, { envId: 2, envName: 'b', state: b }]);
		const second = merge([
			{ envId: 1, envName: 'a', state: { ...a, stats: new Map([['a0', 9]]) } },
			{ envId: 2, envName: 'b', state: b }
		]);
		expect(second.data).toBe(first.data);
		expect(second.pendingUpdateIds).toBe(first.pendingUpdateIds);
		expect(second.newerVersions).toBe(first.newerVersions);
		expect(second.failed).toBe(first.failed);
		expect(second.stats).not.toBe(first.stats);
		expect(second.stats.get('a0')).toBe(9);
	});

	test('new rows in one environment leave the other environment rows untouched', () => {
		const merge = createScopedMerger();
		const a = state({ data: rows('a', 2) });
		const b = state({ data: rows('b', 2) });
		const first = merge([{ envId: 1, envName: 'a', state: a }, { envId: 2, envName: 'b', state: b }]);
		const second = merge([{ envId: 1, envName: 'a', state: a }, { envId: 2, envName: 'b', state: { ...b, data: rows('b', 3) } }]);
		expect(second.data).not.toBe(first.data);
		expect(second.data.length).toBe(5);
		expect(second.data[0]).toBe(first.data[0]);
		expect(second.data[1]).toBe(first.data[1]);
	});

	test('a renamed environment rebuilds its rows with the new name', () => {
		const merge = createScopedMerger();
		const a = state({ data: rows('a', 1) });
		merge([{ envId: 1, envName: 'a', state: a }]);
		const renamed = merge([{ envId: 1, envName: 'prod', state: a }]);
		expect(renamed.data[0].envName).toBe('prod');
	});

	test('over a sequence of merges it always matches a fresh mergeScopedStates', () => {
		const merge = createScopedMerger();
		const a = state({ data: rows('a', 2) });
		const b = state({ data: rows('b', 2) });
		const ticked = { ...a, stats: new Map([['a0', 1]]) };
		const steps = [
			[{ envId: 1, envName: 'a', state: a }, { envId: 2, envName: 'b', state: b }],
			[{ envId: 1, envName: 'a', state: ticked }, { envId: 2, envName: 'b', state: b }],
			[{ envId: 1, envName: 'a', state: ticked }, { envId: 2, envName: 'b', state: b }],
			[{ envId: 1, envName: 'a', state: a }, { envId: 2, envName: 'b', state: { ...b, loadError: 'boom' } }],
			[{ envId: 1, envName: 'a', state: a }, { envId: 2, envName: 'b', state: b }],
			[{ envId: 1, envName: 'a', state: { ...a, pendingUpdateIds: ['a1'] } }],
			[{ envId: 1, envName: 'a', state: a }, { envId: 2, envName: 'b', state: { ...b, data: rows('b', 3) } }],
			[{ envId: 1, envName: 'a', state: a }]
		];
		for (const entries of steps) expect(merge(entries)).toEqual(mergeScopedStates(entries));
	});

	test('gives the same result as mergeScopedStates', () => {
		const entries = [
			{ envId: 1, envName: 'a', state: state({ data: rows('a', 2), autoUpdateSettings: new Map([['c0', 'daily']]), pendingUpdateIds: ['a0'], loadError: 'boom' }) },
			{ envId: 2, envName: 'b', state: state({ data: rows('b', 1), pinnedDigest: new Set(['b0']) }) }
		];
		expect(createScopedMerger()(entries)).toEqual(mergeScopedStates(entries));
	});
});

describe('scanner per environment in the merged scope', () => {
	test('lists only the environments that have a scanner', () => {
		const merged = mergeScopedStates([
			{ envId: 1, envName: 'a', state: state({ envHasScanning: true }) },
			{ envId: 2, envName: 'b', state: state({ envHasScanning: false }) },
			{ envId: 3, envName: 'c', state: state() }
		]);
		expect(merged.scanningEnvIds).toEqual([1]);
	});

	test('the live merger keeps the same list while nothing changed, and follows a change', () => {
		const merge = createScopedMerger();
		const a = state({ envHasScanning: true });
		const first = merge([{ envId: 1, envName: 'a', state: a }, { envId: 2, envName: 'b', state: state() }]);
		const second = merge([{ envId: 1, envName: 'a', state: { ...a, stats: new Map([['x', 1]]) } }, { envId: 2, envName: 'b', state: state() }]);
		expect(second.scanningEnvIds).toBe(first.scanningEnvIds);
		const third = merge([{ envId: 1, envName: 'a', state: a }, { envId: 2, envName: 'b', state: state({ envHasScanning: true }) }]);
		expect(third.scanningEnvIds).toEqual([1, 2]);
	});
});

describe('visibleContainerRows (stores outlive the page)', () => {
	const row = (id: string, envId?: number) => ({ id, envId });

	test('the single view shows the store only when it was loaded for the current env', () => {
		const store = { data: [row('a'), row('b')], envId: 5 };
		expect(visibleContainerRows(false, store, [], 5, [])).toEqual({ rows: [row('a'), row('b')], stale: false });
		// switched to env 7 on another page: env 5's rows must not show, the page waits for its load
		expect(visibleContainerRows(false, store, [], 7, [])).toEqual({ rows: [], stale: true });
	});

	test('an empty store for another env is not reported as stale', () => {
		expect(visibleContainerRows(false, { data: [], envId: null }, [], 7, [])).toEqual({ rows: [], stale: false });
	});

	test('the multi view shows only rows of environments still in scope', () => {
		const scoped = [row('a', 1), row('b', 2), row('c', 3)];
		expect(visibleContainerRows(true, { data: [], envId: null }, scoped, null, [1, 3]).rows).toEqual([row('a', 1), row('c', 3)]);
	});

	test('the multi view ignores the single store, whatever env it holds', () => {
		const out = visibleContainerRows(true, { data: [row('x')], envId: 9 }, [row('a', 1)], 9, [1, 2]);
		expect(out).toEqual({ rows: [row('a', 1)], stale: false });
	});

	test('rows keep the store array when nothing is dropped, so a stats tick does not re-sort', () => {
		const store = { data: [row('a'), row('b')], envId: 5 };
		expect(visibleContainerRows(false, store, [], 5, []).rows).toBe(store.data);
		const scoped = [row('a', 1), row('b', 2)];
		expect(visibleContainerRows(true, store, scoped, null, [1, 2]).rows).toBe(scoped);
		expect(visibleContainerRows(true, store, scoped, null, [1]).rows).toEqual([row('a', 1)]);
	});
});


describe('createScopeOverlay (multi-view tag/icon cache that survives navigation)', () => {
	const entry = (n: number) => ({
		tags: { tags: { [`c${n}`]: [n] }, stack: {} },
		icons: { [`c${n}`]: `icon${n}` }
	});

	test('set then has/entries returns what was stored, keyed by env id', () => {
		const o = createScopeOverlay();
		expect(o.has(1)).toBe(false);
		o.set(1, entry(1));
		o.set(2, entry(2));
		expect(o.has(1)).toBe(true);
		expect(o.has(3)).toBe(false);
		expect(o.entries()).toEqual([
			[1, entry(1)],
			[2, entry(2)]
		]);
	});

	test('set overwrites an env, never duplicates it', () => {
		const o = createScopeOverlay();
		o.set(1, entry(1));
		o.set(1, entry(9));
		expect(o.entries()).toEqual([[1, entry(9)]]);
	});

	test('clear drops every env (the sign-out reset, so one user cannot leak to the next)', () => {
		const o = createScopeOverlay();
		o.set(1, entry(1));
		o.set(2, entry(2));
		o.clear();
		expect(o.has(1)).toBe(false);
		expect(o.entries()).toEqual([]);
	});

	test('entries returns a fresh array snapshot, not the live map backing', () => {
		const o = createScopeOverlay();
		o.set(1, entry(1));
		const snap = o.entries();
		o.set(2, entry(2));
		expect(snap).toEqual([[1, entry(1)]]); // the earlier snapshot is unchanged
		expect(o.entries().length).toBe(2);
	});

	test('separate instances do not share state', () => {
		const a = createScopeOverlay();
		const b = createScopeOverlay();
		a.set(1, entry(1));
		expect(b.has(1)).toBe(false);
	});
});
