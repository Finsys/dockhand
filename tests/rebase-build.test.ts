import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, brotliDecompressSync, gzipSync, brotliCompressSync } from 'node:zlib';
import { normalizeBase, rebase, PLACEHOLDER } from '../scripts/rebase-build.mjs';

describe('normalizeBase', () => {
	it('treats unset, empty and / as root', () => {
		expect(normalizeBase(undefined)).toBe('');
		expect(normalizeBase('')).toBe('');
		expect(normalizeBase('/')).toBe('');
	});

	it('trims trailing slashes', () => {
		expect(normalizeBase('/dockhand/')).toBe('/dockhand');
		expect(normalizeBase('/apps/dockhand//')).toBe('/apps/dockhand');
	});

	it('rejects paths that could break out of a JS string or URL', () => {
		for (const bad of ['dockhand', '/dock hand', '/a"b', "/a'b", '/a/../b?x', '/a<b', '//evil.com']) {
			expect(() => normalizeBase(bad)).toThrow();
		}
	});
});

describe('rebase', () => {
	let dir: string;
	let src: string;
	let dst: string;
	const js = `const base = "${PLACEHOLDER}"; load("${PLACEHOLDER}/_app/x.js");`;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'rebase-'));
		src = join(dir, 'build-base');
		dst = join(dir, 'build');
		mkdirSync(join(src, 'client'), { recursive: true });
		writeFileSync(join(src, 'client', 'app.js'), js);
		writeFileSync(join(src, 'client', 'app.js.gz'), gzipSync(js));
		writeFileSync(join(src, 'client', 'app.js.br'), brotliCompressSync(js));
		writeFileSync(join(src, 'client', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
	});

	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it('rewrites the placeholder to the base and regenerates compressed copies', () => {
		expect(rebase(src, dst, '/dockhand/')).toBe(true);
		const expected = 'const base = "/dockhand"; load("/dockhand/_app/x.js");';
		expect(readFileSync(join(dst, 'client', 'app.js'), 'utf8')).toBe(expected);
		expect(gunzipSync(readFileSync(join(dst, 'client', 'app.js.gz'))).toString()).toBe(expected);
		expect(brotliDecompressSync(readFileSync(join(dst, 'client', 'app.js.br'))).toString()).toBe(expected);
		expect(readFileSync(join(dst, 'client', 'logo.png'))).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
	});

	it('rewrites to root when the base is empty', () => {
		rebase(src, dst, '');
		expect(readFileSync(join(dst, 'client', 'app.js'), 'utf8')).toBe('const base = ""; load("/_app/x.js");');
	});

	it('moves the placeholder static folder to the base path', () => {
		mkdirSync(join(src, 'client', PLACEHOLDER, '_app'), { recursive: true });
		writeFileSync(join(src, 'client', PLACEHOLDER, '_app', 'x.js'), 'x');
		rebase(src, dst, '/a/b');
		expect(readFileSync(join(dst, 'client', 'a', 'b', '_app', 'x.js'), 'utf8')).toBe('x');
		expect(existsSync(join(dst, 'client', PLACEHOLDER))).toBe(false);
		rebase(src, dst, '');
		expect(readFileSync(join(dst, 'client', '_app', 'x.js'), 'utf8')).toBe('x');
		expect(existsSync(join(dst, 'client', PLACEHOLDER))).toBe(false);
	});

	it('leaves the template untouched', () => {
		rebase(src, dst, '/dockhand');
		expect(readFileSync(join(src, 'client', 'app.js'), 'utf8')).toBe(js);
	});

	it('skips work when the build already has the base, and redoes it when the base changes', () => {
		expect(rebase(src, dst, '/a')).toBe(true);
		expect(rebase(src, dst, '/a/')).toBe(false);
		expect(rebase(src, dst, '/b')).toBe(true);
		expect(readFileSync(join(dst, 'client', 'app.js'), 'utf8')).toContain('"/b/_app/x.js"');
	});

	it('does not touch the build when the base is invalid', () => {
		rebase(src, dst, '/a');
		expect(() => rebase(src, dst, '/bad path')).toThrow();
		expect(existsSync(join(dst, 'client', 'app.js'))).toBe(true);
		expect(readFileSync(join(dst, 'client', 'app.js'), 'utf8')).toContain('"/a/_app/x.js"');
	});
});
