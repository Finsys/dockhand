/**
 * Rewriting a compose file's relative binds (./x, ../x) to host paths before a local
 * deploy. A Windows-saved compose file with CRLF line endings must translate exactly
 * like an LF one: the function splits on /\r?\n/ so a trailing \r never leaks into the
 * volume match, and preserves the dominant line ending on rejoin.
 */
import { describe, test, expect, afterEach } from 'bun:test';
import {
	rewriteComposeVolumePaths,
	__setCachedMountsForTest
} from '../src/lib/server/host-path';

// The stack dir /opt/stacks is a mount whose host source is the Docker Desktop path.
const seedMounts = () =>
	__setCachedMountsForTest([{ source: '/run/desktop/mnt/host/c/opt/stacks', destination: '/opt/stacks' }]);

afterEach(() => __setCachedMountsForTest(null));

const compose = (eol: string) =>
	['services:', '  app:', '    image: nginx', '    volumes:', '      - ./appdata:/appdata'].join(eol);

describe('rewriteComposeVolumePaths', () => {
	test('translates a relative bind with LF line endings', () => {
		seedMounts();
		const r = rewriteComposeVolumePaths(compose('\n'), '/opt/stacks/homarr');
		expect(r.modified).toBe(true);
		expect(r.content).toContain('- /run/desktop/mnt/host/c/opt/stacks/homarr/appdata:/appdata');
		expect(r.changes).toHaveLength(1);
	});

	test('translates a relative bind with CRLF line endings (Windows compose file)', () => {
		seedMounts();
		const r = rewriteComposeVolumePaths(compose('\r\n'), '/opt/stacks/homarr');
		expect(r.modified).toBe(true);
		expect(r.content).toContain('- /run/desktop/mnt/host/c/opt/stacks/homarr/appdata:/appdata');
		expect(r.changes).toHaveLength(1);
	});

	test('preserves CRLF line endings on the rewritten file', () => {
		seedMounts();
		const r = rewriteComposeVolumePaths(compose('\r\n'), '/opt/stacks/homarr');
		// every newline stays \r\n, and no bare \n is introduced
		expect(r.content.includes('\r\n')).toBe(true);
		expect(r.content.replace(/\r\n/g, '')).not.toContain('\n');
	});

	test('keeps LF line endings on an LF file (no \\r introduced)', () => {
		seedMounts();
		const r = rewriteComposeVolumePaths(compose('\n'), '/opt/stacks/homarr');
		expect(r.content).not.toContain('\r');
	});

	test('translates a CRLF bind whose source is quoted', () => {
		seedMounts();
		const src = ['    volumes:', `      - './appdata':/appdata`].join('\r\n');
		const r = rewriteComposeVolumePaths(src, '/opt/stacks/homarr');
		expect(r.modified).toBe(true);
		// the rewrite emits the absolute host source (quoting is not reapplied)
		expect(r.content).toContain('- /run/desktop/mnt/host/c/opt/stacks/homarr/appdata:/appdata');
	});

	test('leaves an untranslatable relative bind as-is (no mount covers it)', () => {
		seedMounts();
		const src = ['    volumes:', '      - ./appdata:/appdata'].join('\r\n');
		const r = rewriteComposeVolumePaths(src, '/somewhere/else');
		expect(r.modified).toBe(false);
		expect(r.content).toBe(src); // CRLF untouched
	});

	test('does not touch a named volume or an absolute bind', () => {
		seedMounts();
		const src = ['    volumes:', '      - data:/var/lib/data', '      - /etc/host:/etc/x'].join('\r\n');
		const r = rewriteComposeVolumePaths(src, '/opt/stacks/homarr');
		expect(r.modified).toBe(false);
		expect(r.content).toBe(src);
	});
});
