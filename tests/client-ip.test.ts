import { describe, expect, test } from 'bun:test';
import { socketAddress } from '../src/lib/server/client-ip';

describe('socketAddress', () => {
	test('returns the address the server reports', () => {
		expect(socketAddress({ getClientAddress: () => '10.0.0.5' })).toBe('10.0.0.5');
	});

	test('a closed connection (the getter throws) gives null instead of throwing', () => {
		expect(socketAddress({ getClientAddress: () => { throw new Error('Could not determine clientAddress'); } })).toBeNull();
	});

	test('no getter or an empty address gives null', () => {
		expect(socketAddress({})).toBeNull();
		expect(socketAddress({ getClientAddress: () => '' })).toBeNull();
	});
});
