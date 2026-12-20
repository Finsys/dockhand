import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vaultwardenProvider } from '../src/lib/server/secretproviders/vaultwarden';
import {
	destinationOverridesStored,
	mergeProviderConfigForWrite,
	redactProviderConfig
} from '../src/lib/server/secretproviders/shared';

const config = {
	serverUrl: 'https://vault.example.com/',
	email: 'dockhand@example.com',
	masterPassword: 'correct horse'
};
const apiConfig = { ...config, email: '2fa@example.com', clientId: 'user.abc', clientSecret: 'api-secret' };
const loginId = '11111111-1111-4111-8111-111111111111';

const folders = [
	{ id: null, name: 'No Folder' },
	{ id: 'f-app', name: 'app' },
	{ id: 'f-dup', name: 'shared' }
];
const collections = [
	{ id: 'c-team', name: 'team' },
	{ id: 'c-dup', name: 'shared' }
];
const login = (id: string, name: string, password: string | null, extra = {}) => ({
	id,
	name,
	type: 1,
	folderId: 'f-app',
	collectionIds: [],
	notes: null,
	login: { username: `${name}-user`, password },
	...extra
});
const items = [
	login(loginId, 'DB_PASSWORD', 'db-secret', { notes: 'db notes' }),
	login('i-2', 'DB_PASSWORD', 'second'),
	login('i-3', 'bad-name', 'x'),
	login('i-4', '__proto__', 'x'),
	login('i-5', 'EMPTY', null),
	{ id: 'i-6', name: 'NOTE', type: 2, folderId: 'f-app', collectionIds: [], notes: 'line1\nline2' },
	{ id: 'i-7', name: 'CARD', type: 3, folderId: 'f-app', collectionIds: [], notes: 'card notes' },
	login('i-8', 'UNRELATED', 'must-not-leak', { folderId: null }),
	login('i-9', 'TEAM_KEY', 'team-secret', { folderId: null, collectionIds: ['c-team'] }),
	login('i-10', 'path/to/item', 'slashed', { folderId: null })
];

const savedEnv = { ...process.env };
let dir: string;
let calls: string;

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), 'dockhand-bw-test-'));
	calls = join(dir, 'calls');
	writeFileSync(join(dir, 'folders'), JSON.stringify(folders));
	writeFileSync(join(dir, 'collections'), JSON.stringify(collections));
	writeFileSync(join(dir, 'items'), JSON.stringify(items));
	const cli = join(dir, 'bw');
	// Stands in for the real client. It ignores --folderid/--collectionid on purpose,
	// so the tests also pin that the provider filters the result itself.
	writeFileSync(
		cli,
		`#!/bin/sh
printf '%s|%s\\n' "$BITWARDENCLI_APPDATA_DIR" "$*" >> '${calls}'
[ "$1" = login ] && cat "$BITWARDENCLI_APPDATA_DIR/data.json" >> '${dir}/devices' && echo >> '${dir}/devices'
case "$1" in
  config)
    [ "$3" = "https://vault.example.com" ] || exit 1
    ;;
  login)
    if [ "$2" = "--apikey" ]; then
      [ -z "$DOCKHAND_BW_PASSWORD" ] || exit 1
      [ "$BW_CLIENTID:$BW_CLIENTSECRET" = "user.abc:api-secret" ] && exit 0
      echo 'Incorrect client_secret' >&2
      exit 1
    fi
    case "$2" in
      2fa@*) echo 'Login failed. Code is required. secret-detail' >&2; exit 1 ;;
      limited@*) echo 'Rate limit exceeded. Try again later.' >&2; exit 1 ;;
      slow@*) exec sleep 5 ;;
    esac
    if [ "$DOCKHAND_BW_PASSWORD" != "correct horse" ]; then
      echo 'Username or password is incorrect. Try again.' >&2
      exit 1
    fi
    printf 'session-key'
    ;;
  unlock)
    [ "$DOCKHAND_BW_PASSWORD" = "correct horse" ] && printf 'session-key' && exit 0
    echo 'Cryptography error, The decryption operation failed' >&2
    exit 1
    ;;
  sync)
    [ "$BW_SESSION" = "session-key" ] || exit 1
    [ ! -e '${dir}/revoked' ] || exit 1
    ;;
  list)
    [ "$BW_SESSION" = "session-key" ] || exit 1
    [ -z "$DOCKHAND_BW_PASSWORD" ] || exit 1
    cat '${dir}'/"$2"
    ;;
  *) exit 1 ;;
esac
`
	);
	chmodSync(cli, 0o755);
	process.env.DOCKHAND_BW_PATH = cli;
	// Reuse is off by default here so each test sees its own login; see the reuse tests.
	process.env.VAULTWARDEN_SESSION_IDLE_MS = '0';
});

beforeEach(() => writeFileSync(calls, ''));

afterAll(() => {
	for (const key of ['DOCKHAND_BW_PATH', 'VAULTWARDEN_COMMAND_TIMEOUT_MS', 'VAULTWARDEN_SESSION_IDLE_MS']) {
		if (savedEnv[key] === undefined) delete process.env[key];
		else process.env[key] = savedEnv[key];
	}
	if (dir) rmSync(dir, { recursive: true, force: true });
});

const callLines = () => readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean);
const errorOf = async (promise: Promise<unknown>): Promise<string> => {
	try {
		await promise;
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error('expected a rejection');
};

describe('Vaultwarden provider with a fake bw executable', () => {
	test('connects, keeps secrets off argv and removes its state directory', async () => {
		expect(await vaultwardenProvider.testConnection(config)).toEqual({ ok: true });
		const lines = callLines();
		expect(lines.length).toBe(3); // config, login, list
		expect(lines.join('\n').includes('correct horse')).toBe(false);
		expect(lines.join('\n').includes('session-key')).toBe(false);
		const stateDir = lines[0].split('|')[0];
		expect(stateDir.includes('dockhand-bw-')).toBe(true);
		expect(existsSync(stateDir)).toBe(false);
	});

	test('reports a wrong password and a two-step account without echoing bw', async () => {
		expect(await vaultwardenProvider.testConnection({ ...config, masterPassword: 'no' })).toEqual({
			ok: false,
			error: 'Vaultwarden rejected the email or master password'
		});
		const twoStep = await vaultwardenProvider.testConnection({ ...config, email: '2fa@example.com' });
		expect(twoStep.ok).toBe(false);
		expect(twoStep.error!.includes('API key')).toBe(true);
		expect(twoStep.error!.includes('secret-detail')).toBe(false);
	});

	test('an API key opens a two-step account, off argv, with the master password', async () => {
		const result = await vaultwardenProvider.resolveBulk(apiConfig, 'team');
		expect({ ...result }).toEqual({ TEAM_KEY: 'team-secret' });
		const argv = callLines().join('\n');
		expect(argv.includes('|login --apikey')).toBe(true);
		expect(argv.includes('api-secret')).toBe(false);
		expect(argv.includes('correct horse')).toBe(false);
	});

	test('tells a wrong API key from a wrong master password', async () => {
		expect(await vaultwardenProvider.testConnection({ ...apiConfig, clientSecret: 'no' })).toEqual({
			ok: false,
			error: 'Vaultwarden rejected the API key client ID or client secret'
		});
		expect(await vaultwardenProvider.testConnection({ ...apiConfig, masterPassword: 'no' })).toEqual({
			ok: false,
			error: 'Vaultwarden rejected the email or master password'
		});
	});

	test('presents the same device on every login of an account', async () => {
		writeFileSync(join(dir, 'devices'), '');
		await vaultwardenProvider.testConnection(config);
		await vaultwardenProvider.testConnection(config);
		await vaultwardenProvider.testConnection({ ...config, email: 'other@example.com' });
		const ids = readFileSync(join(dir, 'devices'), 'utf8')
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line).global_applicationId_appId);
		expect(ids.length).toBe(3);
		expect(ids[0]).toBe(ids[1]);
		expect(ids[0] === ids[2]).toBe(false);
	});

	test('names a server-side login rate limit', async () => {
		const result = await vaultwardenProvider.testConnection({ ...config, email: 'limited@example.com' });
		expect(result.error!.includes('rate limiting')).toBe(true);
	});

	test('rejects bad config before starting bw', async () => {
		for (const bad of [
			{ serverUrl: '' },
			{ serverUrl: 'http://127.0.0.1:8080' },
			{ serverUrl: 'http://localhost' },
			{ email: '--help' },
			{ masterPassword: '' },
			{ clientId: 'user.abc' },
			{ clientSecret: 'api-secret' }
		]) {
			expect((await vaultwardenProvider.testConnection({ ...config, ...bad })).ok).toBe(false);
		}
		expect(callLines().length).toBe(0);
	});

	test('a hung bw is stopped and names the setting that raises the limit', async () => {
		process.env.VAULTWARDEN_COMMAND_TIMEOUT_MS = '1000';
		try {
			const result = await vaultwardenProvider.testConnection({ ...config, email: 'slow@example.com' });
			expect(result.ok).toBe(false);
			expect(result.error!.includes('VAULTWARDEN_COMMAND_TIMEOUT_MS')).toBe(true);
		} finally {
			delete process.env.VAULTWARDEN_COMMAND_TIMEOUT_MS;
		}
	});

	test('bulk pull maps only the items of the selected folder', async () => {
		const expected = { DB_PASSWORD: 'db-secret', NOTE: 'line1\nline2' };
		expect({ ...(await vaultwardenProvider.resolveBulk(config, 'app')) }).toEqual(expected);
		expect({ ...(await vaultwardenProvider.resolveBulk(config, 'f-app')) }).toEqual(expected);
	});

	test('bulk pull works for a collection', async () => {
		const result = await vaultwardenProvider.resolveBulk(config, 'team');
		expect({ ...result }).toEqual({ TEAM_KEY: 'team-secret' });
	});

	test('an unknown, ambiguous, blank or "No Folder" selector fails the pull', async () => {
		expect((await errorOf(vaultwardenProvider.resolveBulk(config, 'nope'))).includes('no folder')).toBe(true);
		expect((await errorOf(vaultwardenProvider.resolveBulk(config, 'shared'))).includes('by id')).toBe(true);
		expect((await errorOf(vaultwardenProvider.resolveBulk(config, ' '))).includes('empty')).toBe(true);
		expect((await errorOf(vaultwardenProvider.resolveBulk(config, 'No Folder'))).includes('no folder')).toBe(true);
	});

	test('resolves references by id and name, with password as the default field', async () => {
		const expected: Record<string, string> = {
			[`bwv://${loginId}`]: 'db-secret',
			[`bwv://${loginId}/username`]: 'DB_PASSWORD-user',
			[`bwv://${loginId}/notes`]: 'db notes',
			'bwv://TEAM_KEY/password': 'team-secret',
			'bwv://path/to/item': 'slashed',
			'bwv://path/to/item/password': 'slashed'
		};
		const result = await vaultwardenProvider.resolveSecretReferences(config, Object.keys(expected));
		expect(Object.fromEntries(result)).toEqual(expected);
		expect(callLines().length).toBe(3); // one session and one listing for the batch
	});

	test('leaves malformed references out without failing', async () => {
		const result = await vaultwardenProvider.resolveSecretReferences(config, ['bwv://', 'bwv:///password']);
		expect(result.size).toBe(0);
	});

	// A deploy must not start the container with the literal bwv:// string as the value.
	test('a missing, ambiguous or empty reference fails the resolution and names it', async () => {
		for (const ref of ['bwv://missing', 'bwv://DB_PASSWORD', 'bwv://EMPTY', 'bwv://TEAM_KEY/totp']) {
			const message = await errorOf(vaultwardenProvider.resolveSecretReferences(config, ['bwv://TEAM_KEY', ref]));
			expect(message).toStartWith('Vaultwarden could not resolve');
			expect(message).toContain(JSON.stringify(ref));
			expect(message).not.toContain('team-secret');
		}
	});

	// The editor probe goes through both methods depending on its cache; both must agree.
	test('the combined probe reports a missing reference the same way', async () => {
		const message = await errorOf(vaultwardenProvider.resolveCombined!(config, 'app', ['bwv://TEAM_KEY', 'bwv://missing']));
		expect(message).toBe('Vaultwarden could not resolve "bwv://missing" (no such item)');
	});

	test('a failed login rejects the references instead of leaving literals', async () => {
		const message = await errorOf(
			vaultwardenProvider.resolveSecretReferences({ ...config, masterPassword: 'no' }, ['bwv://TEAM_KEY'])
		);
		expect(message).toBe('Vaultwarden rejected the email or master password');
	});

	test('the combined probe uses one login', async () => {
		const result = await vaultwardenProvider.resolveCombined!(config, 'app', ['bwv://TEAM_KEY']);
		expect({ ...result.bulk }).toEqual({ DB_PASSWORD: 'db-secret', NOTE: 'line1\nline2' });
		expect(Object.fromEntries(result.refs)).toEqual({ 'bwv://TEAM_KEY': 'team-secret' });
		expect(callLines().filter((l) => l.includes('|login ')).length).toBe(1);
	});

	test('detects bare and quoted bwv:// references only', () => {
		expect(vaultwardenProvider.isReference('bwv://item')).toBe(true);
		expect(vaultwardenProvider.isReference('"bwv://item"')).toBe(true);
		expect(vaultwardenProvider.isReference('bws://item')).toBe(false);
	});
});

describe('Vaultwarden login reuse', () => {
	const IDLE_MS = 400;
	const expired = () => new Promise((resolve) => setTimeout(resolve, IDLE_MS + 300));
	const count = (command: string) =>
		callLines().filter((l) => l.split('|')[1].split(' ')[0] === command).length;
	const stateDirs = () => [...new Set(callLines().map((l) => l.split('|')[0]))];

	beforeEach(() => {
		process.env.VAULTWARDEN_SESSION_IDLE_MS = String(IDLE_MS);
	});
	afterEach(async () => {
		await expired();
		process.env.VAULTWARDEN_SESSION_IDLE_MS = '0';
		rmSync(join(dir, 'revoked'), { force: true });
	});

	test('sequential and concurrent calls share one login and sync before reuse', async () => {
		await Promise.all([1, 2, 3].map(() => vaultwardenProvider.resolveBulk(config, 'team')));
		await vaultwardenProvider.resolveSecretReferences(config, ['bwv://TEAM_KEY']);
		expect(count('login')).toBe(1);
		expect(count('sync')).toBe(3);
	});

	test('an idle login is deleted and the next call logs in again', async () => {
		await vaultwardenProvider.testConnection(config);
		const [stateDir] = stateDirs();
		expect(existsSync(stateDir)).toBe(true);
		await expired();
		expect(existsSync(stateDir)).toBe(false);
		await vaultwardenProvider.testConnection(config);
		expect(count('login')).toBe(2);
	});

	test('a revoked login is replaced, not reused', async () => {
		await vaultwardenProvider.testConnection(config);
		const [stateDir] = stateDirs();
		writeFileSync(join(dir, 'revoked'), '');
		const result = await vaultwardenProvider.resolveBulk(config, 'team');
		expect({ ...result }).toEqual({ TEAM_KEY: 'team-secret' });
		expect(count('login')).toBe(2);
		expect(existsSync(stateDir)).toBe(false);
	});

	test('a wrong password never rides on a valid login', async () => {
		expect((await vaultwardenProvider.testConnection(config)).ok).toBe(true);
		expect((await vaultwardenProvider.testConnection({ ...config, masterPassword: 'no' })).ok).toBe(false);
	});

	test('another account never rides on a valid login', async () => {
		await vaultwardenProvider.testConnection(config);
		await vaultwardenProvider.testConnection({ ...config, email: 'other@example.com' });
		expect(count('login')).toBe(2);
	});

	test('a wrong API key secret never rides on a valid login', async () => {
		expect((await vaultwardenProvider.testConnection(apiConfig)).ok).toBe(true);
		expect((await vaultwardenProvider.testConnection({ ...apiConfig, clientSecret: 'no' })).ok).toBe(false);
	});

	test('a bad selector does not cost the login', async () => {
		await errorOf(vaultwardenProvider.resolveBulk(config, 'nope'));
		await vaultwardenProvider.resolveBulk(config, 'team');
		expect(count('login')).toBe(1);
	});
});

describe('Vaultwarden master password handling', () => {
	test('is redacted for the edit form and kept when the form leaves it blank', () => {
		const { masterPassword, ...visible } = config;
		expect(redactProviderConfig(config)).toEqual(visible);
		expect(mergeProviderConfigForWrite(visible, config).masterPassword).toBe(masterPassword);
	});

	test('clearing the API key client ID also drops the stored client secret', () => {
		const { masterPassword: _password, clientSecret, ...visible } = apiConfig;
		expect(redactProviderConfig(apiConfig)).toEqual(visible);
		expect(mergeProviderConfigForWrite(visible, apiConfig).clientSecret).toBe(clientSecret);
		expect('clientSecret' in mergeProviderConfigForWrite({ ...visible, clientId: '' }, apiConfig)).toBe(false);
	});

	test('pointing at another server counts as a changed destination', () => {
		expect(destinationOverridesStored({ serverUrl: 'https://evil.example' }, config)).toBe(true);
	});
});
