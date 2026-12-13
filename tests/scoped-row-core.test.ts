import { describe, test, expect } from 'bun:test';
import { rowKeyOf, rowKeyField, envOfRow, rowEnvLabel } from '../src/lib/utils/scoped-row-core';
import { scopedRowKey } from '../src/lib/utils/scoped-fetch-core';

describe('rowKeyOf', () => {
	test('single view: the row key is the bare identity (byte-identical to the old keyField)', () => {
		expect(rowKeyOf(false, 5, 'data')).toBe('data');
		expect(rowKeyOf(false, null, 'postgres')).toBe('postgres');
	});

	test('multi view: the key is env-qualified so two hosts with the same name stay distinct', () => {
		expect(rowKeyOf(true, 5, 'data')).toBe(scopedRowKey(5, 'data'));
		expect(rowKeyOf(true, 7, 'data')).toBe(scopedRowKey(7, 'data'));
		expect(rowKeyOf(true, 5, 'data')).not.toBe(rowKeyOf(true, 7, 'data'));
	});

	test('multi view key matches the rowKey the merge stamps on a row', () => {
		// The grid keyField is 'rowKey' in multi; a selection predicate built from rowKeyOf
		// must produce the SAME string the merge put on the row, or selection silently misses.
		const envId = 12;
		const id = 'abc';
		expect(rowKeyOf(true, envId, id)).toBe(scopedRowKey(envId, id));
	});
});

describe('rowKeyField', () => {
	test("single view returns the resource's own field", () => {
		expect(rowKeyField(false, 'name')).toBe('name');
		expect(rowKeyField(false, 'id')).toBe('id');
		expect(rowKeyField(false, 'repoName')).toBe('repoName');
	});

	test("multi view returns 'rowKey'", () => {
		expect(rowKeyField(true, 'name')).toBe('rowKey');
		expect(rowKeyField(true, 'repoName')).toBe('rowKey');
	});
});

describe('envOfRow', () => {
	test('single view: falls back to the page environment', () => {
		expect(envOfRow({}, 3)).toBe(3);
		expect(envOfRow(undefined, 3)).toBe(3);
		expect(envOfRow(null, 3)).toBe(3);
	});

	test('multi view: uses the row own environment, not the page one', () => {
		expect(envOfRow({ envId: 9 }, 3)).toBe(9);
	});

	test('a row with no env and no page env is null, not undefined', () => {
		expect(envOfRow({}, null)).toBe(null);
	});
});

describe('rowEnvLabel', () => {
	const envs = [{ id: 1, name: 'local' }, { id: 55, name: 'direct-218' }];

	test('resolves the env name live from the environment list', () => {
		expect(rowEnvLabel({ envId: 55 }, envs)).toBe('direct-218');
		expect(rowEnvLabel({ envId: 1 }, envs)).toBe('local');
	});

	test('live name wins over a stale envName the row still carries (env was renamed)', () => {
		// The row was merged when env 55 was called "old-name"; the env has since been renamed.
		// A label must track the live list, not the name frozen on the row, or renames never show.
		expect(rowEnvLabel({ envId: 55, envName: 'old-name' }, envs)).toBe('direct-218');
	});

	test('falls back to the row envName when the id is not in the list', () => {
		expect(rowEnvLabel({ envId: 999, envName: 'ghost' }, envs)).toBe('ghost');
	});

	test('empty string when nothing identifies the env', () => {
		expect(rowEnvLabel({}, envs)).toBe('');
		expect(rowEnvLabel(null, envs)).toBe('');
	});
});
