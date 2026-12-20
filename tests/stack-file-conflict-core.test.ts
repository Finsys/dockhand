import { describe, test, expect } from 'bun:test';
import { checkExpectedHash, stackFileHash } from '../src/lib/server/stack-file-conflict-core';

describe('stackFileHash', () => {
	test('is the sha256 of the text, and a missing file hashes like an empty one', () => {
		expect(stackFileHash('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
		expect(stackFileHash('A=1\n')).not.toBe(stackFileHash('A=1'));
	});
});

describe('checkExpectedHash', () => {
	const onDisk = 'API_KEY=from-ssh\n';

	test('no expectedHash means no check', () => {
		expect(checkExpectedHash(undefined, onDisk)).toBe('ok');
		expect(checkExpectedHash(null, onDisk)).toBe('ok');
	});

	test('the hash of the file as it is now passes', () => {
		expect(checkExpectedHash(stackFileHash(onDisk), onDisk)).toBe('ok');
	});

	test('a hash of what the editor loaded before the file changed is a conflict', () => {
		expect(checkExpectedHash(stackFileHash('API_KEY=old\n'), onDisk)).toBe('conflict');
		// Only a trailing newline differs: still a different file.
		expect(checkExpectedHash(stackFileHash('API_KEY=from-ssh'), onDisk)).toBe('conflict');
		// The file was deleted after it was read.
		expect(checkExpectedHash(stackFileHash(onDisk), '')).toBe('conflict');
		expect(checkExpectedHash('', onDisk)).toBe('conflict');
	});

	test('an expectedHash that is not a string is invalid', () => {
		expect(checkExpectedHash(123, onDisk)).toBe('invalid');
		expect(checkExpectedHash({ hash: 'x' }, onDisk)).toBe('invalid');
		expect(checkExpectedHash(true, onDisk)).toBe('invalid');
	});
});
