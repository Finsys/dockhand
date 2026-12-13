import { describe, test, expect } from 'bun:test';
import { parseEnvList, filterAccessibleEnvs, MAX_ENV_LIST } from '../src/lib/server/vuln-access-core';

describe('parseEnvList', () => {
	test('a single id', () => {
		expect(parseEnvList('55')).toEqual({ ids: [55] });
	});

	test('a comma-separated list, trimmed and order-preserving', () => {
		expect(parseEnvList('1, 55 ,56')).toEqual({ ids: [1, 55, 56] });
	});

	test('absent or blank yields an empty list, not invalid', () => {
		expect(parseEnvList(null)).toEqual({ ids: [] });
		expect(parseEnvList('')).toEqual({ ids: [] });
		expect(parseEnvList(' , ')).toEqual({ ids: [] });
	});

	test('a non-integer or negative token flags invalid (-> 400 at the caller)', () => {
		expect(parseEnvList('1,abc').invalid).toBe(true);
		expect(parseEnvList('1.5').invalid).toBe(true);
		expect(parseEnvList('-3').invalid).toBe(true);
		// invalid never leaks a partial id list
		expect(parseEnvList('1,abc').ids).toEqual([]);
	});

	test('a repeated id counts once, so totals and scans are not doubled', () => {
		expect(parseEnvList('3,3,5,3')).toEqual({ ids: [3, 5] });
	});

	test('the limit is 500 environments', () => {
		expect(MAX_ENV_LIST).toBe(500);
	});

	test('a list longer than any instance has is refused, at the limit it passes', () => {
		const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1).join(',');
		expect(parseEnvList(ids(MAX_ENV_LIST)).ids).toHaveLength(MAX_ENV_LIST);
		expect(parseEnvList(ids(MAX_ENV_LIST + 1))).toEqual({ ids: [], invalid: true });
	});
});

describe('filterAccessibleEnvs (drop-not-fail)', () => {
	test('keeps only the accessible envs, in order, dropping the rest', async () => {
		const accessible = new Set([1, 56]);
		const out = await filterAccessibleEnvs([1, 55, 56], async (id) => accessible.has(id));
		// 55 is dropped, not surfaced; a mixed list proceeds with the accessible subset.
		expect(out).toEqual([1, 56]);
	});

	test('a single denied env yields an empty list (caller returns an empty page, not 403)', async () => {
		const out = await filterAccessibleEnvs([55], async () => false);
		expect(out).toEqual([]);
	});

	test('all accessible keeps the whole list', async () => {
		const out = await filterAccessibleEnvs([1, 2, 3], async () => true);
		expect(out).toEqual([1, 2, 3]);
	});
});
