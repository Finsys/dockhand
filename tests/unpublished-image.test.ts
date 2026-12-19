import { describe, test, expect } from 'bun:test';
import { isUnpublishedImage } from '../src/lib/server/scheduler/tasks/update-utils';

// Shapes measured on Docker 29 with the containerd image store: a built image, a pulled
// image and a retag all list `name@<Id>` in RepoDigests. On the classic store a pulled
// image's Id is its config digest, never the manifest digest in RepoDigests.
const ID = 'sha256:' + '0'.repeat(63) + '1';
const OTHER = 'sha256:' + 'f'.repeat(64);
const tokenDenied = { status: 401, tokenIssued: true };

describe('isUnpublishedImage - containerd self-digest plus a registry that does not know it', () => {
	test('a containerd build the registry refuses after issuing a token is local', () => {
		expect(isUnpublishedImage(ID, [ID], tokenDenied)).toBe(true);
		expect(isUnpublishedImage(ID, [ID], { status: 403, tokenIssued: true })).toBe(true);
	});

	test('a containerd build the registry does not have (404) is local, credentials or not', () => {
		expect(isUnpublishedImage(ID, [ID], { status: 404 })).toBe(true);
		expect(isUnpublishedImage(ID, [ID], { status: 404, tokenIssued: false })).toBe(true);
	});

	test('two tags of the same build are still local', () => {
		expect(isUnpublishedImage(ID, [ID, ID], tokenDenied)).toBe(true);
	});
});

describe('isUnpublishedImage - everything else keeps the registry error', () => {
	test('a classic-store image, whose RepoDigest differs from its Id, is never reclassified', () => {
		expect(isUnpublishedImage(ID, [OTHER], tokenDenied)).toBe(false);
		expect(isUnpublishedImage(ID, [OTHER], { status: 404 })).toBe(false);
	});

	test('one digest that differs from the Id is proof of a pull', () => {
		expect(isUnpublishedImage(ID, [ID, OTHER], tokenDenied)).toBe(false);
	});

	test('a digest that only shares a prefix with the Id does not count', () => {
		expect(isUnpublishedImage(ID, [ID.slice(0, -1) + '2'], tokenDenied)).toBe(false);
	});

	test('no digests at all is left to the empty-digest path', () => {
		expect(isUnpublishedImage(ID, [], tokenDenied)).toBe(false);
	});

	test('a denial without an issued token (wrong credentials, auth server down) stays an error', () => {
		expect(isUnpublishedImage(ID, [ID], { status: 401, tokenIssued: false })).toBe(false);
		expect(isUnpublishedImage(ID, [ID], { status: 403, tokenIssued: false })).toBe(false);
		expect(isUnpublishedImage(ID, [ID], { status: 401 })).toBe(false);
	});

	test('rate limits, server errors and network failures stay errors', () => {
		for (const status of [429, 500, 502, 400]) {
			expect(isUnpublishedImage(ID, [ID], { status, tokenIssued: true })).toBe(false);
		}
		expect(isUnpublishedImage(ID, [ID], {})).toBe(false);
	});
});
