import { describe, test, expect } from 'bun:test';
import { parseChangelogTokens, tokenHref, changeText } from '../src/lib/utils/changelog-tokens';

describe('parseChangelogTokens', () => {
	test('parses a docs#section token', () => {
		const t = parseChangelogTokens('see docs#docker-hardened-images for more');
		expect(t).toEqual([
			{ kind: 'text', value: 'see ' },
			{ kind: 'docs', section: 'docker-hardened-images' },
			{ kind: 'text', value: ' for more' },
		]);
	});

	test('docs# wins over a bare # so the section is not read as an issue', () => {
		const t = parseChangelogTokens('docs#images-pull');
		expect(t).toEqual([{ kind: 'docs', section: 'images-pull' }]);
	});

	test('still parses issue, PR and user refs', () => {
		const t = parseChangelogTokens('fix (#1942, PR#1339, @alice)');
		expect(t.filter((x) => x.kind !== 'text')).toEqual([
			{ kind: 'issue', num: 1942 },
			{ kind: 'pr', num: 1339 },
			{ kind: 'user', name: 'alice' },
		]);
	});

	test('a plain # followed by digits is an issue, not docs', () => {
		const t = parseChangelogTokens('regression #876');
		expect(t.find((x) => x.kind !== 'text')).toEqual({ kind: 'issue', num: 876 });
	});
});

describe('tokenHref', () => {
	test('docs links to the manual section', () => {
		expect(tokenHref({ kind: 'docs', section: 'docker-hardened-images' }))
			.toBe('https://dockhand.pro/manual/#docker-hardened-images');
	});
	test('issue/pr/user link to GitHub', () => {
		expect(tokenHref({ kind: 'issue', num: 1942 })).toBe('https://github.com/Finsys/dockhand/issues/1942');
		expect(tokenHref({ kind: 'pr', num: 1339 })).toBe('https://github.com/Finsys/dockhand/pull/1339');
		expect(tokenHref({ kind: 'user', name: 'alice' })).toBe('https://github.com/alice');
	});
	test('text has no href', () => {
		expect(tokenHref({ kind: 'text', value: 'x' })).toBeNull();
	});
});

describe('changeText', () => {
	test('joins the docs field to the text as a docs# token', () => {
		expect(changeText({ text: 'review changes (#12)', docs: 'git-stack-review' })).toBe('review changes (#12) docs#git-stack-review');
		const tokens = parseChangelogTokens(changeText({ text: 'review changes', docs: 'git-stack-review' }));
		expect(tokens.some((t) => t.kind === 'docs' && t.section === 'git-stack-review')).toBe(true);
	});
	test('leaves the text alone without a docs field', () => {
		expect(changeText({ text: 'a fix (#5)' })).toBe('a fix (#5)');
		expect(changeText({ text: 'a fix', docs: '' })).toBe('a fix');
	});
	test('ignores a docs value that is not a section id', () => {
		expect(changeText({ text: 'x', docs: 'a b' })).toBe('x');
		expect(changeText({ text: 'x', docs: '"><script>' })).toBe('x');
		expect(changeText({ text: 'x', docs: '-lead' })).toBe('x');
	});
});
