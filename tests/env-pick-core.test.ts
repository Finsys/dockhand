import { describe, expect, test } from 'bun:test';
import { initialEnvPick } from '../src/lib/utils/env-pick-core';

const choices = [{ id: 3 }, { id: 5 }, { id: 9 }];

describe('initialEnvPick', () => {
	test('the requested environment wins over the current one', () => {
		expect(initialEnvPick(choices, 9, 5)).toBe(9);
	});

	test('without a request, the current environment', () => {
		expect(initialEnvPick(choices, null, 5)).toBe(5);
		expect(initialEnvPick(choices, undefined, 5)).toBe(5);
	});

	test('a request or current environment outside the choices is ignored', () => {
		expect(initialEnvPick(choices, 7, 5)).toBe(5);
		expect(initialEnvPick(choices, 7, 8)).toBe(3);
	});

	test('no choices, no pick', () => {
		expect(initialEnvPick([], 3, 3)).toBeNull();
	});
});
