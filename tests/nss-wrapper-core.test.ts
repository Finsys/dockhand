import { describe, test, expect } from 'bun:test';
import { planNssWrapper } from '../src/lib/server/nss-wrapper-core';

const PASSWD_568_MISSING = 'root:x:0:0:root:/root:/bin/sh\nnobody:x:65534:65534:nobody:/:/sbin/nologin';
const PASSWD_568_PRESENT = PASSWD_568_MISSING + '\ndockhand:x:568:568:Dockhand:/tmp:/sbin/nologin';
const GROUP = 'root:x:0:\nnobody:x:65534:';

describe('planNssWrapper', () => {
	test('root needs no wrapper', () => {
		expect(planNssWrapper({ uid: 0, gid: 0, passwd: PASSWD_568_MISSING, group: GROUP, wrapperAvailable: true }))
			.toEqual({ kind: 'none' });
	});

	test('root short-circuits even when uid 0 is absent from passwd', () => {
		// Pins the uid===0 guard specifically: a passwd WITHOUT a root line still returns
		// none for uid 0, so the short-circuit (not an incidental uidPresent hit) is what fires.
		expect(planNssWrapper({ uid: 0, gid: 0, passwd: 'daemon:x:1:1::/:/sbin/nologin', group: GROUP, wrapperAvailable: true }))
			.toEqual({ kind: 'none' });
	});

	test('unreadable group bails to none (matches passwd-unreadable)', () => {
		expect(planNssWrapper({ uid: 568, gid: 568, passwd: PASSWD_568_MISSING, group: null, wrapperAvailable: true }))
			.toEqual({ kind: 'none' });
	});

	test('undefined uid (non-posix) needs no wrapper', () => {
		expect(planNssWrapper({ uid: undefined, gid: undefined, passwd: PASSWD_568_MISSING, group: GROUP, wrapperAvailable: true }))
			.toEqual({ kind: 'none' });
	});

	test('uid already in passwd needs no wrapper', () => {
		expect(planNssWrapper({ uid: 568, gid: 568, passwd: PASSWD_568_PRESENT, group: GROUP, wrapperAvailable: true }))
			.toEqual({ kind: 'none' });
	});

	test('unreadable passwd bails to none', () => {
		expect(planNssWrapper({ uid: 568, gid: 568, passwd: null, group: GROUP, wrapperAvailable: true }))
			.toEqual({ kind: 'none' });
	});

	test('missing uid with no wrapper reports unavailable', () => {
		expect(planNssWrapper({ uid: 568, gid: 568, passwd: PASSWD_568_MISSING, group: GROUP, wrapperAvailable: false }))
			.toEqual({ kind: 'unavailable', uid: 568 });
	});

	test('missing uid (TrueNAS 568) builds a synthetic passwd entry', () => {
		const plan = planNssWrapper({ uid: 568, gid: 568, passwd: PASSWD_568_MISSING, group: GROUP, wrapperAvailable: true });
		expect(plan.kind).toBe('wrap');
		if (plan.kind !== 'wrap') throw new Error('expected wrap');
		expect(plan.uid).toBe(568);
		expect(plan.passwdContent).toContain('dockhand:x:568:568:Dockhand:/home/dockhand:/bin/sh');
		// Original entries preserved.
		expect(plan.passwdContent).toContain('root:x:0:0');
		// Group already has gid 568? No - so a dockhand group is appended.
		expect(plan.groupContent).toContain('dockhand:x:568:');
	});

	test('does not duplicate a group that already has the gid', () => {
		const groupWith568 = GROUP + '\napps:x:568:';
		const plan = planNssWrapper({ uid: 568, gid: 568, passwd: PASSWD_568_MISSING, group: groupWith568, wrapperAvailable: true });
		if (plan.kind !== 'wrap') throw new Error('expected wrap');
		expect(plan.groupContent).toBe(groupWith568);
		expect(plan.groupContent).not.toContain('dockhand:x:568:');
	});

	test('falls back to uid when gid is undefined', () => {
		const plan = planNssWrapper({ uid: 568, gid: undefined, passwd: PASSWD_568_MISSING, group: GROUP, wrapperAvailable: true });
		if (plan.kind !== 'wrap') throw new Error('expected wrap');
		expect(plan.passwdContent).toContain('dockhand:x:568:568:');
	});
});
