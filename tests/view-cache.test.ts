import { describe, expect, test } from 'bun:test';
import { clearViewCaches, createViewCache, viewScopeKey } from '../src/lib/utils/view-cache';

describe('viewScopeKey', () => {
	test('a multi scope keys by its environments, a single view by its environment', () => {
		expect(viewScopeKey([3, 5], 3)).toBe('m:3,5');
		expect(viewScopeKey([3], 3)).toBe('s:3');
		expect(viewScopeKey([], 7)).toBe('s:7');
	});

	test('a multi scope and a single environment never share a key', () => {
		expect(viewScopeKey([3, 5], 3)).not.toBe(viewScopeKey([], 3));
		expect(viewScopeKey([3, 5], null)).not.toBe(viewScopeKey([3, 5, 7], null));
	});

	test('no environment has no key', () => {
		expect(viewScopeKey([], null)).toBeNull();
		expect(viewScopeKey([], undefined)).toBeNull();
	});
});

describe('createViewCache', () => {
	test('returns the rows stored for the same scope', () => {
		const c = createViewCache<string[]>();
		c.set('s:1', ['a']);
		expect(c.get('s:1')).toEqual(['a']);
	});

	test('another scope gets nothing, and only the last scope is kept', () => {
		const c = createViewCache<string[]>();
		c.set('s:1', ['a']);
		expect(c.get('s:2')).toBeUndefined();
		c.set('m:1,2', ['b']);
		expect(c.get('s:1')).toBeUndefined();
		expect(c.get('m:1,2')).toEqual(['b']);
	});

	test('a null key neither stores nor reads', () => {
		const c = createViewCache<string[]>();
		c.set(null, ['a']);
		expect(c.get(null)).toBeUndefined();
	});
});

describe('clearViewCaches', () => {
	test('forgets the rows of every view', () => {
		const a = createViewCache<string[]>();
		const b = createViewCache<string[]>();
		a.set('s:1', ['a']);
		b.set('m:1,2', ['b']);
		clearViewCaches();
		expect(a.get('s:1')).toBeUndefined();
		expect(b.get('m:1,2')).toBeUndefined();
	});
});
