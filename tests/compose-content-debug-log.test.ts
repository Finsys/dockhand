// server.js prints console.debug only with LOG_LEVEL=debug; a deploy's compose file goes there.
// @ts-expect-error -- bun:test is a runtime built-in with no types installed
import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = join(import.meta.dir, '..');

// Runs the console patch exactly as server.js has it, in a child process with a given LOG_LEVEL.
const serverJs = readFileSync(join(root, 'server.js'), 'utf8');
const patch = serverJs.slice(serverJs.indexOf('const _log = console.log;'), serverJs.indexOf('const PORT ='));
function debugOutput(level: string | undefined): string {
	const env = { ...process.env };
	delete env.LOG_LEVEL;
	if (level !== undefined) env.LOG_LEVEL = level;
	const r = spawnSync(process.execPath, ['-e', `${patch}\nconsole.debug('compose-secret-line'); console.log('info-line');`], { env, encoding: 'utf8' });
	return r.stdout;
}

test('server.js prints console.debug only when LOG_LEVEL is debug', () => {
	for (const level of [undefined, '', 'info', 'warn', 'error', 'debugx', 'verbose']) {
		const out = debugOutput(level);
		expect(out).toContain('info-line');
		expect(out).not.toContain('compose-secret-line');
	}
	for (const level of ['debug', 'DEBUG', ' Debug ']) {
		const out = debugOutput(level);
		expect(out).toMatch(/DEBUG compose-secret-line/);
	}
});
