// @ts-expect-error -- bun:test is a runtime built-in with no types installed
import { describe, test, expect } from 'bun:test';
import { sanitizeScope, toggleInScope, toggleScope, inScopeCurrent, isMultiScope } from '../src/lib/utils/environment-scope-core';

const all = [3, 1, 2, 7];

describe('sanitizeScope', () => {
	test('keeps existing ids once, in environment-list order', () => {
		expect(sanitizeScope([2, 3, 2, 7], all)).toEqual([3, 2, 7]);
	});

	test('drops ids that no longer exist', () => {
		expect(sanitizeScope([3, 9, 2], all)).toEqual([3, 2]);
	});

	test('fewer than two left is the single view', () => {
		expect(sanitizeScope([3, 9], all)).toEqual([]);
		expect(sanitizeScope([], all)).toEqual([]);
	});
});

describe('toggleInScope', () => {
	test('ticking from the single view starts from the current environment', () => {
		expect(toggleInScope([], 2, 3, all)).toEqual([3, 2]);
	});

	test('ticking the current environment from the single view stays single', () => {
		expect(toggleInScope([], 3, 3, all)).toEqual([]);
	});

	test('ticking adds, unticking removes', () => {
		expect(toggleInScope([3, 2], 7, 3, all)).toEqual([3, 2, 7]);
		expect(toggleInScope([3, 2, 7], 2, 3, all)).toEqual([3, 7]);
	});

	test('unticking down to one returns to the single view', () => {
		expect(toggleInScope([3, 2], 2, 3, all)).toEqual([]);
	});

	test('with no current environment the first tick alone is not a scope', () => {
		expect(toggleInScope([], 2, null, all)).toEqual([]);
	});
});

describe('the current environment stays one of the ticked ones', () => {
	test('unticking the current environment moves it to the first ticked one', () => {
		expect(toggleScope([2, 3, 7], 3, 3, all)).toEqual({ scope: [2, 7], current: 2 });
	});

	test('unticking another environment keeps the current one', () => {
		expect(toggleScope([2, 3, 7], 7, 3, all)).toEqual({ scope: [3, 2], current: 3 });
	});

	test('unticking down to one lands on the environment that is left, not the unticked one', () => {
		expect(toggleScope([2, 3], 3, 3, all)).toEqual({ scope: [], current: 2 });
		expect(toggleScope([2, 3], 2, 3, all)).toEqual({ scope: [], current: 3 });
	});

	test('ticking from the single view keeps the current environment', () => {
		expect(toggleScope([], 2, 3, all)).toEqual({ scope: [3, 2], current: 3 });
	});

	test('inScopeCurrent leaves the single view alone and pulls an outside current into the scope', () => {
		expect(inScopeCurrent([], 9)).toBe(9);
		expect(inScopeCurrent([2, 7], 7)).toBe(7);
		expect(inScopeCurrent([2, 7], 3)).toBe(2);
		expect(inScopeCurrent([2, 7], null)).toBe(2);
	});
});

test('isMultiScope', () => {
	expect(isMultiScope([])).toBe(false);
	expect(isMultiScope([1])).toBe(false);
	expect(isMultiScope([1, 2])).toBe(true);
});
