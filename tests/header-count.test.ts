// @ts-expect-error -- bun:test is a runtime built-in with no types installed
import { describe, test, expect } from 'bun:test';
import { headerCount } from '../src/lib/utils/header-count';

describe('headerCount', () => {
	test('no count at all is null (badge hidden)', () => {
		expect(headerCount(undefined, undefined)).toBeNull();
		expect(headerCount(undefined, '620')).toBeNull();
	});

	test('no total shows the count plainly', () => {
		expect(headerCount('620', undefined)).toEqual({ kind: 'plain', text: '620' });
	});

	test('count equal to total shows just the total (unfiltered list)', () => {
		expect(headerCount('620', '620')).toEqual({ kind: 'plain', text: '620' });
	});

	test('count below total shows the ratio (filtered list)', () => {
		expect(headerCount('15', '620')).toEqual({ kind: 'ratio', count: '15', total: '620' });
	});

	test('a range-string count with a total always shows the ratio (pagination)', () => {
		expect(headerCount('1-50', '1,234')).toEqual({ kind: 'ratio', count: '1-50', total: '1,234' });
	});

	test('a range that happens to read like the total still shows the ratio only on inequality', () => {
		// Distinct strings -> ratio; identical strings -> plain. Pins the string comparison.
		expect(headerCount('50', '50')).toEqual({ kind: 'plain', text: '50' });
		expect(headerCount('50', '500')).toEqual({ kind: 'ratio', count: '50', total: '500' });
	});
});
