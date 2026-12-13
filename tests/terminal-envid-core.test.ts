import { describe, it, expect } from 'bun:test';
import { parseTerminalEnvId } from '../src/lib/server/terminal-envid-core';

describe('parseTerminalEnvId', () => {
	it('parses a positive integer id', () => {
		expect(parseTerminalEnvId('2')).toBe(2);
		expect(parseTerminalEnvId('1')).toBe(1);
		expect(parseTerminalEnvId('42')).toBe(42);
	});

	it('treats a missing param as no environment', () => {
		expect(parseTerminalEnvId(null)).toBeUndefined();
		expect(parseTerminalEnvId(undefined)).toBeUndefined();
		expect(parseTerminalEnvId('')).toBeUndefined();
	});

	it('treats 0 as no environment', () => {
		expect(parseTerminalEnvId('0')).toBeUndefined();
	});

	it('treats a non-numeric value as no environment', () => {
		expect(parseTerminalEnvId('abc')).toBeUndefined();
		expect(parseTerminalEnvId('x1')).toBeUndefined();
	});

	it('treats a negative id as no environment', () => {
		expect(parseTerminalEnvId('-1')).toBeUndefined();
	});

	it('parses the leading integer of a mixed value (parseInt semantics), staying a valid id', () => {
		// parseInt('2abc') === 2; still a positive int, so a real id - documents the
		// behaviour so a future tightening is a conscious choice, not an accident.
		expect(parseTerminalEnvId('2abc')).toBe(2);
		// but '0abc' -> 0 -> dropped
		expect(parseTerminalEnvId('0abc')).toBeUndefined();
	});
});
