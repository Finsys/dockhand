import { describe, expect, test } from 'bun:test';
import { createViewOwner } from '../src/lib/utils/view-owner-core';

describe('createViewOwner', () => {
	const setup = () => {
		let resets = 0;
		const owner = createViewOwner(() => resets++);
		return { owner, resets: () => resets };
	};

	test('a different user signing in drops the previous user state', () => {
		const { owner, resets } = setup();
		owner.claim(1);
		owner.claim(2);
		expect(resets()).toBe(1);
	});

	test('the same user re-checking the session keeps the state', () => {
		const { owner, resets } = setup();
		owner.claim(1);
		owner.claim(1);
		expect(resets()).toBe(0);
	});

	test('the first sign-in in a tab resets nothing', () => {
		const { owner, resets } = setup();
		owner.claim(7);
		expect(resets()).toBe(0);
	});

	test('no user (auth off, or session gone) neither resets nor forgets the owner', () => {
		const { owner, resets } = setup();
		owner.claim(1);
		owner.claim(null);
		owner.claim(undefined);
		expect(resets()).toBe(0);
		owner.claim(2);
		expect(resets()).toBe(1);
	});

	test('after a release (logout already reset) the next user does not reset again', () => {
		const { owner, resets } = setup();
		owner.claim(1);
		owner.release();
		owner.claim(2);
		expect(resets()).toBe(0);
	});
});
