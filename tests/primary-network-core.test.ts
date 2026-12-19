import { describe, test, expect } from 'bun:test';
import { primaryTakesStaticIp, primaryAddressFields } from '../src/lib/utils/primary-network-core';

describe('primaryTakesStaticIp', () => {
	const listed = ['bridge', 'host', 'none', 'appnet', 'macvlan0'];
	test('a user-defined network from the list takes a static address', () => {
		expect(primaryTakesStaticIp('appnet', listed)).toBe(true);
		expect(primaryTakesStaticIp('macvlan0', listed)).toBe(true);
	});
	test('the default bridge, host, none and a shared container do not', () => {
		for (const mode of ['bridge', 'host', 'none', 'container:abc', 'container:']) expect(primaryTakesStaticIp(mode, listed)).toBe(false);
	});
	test("a name the daemon does not list does not (Podman's default 'podman', a list that failed to load)", () => {
		expect(primaryTakesStaticIp('podman', listed)).toBe(false);
		expect(primaryTakesStaticIp('appnet', null)).toBe(false);
		expect(primaryTakesStaticIp('appnet', [])).toBe(false);
		expect(primaryTakesStaticIp('', listed)).toBe(false);
	});
});

describe('primaryAddressFields', () => {
	test('create sends only the filled addresses', () => {
		expect(primaryAddressFields('create', true, { ipv4Address: '172.28.0.10', ipv6Address: '' })).toEqual({ networkIpv4Address: '172.28.0.10' });
		expect(primaryAddressFields('create', true, { ipv4Address: ' ', ipv6Address: 'fd00::10' })).toEqual({ networkIpv6Address: 'fd00::10' });
		expect(primaryAddressFields('create', true, undefined)).toEqual({});
	});
	test('update sends the value, or null to clear it', () => {
		expect(primaryAddressFields('edit', true, { ipv4Address: '172.28.0.11', ipv6Address: '' })).toEqual({ networkIpv4Address: '172.28.0.11', networkIpv6Address: null });
		expect(primaryAddressFields('edit', true, undefined)).toEqual({ networkIpv4Address: null, networkIpv6Address: null });
	});
	test('a primary that takes no address sends nothing, in create and update', () => {
		expect(primaryAddressFields('edit', false, { ipv4Address: '172.28.0.11', ipv6Address: '' })).toEqual({});
		expect(primaryAddressFields('create', false, { ipv4Address: '172.28.0.11', ipv6Address: '' })).toEqual({});
	});
});
