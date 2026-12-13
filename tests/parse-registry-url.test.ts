/**
 * parseRegistryUrl Unit Tests
 *
 * The registry URL parser shared by the server (registry login, credential matching)
 * and the image pull, push and copy dialogs. Covers bare hostnames (ghcr.io), full
 * URLs (https://ghcr.io), ports, and paths.
 *
 * Run with: bun test tests/parse-registry-url.test.ts
 */

import { describe, test, expect } from 'bun:test';

import { parseRegistryUrl } from '../src/lib/utils/registry-url';

describe('parseRegistryUrl', () => {
	test('bare hostname without protocol', () => {
		const result = parseRegistryUrl('ghcr.io');
		expect(result.host).toBe('ghcr.io');
		expect(result.protocol).toBe('https');
		expect(result.path).toBe('');
	});

	test('hostname with https protocol', () => {
		const result = parseRegistryUrl('https://ghcr.io');
		expect(result.host).toBe('ghcr.io');
		expect(result.protocol).toBe('https');
		expect(result.path).toBe('');
	});

	test('hostname with http protocol', () => {
		const result = parseRegistryUrl('http://registry.local:5000');
		expect(result.host).toBe('registry.local:5000');
		expect(result.protocol).toBe('http');
		expect(result.path).toBe('');
	});

	test('hostname with port and no protocol', () => {
		const result = parseRegistryUrl('registry.local:5000');
		expect(result.host).toBe('registry.local:5000');
		expect(result.protocol).toBe('https');
	});

	test('hostname with org path', () => {
		const result = parseRegistryUrl('ghcr.io/myorg');
		expect(result.host).toBe('ghcr.io');
		expect(result.path).toBe('/myorg');
		expect(result.fullRegistry).toBe('ghcr.io/myorg');
	});

	test('full URL with org path', () => {
		const result = parseRegistryUrl('https://ghcr.io/myorg');
		expect(result.host).toBe('ghcr.io');
		expect(result.path).toBe('/myorg');
	});

	test('trailing slash is stripped', () => {
		const result = parseRegistryUrl('ghcr.io/');
		expect(result.host).toBe('ghcr.io');
		expect(result.path).toBe('');
	});

	test('Docker Hub registry', () => {
		const result = parseRegistryUrl('https://index.docker.io/v1/');
		expect(result.host).toBe('index.docker.io');
		expect(result.path).toBe('/v1');
	});

	test('private registry with port and path', () => {
		const result = parseRegistryUrl('http://registry.example.com:5000/team');
		expect(result.host).toBe('registry.example.com:5000');
		expect(result.path).toBe('/team');
		expect(result.protocol).toBe('http');
	});
});

describe('loginToRegistries host extraction (issue #397)', () => {
	// These test the specific scenario from issue #397:
	// loginToRegistries() used `new URL(reg.url)` which throws on bare hostnames.
	// Now it uses parseRegistryUrl() which handles all formats.

	test('bare hostname produces valid docker login host', () => {
		const { host } = parseRegistryUrl('ghcr.io');
		expect(host).toBe('ghcr.io');
	});

	test('https URL produces same host as bare hostname', () => {
		const bare = parseRegistryUrl('ghcr.io');
		const full = parseRegistryUrl('https://ghcr.io');
		expect(bare.host).toBe(full.host);
	});

	test('local registry with port produces host:port', () => {
		const { host } = parseRegistryUrl('registry.local:5000');
		expect(host).toBe('registry.local:5000');
	});

	test('new URL() would throw on bare hostname (the old bug)', () => {
		// This confirms the original bug: new URL('ghcr.io') throws
		expect(() => new URL('ghcr.io')).toThrow();
		// But parseRegistryUrl handles it fine
		expect(() => parseRegistryUrl('ghcr.io')).not.toThrow();
	});
});

describe('image prefix for a registry saved without a scheme (#1990)', () => {
	// The pull, push and copy dialogs prefix the image with fullRegistry; the registry
	// browser uses host. A bare hostname must give the same prefix as its https:// form.
	test('bare hostname and its https:// form give the same prefix', () => {
		expect(parseRegistryUrl('dhi.io').fullRegistry).toBe('dhi.io');
		expect(parseRegistryUrl('https://dhi.io').fullRegistry).toBe('dhi.io');
		expect(parseRegistryUrl('dhi.io/').fullRegistry).toBe('dhi.io');
	});

	test('an upper-case scheme is still recognised', () => {
		expect(parseRegistryUrl('HTTPS://ghcr.io').fullRegistry).toBe('ghcr.io');
		expect(parseRegistryUrl('HTTP://10.0.0.5:5000')).toEqual({ host: '10.0.0.5:5000', path: '', fullRegistry: '10.0.0.5:5000', protocol: 'http' });
	});

	test('a multi-segment path splits at the first slash', () => {
		expect(parseRegistryUrl('registry.example.com/team/sub')).toEqual({
			host: 'registry.example.com', path: '/team/sub', fullRegistry: 'registry.example.com/team/sub', protocol: 'https'
		});
	});

	test('bare hostname with an organization path keeps the path', () => {
		expect(parseRegistryUrl('registry.example.com:5000/team/').fullRegistry).toBe('registry.example.com:5000/team');
		expect(parseRegistryUrl('registry.example.com:5000/team/').host).toBe('registry.example.com:5000');
	});
});
