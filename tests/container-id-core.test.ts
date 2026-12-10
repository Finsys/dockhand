// @ts-expect-error -- bun:test is a runtime built-in with no types installed
import { describe, test, expect } from 'bun:test';
import {
	containerIdFromCgroup,
	containerIdFromMountinfo,
	containerIdFromHostname,
	resolveOwnContainerId
} from '../src/lib/server/container-id-core';

// Real data: a UGREEN NAS reporter and a standard Docker host (test VM .1.7).
const UGREEN_REAL_ID = '00893ca20dd314f925d84731ea340eb09de700c1597f491d77abebb33fadaef9';
const NORMAL_REAL_ID = 'dee76e97e1acaa018752e211dbc5325d8842ca7d1e0b3a0ccf14d5c2941fe343';
// A UGREEN mount line: the store sits under a subvolume, so the path is /@docker/containers/.
const UGREEN_MOUNTINFO = `2766 2753 253:4 /@docker/containers/${UGREEN_REAL_ID}/resolv.conf /etc/resolv.conf rw,nosuid,nodev,noatime - ext4 /dev/mapper/ug_pool rw`;
const NORMAL_MOUNTINFO = `5275 5211 8:1 /var/lib/docker/containers/${NORMAL_REAL_ID}/resolv.conf /etc/resolv.conf rw,noatime - ext4 /dev/sda1 rw`;

describe('containerIdFromMountinfo', () => {
	test('matches the UGREEN /@docker/containers/ subvolume path', () => {
		expect(containerIdFromMountinfo(UGREEN_MOUNTINFO)).toBe(UGREEN_REAL_ID);
	});

	test('matches a standard /var/lib/docker/containers/ path', () => {
		expect(containerIdFromMountinfo(NORMAL_MOUNTINFO)).toBe(NORMAL_REAL_ID);
	});

	test('refuses a bare /containers/<id> that is not under docker', () => {
		expect(containerIdFromMountinfo(`1 2 3:4 /mnt/containers/${NORMAL_REAL_ID}/x`)).toBeNull();
	});

	test('ignores a short or non-hex id', () => {
		expect(containerIdFromMountinfo('/@docker/containers/45da5050e21b/hostname')).toBeNull();
	});
});

describe('containerIdFromCgroup', () => {
	test('empty on a cgroup v2 line (0::/)', () => {
		expect(containerIdFromCgroup('0::/')).toBeNull();
	});
	test('finds the 64-hex id in a cgroup v1 line', () => {
		expect(containerIdFromCgroup(`12:devices:/docker/${NORMAL_REAL_ID}`)).toBe(NORMAL_REAL_ID);
	});
});

describe('containerIdFromHostname', () => {
	test('accepts a 12-hex hostname', () => {
		expect(containerIdFromHostname('45da5050e21b')).toBe('45da5050e21b');
	});
	test('rejects a renamed hostname', () => {
		expect(containerIdFromHostname('THEHIVE-DXP')).toBeNull();
		expect(containerIdFromHostname('dockhand')).toBeNull();
		expect(containerIdFromHostname(undefined)).toBeNull();
	});
});

describe('resolveOwnContainerId order (mount path beats a renamed 12-hex hostname)', () => {
	test('UGREEN: cgroup v2 empty, mountinfo wins over the misleading hostname', () => {
		// The exact failure: HOSTNAME is a 12-hex that is NOT this container (inspect 404).
		// The mount path carries the real id, and it must be preferred.
		expect(
			resolveOwnContainerId({
				cgroup: '0::/',
				mountinfo: UGREEN_MOUNTINFO,
				hostname: '45da5050e21b'
			})
		).toBe(UGREEN_REAL_ID);
	});

	test('falls back to a 12-hex hostname only when cgroup and mountinfo yield nothing', () => {
		expect(
			resolveOwnContainerId({ cgroup: '0::/', mountinfo: 'nothing here', hostname: 'abcdef012345' })
		).toBe('abcdef012345');
	});

	test('cgroup v1 id wins first', () => {
		expect(
			resolveOwnContainerId({ cgroup: `1:name=systemd:/docker/${NORMAL_REAL_ID}`, mountinfo: UGREEN_MOUNTINFO })
		).toBe(NORMAL_REAL_ID);
	});

	test('null when every source is empty (Kubernetes / bare metal)', () => {
		expect(resolveOwnContainerId({ cgroup: '0::/', mountinfo: '', hostname: 'THEHIVE-DXP' })).toBeNull();
	});
});
