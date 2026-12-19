import { describe, test, expect } from 'bun:test';
import { shouldSeedDhiRegistry, DHI_REGISTRY_NAME } from '../src/lib/utils/dhi-registry';

const hub = { name: 'Docker Hub', url: 'https://registry.hub.docker.com' };

describe('shouldSeedDhiRegistry', () => {
	test('an install that was never offered the registry and has none gets it', () => {
		expect(shouldSeedDhiRegistry(false, [hub])).toBe(true);
		expect(shouldSeedDhiRegistry(false, [])).toBe(true);
	});

	test('once offered, a deleted registry is not added again', () => {
		expect(shouldSeedDhiRegistry(true, [hub])).toBe(false);
	});

	test('a dhi.io registry the user added under any name or form counts', () => {
		expect(shouldSeedDhiRegistry(false, [hub, { name: 'my dhi', url: 'dhi.io' }])).toBe(false);
		expect(shouldSeedDhiRegistry(false, [{ name: 'x', url: 'https://DHI.io/' }])).toBe(false);
		expect(shouldSeedDhiRegistry(false, [{ name: 'x', url: 'https://mirror.dhi.io' }])).toBe(false);
	});

	test('a lookalike host is not a dhi.io registry', () => {
		expect(shouldSeedDhiRegistry(false, [{ name: 'x', url: 'https://notdhi.io' }])).toBe(true);
		expect(shouldSeedDhiRegistry(false, [{ name: 'x', url: 'https://dhi.io.evil.com' }])).toBe(true);
	});

	test('the name already taken by another registry blocks the insert (name is unique)', () => {
		expect(shouldSeedDhiRegistry(false, [{ name: DHI_REGISTRY_NAME, url: 'https://registry.example.com' }])).toBe(false);
	});
});
