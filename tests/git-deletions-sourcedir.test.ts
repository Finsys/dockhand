import { describe, test, expect } from 'bun:test';
import { sameSourceDir, sameFiles, buildNextManifest, parseManifest, serializeManifest } from '../src/lib/server/git-deletions';

const files = { 'compose.yml': 'a'.repeat(64) };

describe('manifest sourceDir', () => {
	test('round-trips through serialize and parse', () => {
		expect(parseManifest(serializeManifest(buildNextManifest('c'.repeat(40), files, 'shared'))).sourceDir).toBe('shared');
		expect(parseManifest(serializeManifest(buildNextManifest('c'.repeat(40), files, ''))).sourceDir).toBe('');
	});

	test('an older manifest has no sourceDir', () => {
		expect(parseManifest(JSON.stringify({ commit: 'c'.repeat(40), files })).sourceDir).toBeUndefined();
	});

	test('same directory only when recorded and equal', () => {
		const m = buildNextManifest('c'.repeat(40), files, 'shared');
		expect(sameSourceDir(m, 'shared')).toBe(true);
		expect(sameSourceDir(m, '')).toBe(false);
		expect(sameSourceDir(m, 'shared/app')).toBe(false);
		expect(sameSourceDir(buildNextManifest('c'.repeat(40), files, ''), '')).toBe(true);
		expect(sameSourceDir(parseManifest(JSON.stringify({ commit: 'c'.repeat(40), files })), 'shared')).toBe(false);
	});
});

describe('sameFiles', () => {
	test('same paths and hashes only', () => {
		expect(sameFiles({ a: '1', b: '2' }, { b: '2', a: '1' })).toBe(true);
		expect(sameFiles({ a: '1' }, { a: '2' })).toBe(false);
		expect(sameFiles({ a: '1' }, { a: '1', b: '2' })).toBe(false);
		expect(sameFiles({ a: '1', b: '2' }, { a: '1' })).toBe(false);
		expect(sameFiles({ a: '1' }, { A: '1' })).toBe(false);
	});
});
