import { describe, test, expect } from 'bun:test';
import { chooseRepositoryForNewStack, type ExistingRepo } from '../src/lib/server/git-repo-choice-core';

const repo = (over: Partial<ExistingRepo>): ExistingRepo => ({ id: 1, name: 'web', url: 'https://git.example/web.git', branch: 'main', credentialId: null, ...over });
const NONE = new Set<number>();
const wanted = { name: 'web', url: 'https://git.example/web.git', branch: 'main', credentialId: null };

describe('chooseRepositoryForNewStack', () => {
	test('a free name is created as is', () => {
		expect(chooseRepositoryForNewStack([repo({ name: 'other' })], NONE, wanted)).toEqual({ create: 'web' });
	});

	test('the record a deleted stack left behind is reused when it points at the same repository', () => {
		const left = repo({});
		expect(chooseRepositoryForNewStack([left], NONE, wanted)).toEqual({ reuse: left, branchOverride: null });
		expect(chooseRepositoryForNewStack([left], NONE, { ...wanted, url: ' https://git.example/web.git ' })).toEqual({ reuse: left, branchOverride: null });
	});

	test('a reused record with another default branch keeps it; the stack overrides the branch', () => {
		const left = repo({ branch: 'main' });
		expect(chooseRepositoryForNewStack([left], NONE, { ...wanted, branch: 'staging' })).toEqual({ reuse: left, branchOverride: 'staging' });
	});

	test('a different URL or credential gets the next free name instead', () => {
		expect(chooseRepositoryForNewStack([repo({ url: 'https://git.example/other.git' })], NONE, wanted)).toEqual({ create: 'web-2' });
		expect(chooseRepositoryForNewStack([repo({ credentialId: 4 })], NONE, wanted)).toEqual({ create: 'web-2' });
		expect(chooseRepositoryForNewStack([repo({ url: 'x' }), repo({ id: 2, name: 'web-2', url: 'y' })], NONE, wanted)).toEqual({ create: 'web-3' });
	});

	test('a record without a default branch gets the stack branch as override', () => {
		const left = repo({ branch: null });
		expect(chooseRepositoryForNewStack([left], NONE, wanted)).toEqual({ reuse: left, branchOverride: 'main' });
	});

	test('a record a live stack still uses is not shared', () => {
		expect(chooseRepositoryForNewStack([repo({ id: 1 })], new Set([1]), wanted)).toEqual({ create: 'web-2' });
	});
});
