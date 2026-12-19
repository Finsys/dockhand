import { describe, test, expect } from 'bun:test';
import { parseUpgradeNotes, notesFor, notesBetween, upgradeNotesAnchor, linkKind } from '../src/lib/utils/upgrade-notes-core';

const FILE = `# Upgrade notes

Intro text that belongs to no release.

## 1.0.63

### Something to check

Body of 1.0.63.

## v1.0.62

### Git stacks

Body of 1.0.62.

## Not a version

Still part of 1.0.62.

## 1.0.60

`;

describe('parseUpgradeNotes', () => {
	const notes = parseUpgradeNotes(FILE);

	test('one entry per version heading, in file order, v prefix dropped', () => {
		expect(notes.map((n) => n.version)).toEqual(['1.0.63', '1.0.62']);
	});
	test('the intro before the first version is not a release note', () => {
		expect(notes.some((n) => n.markdown.includes('Intro text'))).toBe(false);
	});
	test('a section body has its own headings but not the version heading', () => {
		expect(notesFor(notes, '1.0.63')).toBe('### Something to check\n\nBody of 1.0.63.');
	});
	test('a ## heading that is not a version stays inside the section', () => {
		expect(notesFor(notes, '1.0.62')).toContain('## Not a version\n\nStill part of 1.0.62.');
	});
	test('an empty section is no note', () => {
		expect(notesFor(notes, '1.0.60')).toBeUndefined();
	});
	test('headings that only look like a version are not split on', () => {
		const n = parseUpgradeNotes('## 1.0.62\n\na\n\n### 1.0.61\n\nb\n\n## 1.0.61 notes\n\nc\n\n##1.0.59\n\nd');
		expect(n.map((x) => x.version)).toEqual(['1.0.62']);
	});
	test('an empty file and a file without sections give no notes', () => {
		expect(parseUpgradeNotes('')).toEqual([]);
		expect(parseUpgradeNotes('# Upgrade notes\n\nNothing yet.')).toEqual([]);
	});
	test('Windows line endings', () => {
		expect(notesFor(parseUpgradeNotes('## 1.0.62\r\n\r\nx\r\n'), '1.0.62')).toBe('x');
	});
});

describe('notesBetween', () => {
	const notes = parseUpgradeNotes(FILE);
	const versions = (from: string | null, to: string | null) => notesBetween(notes, from, to).map((n) => n.version);

	test('the releases an upgrade crosses, newest first, excluding the current one', () => {
		expect(versions('1.0.61', '1.0.63')).toEqual(['1.0.63', '1.0.62']);
		expect(versions('1.0.62', '1.0.63')).toEqual(['1.0.63']);
	});
	test('the target is included, anything past it is not', () => {
		expect(versions('1.0.61', '1.0.62')).toEqual(['1.0.62']);
	});
	test('no notes in the range, or no upgrade at all', () => {
		expect(versions('1.0.63', '1.0.64')).toEqual([]);
		expect(versions('1.0.63', '1.0.63')).toEqual([]);
	});
	test('an unknown current version shows only the target', () => {
		expect(versions(null, '1.0.62')).toEqual(['1.0.62']);
		expect(versions('', '')).toEqual([]);
	});
	test('an unknown target shows everything newer than the current one', () => {
		expect(versions('1.0.62', null)).toEqual(['1.0.63']);
	});
	test('v prefixes on either side', () => {
		expect(versions('v1.0.61', 'v1.0.62')).toEqual(['1.0.62']);
	});
});

test('website anchor', () => {
	expect(upgradeNotesAnchor('1.0.62')).toBe('v1.0.62');
	expect(upgradeNotesAnchor('v1.0.62')).toBe('v1.0.62');
});

describe('linkKind', () => {
	test('an issue of this repository', () => {
		expect(linkKind('https://github.com/Finsys/dockhand/issues/1018')).toBe('issue');
	});
	test('near misses of an issue link are ordinary external links', () => {
		expect(linkKind('https://github.com/Finsys/dockhand/pull/1018')).toBe('external');
		expect(linkKind('https://github.com/other/dockhand/issues/1018')).toBe('external');
		expect(linkKind('https://github.com/Finsys/dockhand/issues/1018#comment')).toBe('external');
		expect(linkKind('https://evil.example/https://github.com/Finsys/dockhand/issues/1')).toBe('external');
	});
	test('a manual link', () => {
		expect(linkKind('https://dockhand.pro/manual/#how-env-files-work')).toBe('docs');
		expect(linkKind('https://dockhand.pro/changelog.html')).toBe('external');
		expect(linkKind('http://example.com/x')).toBe('external');
	});
	test('relative and other schemes get no decoration', () => {
		expect(linkKind('changelog.html')).toBeNull();
		expect(linkKind('mailto:a@b.c')).toBeNull();
	});
});
