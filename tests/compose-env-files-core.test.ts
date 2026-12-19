import { describe, test, expect } from 'bun:test';
import { composeEnvFiles } from '../src/lib/server/compose-env-files-core';

describe('composeEnvFiles', () => {
	test('the .env beside the compose file comes first, the configured env file after it', () => {
		expect(composeEnvFiles('/s/app/shared/compose.yml', '/s/app/staging/staging.env')).toEqual([
			'/s/app/shared/.env',
			'/s/app/staging/staging.env'
		]);
	});
	test('a configured env file that is that .env is read once', () => {
		expect(composeEnvFiles('/s/app/compose.yml', '/s/app/.env')).toEqual(['/s/app/.env']);
		expect(composeEnvFiles('/s/app/compose.yml', '/s/app/sub/../.env')).toEqual(['/s/app/.env']);
	});
	test('a .env in another directory is a separate file', () => {
		expect(composeEnvFiles('/s/app/shared/compose.yml', '/s/app/.env')).toEqual(['/s/app/shared/.env', '/s/app/.env']);
	});
	test('without a configured env file only the .env beside compose', () => {
		expect(composeEnvFiles('/s/app/compose.yml', undefined)).toEqual(['/s/app/.env']);
	});
	test('without a compose path only the configured env file', () => {
		expect(composeEnvFiles(undefined, '/s/app/x.env')).toEqual(['/s/app/x.env']);
		expect(composeEnvFiles(undefined, undefined)).toEqual([]);
	});
});
