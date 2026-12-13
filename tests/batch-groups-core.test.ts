import { describe, expect, test } from 'bun:test';
import { batchItemKey, groupBatchItems } from '../src/lib/utils/batch-groups-core';

describe('groupBatchItems', () => {
	test('one group per environment, in first-appearance order', () => {
		const groups = groupBatchItems([
			{ id: 'a', name: 'web', envId: 2 },
			{ id: 'b', name: 'db', envId: 1 },
			{ id: 'c', name: 'cache', envId: 2 }
		]);
		expect(groups.map((g) => [g.envId, g.items.map((i) => i.id)])).toEqual([[2, ['a', 'c']], [1, ['b']]]);
	});

	test('a selection without environments stays one group', () => {
		const groups = groupBatchItems([{ id: 'a', name: 'web' }, { id: 'b', name: 'db' }]);
		expect(groups).toEqual([{ envId: undefined, items: [{ id: 'a', name: 'web' }, { id: 'b', name: 'db' }] }]);
	});

	test('the same id in two environments lands in both groups', () => {
		const groups = groupBatchItems([{ id: 'x', name: 'web', envId: 1 }, { id: 'x', name: 'web', envId: 2 }]);
		expect(groups.map((g) => g.envId)).toEqual([1, 2]);
	});
});

describe('batchItemKey', () => {
	test('keeps the same id in two environments apart', () => {
		expect(batchItemKey({ id: 'x', envId: 1 })).not.toBe(batchItemKey({ id: 'x', envId: 2 }));
		expect(batchItemKey({ id: 'x' })).toBe('x');
	});
});
