// @ts-expect-error -- bun:test is a runtime built-in with no types installed
import { describe, test, expect } from 'bun:test';
import { parseDnsSetting, parseNetworkModeSetting } from '../src/lib/server/helper-network-core';

describe('parseDnsSetting', () => {
	test('empty / null / whitespace -> no servers', () => {
		expect(parseDnsSetting(null)).toEqual([]);
		expect(parseDnsSetting(undefined)).toEqual([]);
		expect(parseDnsSetting('')).toEqual([]);
		expect(parseDnsSetting('   ')).toEqual([]);
	});

	test('JSON array (what the UI stores)', () => {
		expect(parseDnsSetting('["1.1.1.1","8.8.8.8"]')).toEqual(['1.1.1.1', '8.8.8.8']);
		expect(parseDnsSetting('[]')).toEqual([]);
	});

	test('legacy comma-separated string', () => {
		expect(parseDnsSetting('1.1.1.1, 8.8.8.8')).toEqual(['1.1.1.1', '8.8.8.8']);
		expect(parseDnsSetting('9.9.9.9')).toEqual(['9.9.9.9']);
	});

	test('drops non-string entries from a JSON array, and blanks from a CSV', () => {
		expect(parseDnsSetting('["1.1.1.1", 42, null, "8.8.8.8"]')).toEqual(['1.1.1.1', '8.8.8.8']);
		expect(parseDnsSetting('1.1.1.1, , 8.8.8.8,')).toEqual(['1.1.1.1', '8.8.8.8']);
	});

	test('malformed JSON falls back to empty, never throws', () => {
		expect(parseDnsSetting('[not json')).toEqual([]);
	});
});

describe('parseNetworkModeSetting', () => {
	test('empty / null / whitespace -> undefined (inherit the daemon default)', () => {
		expect(parseNetworkModeSetting(null)).toBeUndefined();
		expect(parseNetworkModeSetting(undefined)).toBeUndefined();
		expect(parseNetworkModeSetting('')).toBeUndefined();
		expect(parseNetworkModeSetting('   ')).toBeUndefined();
	});

	test('a real mode is returned trimmed', () => {
		expect(parseNetworkModeSetting('host')).toBe('host');
		expect(parseNetworkModeSetting('bridge')).toBe('bridge');
		expect(parseNetworkModeSetting('  my-user-net  ')).toBe('my-user-net');
	});
});
