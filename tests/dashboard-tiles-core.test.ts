import { describe, expect, test } from 'bun:test';
import { sameTileIds } from '../src/lib/utils/dashboard-tiles-core';

const ids = (...n: number[]) => n.map((id) => ({ id }));

describe('sameTileIds', () => {
	test('the same environments in any order reuse the cache', () => {
		expect(sameTileIds(ids(1, 2, 3), ids(3, 1, 2))).toBe(true);
	});

	test('a cache holding an environment the user cannot see is rebuilt', () => {
		expect(sameTileIds(ids(1, 2, 3), ids(1, 2))).toBe(false);
	});

	test('a cache with the same count but another environment is rebuilt', () => {
		expect(sameTileIds(ids(1, 3), ids(1, 2))).toBe(false);
	});

	test('a newly listed environment rebuilds the tiles', () => {
		expect(sameTileIds(ids(1), ids(1, 2))).toBe(false);
	});

	test('an empty cache is never reused', () => {
		expect(sameTileIds([], [])).toBe(false);
	});
});
