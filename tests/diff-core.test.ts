import { describe, test, expect } from 'bun:test';
import { diffLanguageForPath, diffLineStats } from '../src/lib/utils/diff-core';

describe('diffLanguageForPath', () => {
	test('compose and env files', () => {
		expect(diffLanguageForPath('shared/compose.yml')).toBe('yaml');
		expect(diffLanguageForPath('docker-compose.YAML')).toBe('yaml');
		expect(diffLanguageForPath('shared/.env')).toBe('dotenv');
		expect(diffLanguageForPath('staging/staging.env')).toBe('dotenv');
		expect(diffLanguageForPath('.env.production')).toBe('dotenv');
	});

	test('other known types and the fallback', () => {
		expect(diffLanguageForPath('Dockerfile')).toBe('dockerfile');
		expect(diffLanguageForPath('scripts/entry.sh')).toBe('shell');
		expect(diffLanguageForPath('nginx.conf')).toBe('ini');
		expect(diffLanguageForPath('config.json')).toBe('json');
		expect(diffLanguageForPath('README')).toBe('plain');
		expect(diffLanguageForPath('notes.md')).toBe('plain');
		expect(diffLanguageForPath('stacks/docker-compose.prod.yml')).toBe('yaml');
		expect(diffLanguageForPath('my.app/README')).toBe('plain');
		expect(diffLanguageForPath('Dockerfile.prod')).toBe('dockerfile');
		expect(diffLanguageForPath('config/app.toml')).toBe('toml');
	});
});

describe('diffLineStats', () => {
	test('one changed line counts as one removed and one added', () => {
		expect(diffLineStats('a\nb\nc', 'a\nB\nc')).toEqual({ added: 1, removed: 1 });
	});

	test('pure insertion and pure deletion', () => {
		expect(diffLineStats('a\nc', 'a\nb\nc')).toEqual({ added: 1, removed: 0 });
		expect(diffLineStats('a\nb\nc', 'a\nc')).toEqual({ added: 0, removed: 1 });
	});

	test('added and deleted files', () => {
		expect(diffLineStats('', 'x\ny\n')).toEqual({ added: 2, removed: 0 });
		expect(diffLineStats('x\ny\n', '')).toEqual({ added: 0, removed: 2 });
	});

	test('identical text has no changes', () => {
		expect(diffLineStats('same\n', 'same\n')).toEqual({ added: 0, removed: 0 });
	});

	test('a large rewrite finishes quickly', () => {
		const a = Array.from({ length: 8000 }, (_, i) => `line-a-${i}`).join('\n');
		const b = Array.from({ length: 8000 }, (_, i) => `line-b-${i * 7}`).join('\n');
		const started = performance.now();
		const stats = diffLineStats(a, b);
		expect(performance.now() - started).toBeLessThan(3000);
		expect(stats.added).toBeGreaterThan(0);
		expect(stats.removed).toBeGreaterThan(0);
	});
});
