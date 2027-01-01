import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import os from 'node:os';
import { registerDbFake } from './helpers/db-fake';
import { registerAuthorizeFake } from './helpers/authorize-fake';

const GIB = 1024 ** 3;

const DAEMON = { OperatingSystem: 'Debian GNU/Linux 12', Architecture: 'aarch64', NCPU: 16, MemTotal: 64 * GIB };
const FROM_DAEMON = { platform: 'Debian GNU/Linux 12', arch: 'aarch64', cpus: 16, totalMemory: 64 * GIB };
const FROM_OS = { platform: 'linux', arch: 'x64', cpus: 2, totalMemory: 4 * GIB };
const UNKNOWN = { platform: 'unknown', arch: 'unknown', cpus: 0, totalMemory: 0 };

let env: Record<string, unknown>;
let dockerInfo: Record<string, unknown>;

mock.module('$lib/server/docker', () => ({
	getDockerInfo: async () => dockerInfo,
	getHawserInfo: async () => null,
	getRegistryAuthHeader: async () => null,
	findRegistryCredentials: async () => null
}));
mock.module('$lib/server/hawser', () => ({ getEdgeConnectionInfo: () => undefined }));
registerAuthorizeFake(async () => ({ authEnabled: false }));

const { GET } = await import('../src/routes/api/host/+server');

const spies = [
	spyOn(os, 'platform').mockImplementation(() => 'linux'),
	spyOn(os, 'arch').mockImplementation(() => 'x64'),
	spyOn(os, 'cpus').mockImplementation(() => [{}, {}] as os.CpuInfo[]),
	spyOn(os, 'totalmem').mockImplementation(() => 4 * GIB)
];
afterAll(() => spies.forEach((spy) => spy.mockRestore()));

beforeEach(() => {
	dockerInfo = DAEMON;
	registerDbFake('getEnvironment', async () => ({ id: 1, name: 'test', ...env }));
});

async function hostSpecs() {
	const res = await GET({ url: new URL('http://dockhand/api/host?env=1'), cookies: {} } as never);
	expect(res.status).toBe(200);
	const { platform, arch, cpus, totalMemory } = await res.json();
	return { platform, arch, cpus, totalMemory };
}

const LOCAL = [{ connectionType: 'socket' }, { connectionType: 'socket', host: 'localhost' }, {}];
const REMOTE = [
	{ connectionType: 'direct', host: '192.0.2.10' },
	{ connectionType: 'hawser-standard', host: '192.0.2.10' },
	{ connectionType: 'hawser-edge' }
];

describe.each([
	['local', LOCAL, FROM_OS],
	['remote', REMOTE, UNKNOWN]
] as const)('GET /api/host: %s environment', (_name, envs, fallback) => {
	test.each([...envs])('%j', async (e) => {
		env = e;
		expect(await hostSpecs()).toEqual(FROM_DAEMON);
		dockerInfo = {};
		expect(await hostSpecs()).toEqual(fallback);
	});
});
