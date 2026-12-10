import { describe, test, expect } from 'bun:test';
import { redactLine } from '../src/lib/server/secret-redaction';

describe('redactLine', () => {
	test('replaces a known value exactly', () => {
		const line = 'Error: connection to postgres://user:sup3rgeheim-passwort-42@db failed';
		expect(redactLine(line, ['sup3rgeheim-passwort-42'])).toBe(
			'Error: connection to postgres://user:***@db failed'
		);
	});

	test('replaces every occurrence, not just the first', () => {
		expect(redactLine('a=tokenwert-lang-genug b=tokenwert-lang-genug', ['tokenwert-lang-genug'])).toBe(
			'a=*** b=***'
		);
	});

	test('withholds the whole line when a secret is too short to replace safely', () => {
		// "test" would match inside "latest", "testing", "attest" -- replacing would be nonsense
		expect(redactLine('Pulling image alpine:latest', ['test'])).toBeNull();
	});

	test('does NOT mask a resource name in a compose status line (name is an identifier, not a secret)', () => {
		// A Doppler DB name reused as the image name: masking it in the status line would
		// turn the deploy summary's image/container name into *** for no security gain.
		expect(redactLine('Image portabase/app:latest Pulled', ['portabase'])).toBe(
			'Image portabase/app:latest Pulled'
		);
		expect(redactLine(' Container infra-backup-portabase-1 Recreated ', ['portabase'])).toBe(
			' Container infra-backup-portabase-1 Recreated '
		);
		expect(redactLine('Image portabase/app Built', ['portabase'])).toBe('Image portabase/app Built');
		expect(redactLine('Container portabase-db Started', ['portabase'])).toBe(
			'Container portabase-db Started'
		);
	});

	test('still masks the SAME value when it appears outside a resource-name status line', () => {
		// The exception is narrow: only a pure status line is exempt. The value leaking
		// anywhere else (env echo, app stdout, an error) is redacted as before.
		expect(redactLine('DB_USER=portabase connected', ['portabase'])).toBe('DB_USER=*** connected');
		// Not a pure status line (trailing text), so no exemption.
		expect(redactLine('Image portabase/app Pulled from portabase', ['portabase'])).toBe(
			'Image ***/app Pulled from ***'
		);
		// A short secret in a non-status line still withholds the whole line.
		expect(redactLine('user=portabase done', ['bad'])).toBe('user=portabase done');
	});

	test('leaves a line without any secret unchanged', () => {
		const line = 'Container app-1  Started';
		expect(redactLine(line, ['sup3rgeheim-passwort-42'])).toBe(line);
	});

	test('ignores empty and blank secrets', () => {
		const line = 'Container app-1  Started';
		expect(redactLine(line, ['', '  '])).toBe(line);
	});
});
