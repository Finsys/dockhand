/**
 * maskStackSecretEnv: the shared masking step of the container GET, inspect and compose
 * endpoints. db and stacks are faked through the shared registration points; the key
 * computation itself is the real secretKeysToMask.
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerDbFake } from './helpers/db-fake';
import { registerStacksFake } from './helpers/stacks-fake';
import { secretKeysToMask } from '../src/lib/server/env-interpolation';

const PROVIDER_KEYS = ['PROVIDER_ACCESS_KEY', 'PROVIDER_SECRET_KEY'];

let dir: string;
let composeResult: unknown;

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), 'container-secret-mask-'));
});

afterAll(async () => {
	await rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
	await rm(join(dir, 'compose.override.yaml'), { force: true });
	composeResult = undefined;
});

registerStacksFake('getStackComposeFile', async () => {
	if (composeResult instanceof Error) throw composeResult;
	return composeResult;
});
registerDbFake('getSecretKeysToMask', async (_stack: string, _env: unknown, contents: Array<string | null | undefined>) =>
	secretKeysToMask(PROVIDER_KEYS, contents)
);

const { maskStackSecretEnv } = await import('../src/lib/server/container-secret-mask');

async function useCompose(content: string) {
	const composePath = join(dir, 'compose.yaml');
	await writeFile(composePath, content);
	composeResult = { success: true, content, composePath };
}

function stackConfig(env: string[]) {
	return { Env: env, Labels: { 'com.docker.compose.project': 'demo' } };
}

describe('maskStackSecretEnv', () => {
	test('masks a provider key renamed through a map environment', async () => {
		await useCompose(`services:
  app:
    environment:
      APP_ACCESS_KEY: \${PROVIDER_ACCESS_KEY}
      APP_SECRET_KEY: \${PROVIDER_SECRET_KEY}
      APP_REGION: eu-west-1
`);
		const config = stackConfig(['APP_ACCESS_KEY=plain-access', 'APP_SECRET_KEY=plain-secret', 'APP_REGION=eu-west-1']);
		await maskStackSecretEnv(config, 1);
		expect(config.Env).toEqual(['APP_ACCESS_KEY=***', 'APP_SECRET_KEY=***', 'APP_REGION=eu-west-1']);
	});

	test('masks a key mapped only in the override file', async () => {
		await useCompose(`services:
  app:
    image: nginx:alpine
`);
		await writeFile(join(dir, 'compose.override.yaml'), `services:
  app:
    environment:
      - APP_ACCESS_KEY=\${PROVIDER_ACCESS_KEY}
`);
		const config = stackConfig(['APP_ACCESS_KEY=plain-access', 'PORT=80']);
		await maskStackSecretEnv(config, 1);
		expect(config.Env).toEqual(['APP_ACCESS_KEY=***', 'PORT=80']);
	});

	test('falls back to direct key names when the compose file cannot be read', async () => {
		composeResult = new Error('compose file not found');
		const config = stackConfig(['PROVIDER_ACCESS_KEY=plain-access', 'APP_SECRET_KEY=plain-secret']);
		await maskStackSecretEnv(config, 1);
		expect(config.Env).toEqual(['PROVIDER_ACCESS_KEY=***', 'APP_SECRET_KEY=plain-secret']);
	});

	test('leaves a container outside a compose stack untouched', async () => {
		const config = { Env: ['PROVIDER_ACCESS_KEY=plain-access'], Labels: {} };
		await maskStackSecretEnv(config, 1);
		expect(config.Env).toEqual(['PROVIDER_ACCESS_KEY=plain-access']);
	});
});
