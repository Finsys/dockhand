/**
 * Vaultwarden provider (the Bitwarden password-manager vault API).
 *
 * Not to be confused with the `bitwarden` provider: that one speaks Bitwarden
 * SECRETS MANAGER through `bws`, which Vaultwarden does not implement. This is an
 * adapter around an operator-installed official `bw` executable; Dockhand does not
 * distribute the client and does not implement Bitwarden's API or cryptography.
 *
 * bw is STATEFUL: it keeps the server URL, the account and an encrypted copy of the
 * vault in its data directory. Dockhand gives each login a private temporary one
 * (BITWARDENCLI_APPDATA_DIR).
 *
 * Vaultwarden rate limits logins (by default a burst of 10, then one a minute), which
 * one login per call would exhaust when several stacks deploy together. So a login is
 * reused until it has been idle for a minute, then its directory is deleted. During
 * that time the session key is held in memory only, and the vault on disk stays
 * encrypted. A login syncs by itself; a reused one runs `bw sync` first, so a changed
 * secret is never served stale.
 *
 * Two resolution modes:
 *   - Bulk pull: every item in one folder or collection (selected by name or id),
 *     keyed by item name. A login yields its password, a secure note its text.
 *   - Inline references: `bwv://ITEM[/FIELD]`, ITEM being a name or id and FIELD one
 *     of password (default), username or notes.
 *
 * An account with two-step login needs its personal API key as well: `bw login --apikey`
 * is not asked for a code, and `bw unlock` then decrypts with the master password.
 *
 * Credentials reach bw through the environment (--passwordenv, BW_CLIENTID and
 * BW_CLIENTSECRET, then BW_SESSION); none is ever on argv.
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { KeyedSerializer } from '../keyed-serializer';
import type { SecretProvider, TestConnectionResult, VaultwardenConfig } from './shared';
import { assertSafeProviderHost, stripSurroundingQuotes } from './shared';
import { cliTimeoutMessage, cliTimeoutMs } from './cli-timeout-core';

const DEFAULT_BW_PATH = '/usr/local/bin/bw';
const TIMEOUT_ENV = 'VAULTWARDEN_COMMAND_TIMEOUT_MS';
// Read per call, so a test sees the current value.
const commandTimeoutMs = () => cliTimeoutMs(process.env[TIMEOUT_ENV], 60_000);
const SESSION_IDLE_ENV = 'VAULTWARDEN_SESSION_IDLE_MS';
const KILL_GRACE_MS = 2_000;
const SMALL_OUTPUT_LIMIT = 64 * 1024;
const LIST_OUTPUT_LIMIT = 32 * 1024 * 1024;
const STDERR_OUTPUT_LIMIT = 64 * 1024;
const STDERR_TAIL_CHARS = 2048;

const PASSWORD_ENV = 'DOCKHAND_BW_PASSWORD';
const BWV_PREFIX = 'bwv://';
const REF_FIELDS = ['password', 'username', 'notes'] as const;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DANGEROUS_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

const ITEM_TYPE_LOGIN = 1;
const ITEM_TYPE_SECURE_NOTE = 2;

const CHILD_ENV_ALLOWLIST = [
	// An npm-installed bw is a `#!/usr/bin/env node` script and needs PATH.
	'PATH',
	'HTTP_PROXY',
	'HTTPS_PROXY',
	'NO_PROXY',
	'http_proxy',
	'https_proxy',
	'no_proxy',
	// bw is a Node program: this is how it is told about a private CA, which a
	// self-hosted Vaultwarden often sits behind.
	'NODE_EXTRA_CA_CERTS',
	'SSL_CERT_FILE',
	'SSL_CERT_DIR'
] as const;

type RefField = (typeof REF_FIELDS)[number];
type JsonObject = Record<string, unknown>;

interface Account {
	server: string;
	email: string;
	masterPassword: string;
	/** Set for accounts with two-step login. */
	apiKey?: { clientId: string; clientSecret: string };
}

interface Session {
	stateDir: string;
	key: string;
	/** Set when a command failed: the login may be revoked, so it is not reused. */
	broken?: boolean;
	idleTimer?: ReturnType<typeof setTimeout>;
}

interface Scope {
	kind: 'folder' | 'collection';
	id: string;
}

interface CommandOptions {
	/** Names the step in error messages, e.g. "login". */
	phase: string;
	stdoutBytes: number;
	/** Extra environment: the credentials on login, the session key afterwards. */
	secretEnv?: Record<string, string>;
}

class BwCliError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'BwCliError';
	}
}

function executablePath(): string {
	const override = process.env.DOCKHAND_BW_PATH?.trim();
	if (!override) return DEFAULT_BW_PATH;
	if (!isAbsolute(override)) {
		throw new BwCliError('Vaultwarden bw executable path must be absolute');
	}
	return override;
}

function childEnvironment(stateDir: string, secretEnv: Record<string, string> = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		HOME: stateDir,
		XDG_CONFIG_HOME: stateDir,
		BITWARDENCLI_APPDATA_DIR: stateDir,
		// Never wait for a prompt (two-step code, password): fail instead.
		BW_NOINTERACTION: 'true'
	};
	for (const key of CHILD_ENV_ALLOWLIST) {
		const value = process.env[key];
		if (value !== undefined) env[key] = value;
	}
	return { ...env, ...secretEnv };
}

function spawnFailure(error: unknown): BwCliError {
	const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
	if (code === 'ENOENT') return new BwCliError('Vaultwarden bw executable was not found');
	if (code === 'EACCES') return new BwCliError('Vaultwarden bw executable is not executable');
	return new BwCliError('Vaultwarden bw executable could not be started');
}

/**
 * Names the cause of a failed command. bw's stderr is matched against known causes
 * and then dropped: our own wording is shown, never the CLI's, so nothing it echoes
 * can reach a log or the UI.
 */
function failureMessage(phase: string, stderr: string): string {
	if (/rate limit|too many requests/i.test(stderr)) {
		return 'Vaultwarden is rate limiting logins; wait a minute, or raise LOGIN_RATELIMIT_MAX_BURST on the Vaultwarden server';
	}
	if (/two-?step|two-?factor|code is required/i.test(stderr)) {
		return 'This Vaultwarden account uses two-step login; add its personal API key (client ID and client secret)';
	}
	if (/client_?(id|secret)/i.test(stderr)) {
		return 'Vaultwarden rejected the API key client ID or client secret';
	}
	// A wrong password on unlock shows up as a failed decryption.
	if (/username or password is incorrect|invalid master password|decryption operation failed/i.test(stderr)) {
		return 'Vaultwarden rejected the email or master password';
	}
	if (/certificate|self-signed/i.test(stderr)) {
		return 'Vaultwarden TLS certificate is not trusted; point NODE_EXTRA_CA_CERTS at your CA certificate';
	}
	if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|fetch failed/i.test(stderr)) {
		return 'Vaultwarden server could not be reached';
	}
	return `Vaultwarden bw ${phase} failed`;
}

/** Execute one bw process without a shell while bounding its lifetime and output. */
async function executeBw(stateDir: string, args: string[], options: CommandOptions): Promise<Buffer> {
	const stdoutChunks: Buffer[] = [];
	try {
		return await new Promise<Buffer>((resolve, reject) => {
			let stdoutBytes = 0;
			let stderrBytes = 0;
			let stderrTail = '';
			let failure: BwCliError | undefined;
			let settled = false;
			let killTimer: ReturnType<typeof setTimeout> | undefined;
			const timeoutMs = commandTimeoutMs();

			const child = spawn(executablePath(), args, {
				env: childEnvironment(stateDir, options.secretEnv),
				stdio: ['ignore', 'pipe', 'pipe'],
				shell: false
			});

			const terminate = (error: BwCliError) => {
				if (failure) return;
				failure = error;
				child.kill('SIGTERM');
				killTimer = setTimeout(() => {
					if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
				}, KILL_GRACE_MS);
			};

			const timeout = setTimeout(
				() =>
					terminate(
						new BwCliError(cliTimeoutMessage('Vaultwarden', options.phase, timeoutMs, TIMEOUT_ENV))
					),
				timeoutMs
			);

			const settle = (finish: () => void) => {
				if (settled) return;
				settled = true;
				clearTimeout(timeout);
				if (killTimer) clearTimeout(killTimer);
				finish();
			};

			child.stdout?.on('data', (chunk: Buffer) => {
				if (failure) return;
				stdoutBytes += chunk.length;
				if (stdoutBytes > options.stdoutBytes) {
					terminate(new BwCliError(`Vaultwarden bw ${options.phase} exceeded the stdout limit`));
					return;
				}
				stdoutChunks.push(Buffer.from(chunk));
			});

			child.stderr?.on('data', (chunk: Buffer) => {
				if (failure) return;
				stderrBytes += chunk.length;
				if (stderrBytes > STDERR_OUTPUT_LIMIT) {
					terminate(new BwCliError(`Vaultwarden bw ${options.phase} exceeded the stderr limit`));
					return;
				}
				stderrTail = (stderrTail + chunk.toString('utf8')).slice(-STDERR_TAIL_CHARS);
			});

			child.once('error', (error) => settle(() => reject(failure ?? spawnFailure(error))));

			// A grandchild can keep the pipes open after a kill, leaving `close` pending;
			// once we have decided the call failed there is no output left to wait for.
			child.once('exit', () => {
				if (failure) settle(() => reject(failure));
			});

			child.once('close', (code) =>
				settle(() => {
					if (failure) reject(failure);
					else if (code !== 0) reject(new BwCliError(failureMessage(options.phase, stderrTail)));
					else resolve(Buffer.concat(stdoutChunks, stdoutBytes));
				})
			);
		});
	} finally {
		for (const chunk of stdoutChunks) chunk.fill(0);
	}
}

/** Validates the config before anything is spawned. */
function account(config: VaultwardenConfig): Account {
	const server = typeof config?.serverUrl === 'string' ? config.serverUrl.trim() : '';
	if (!server) throw new BwCliError('Vaultwarden server URL is empty');
	try {
		assertSafeProviderHost(server, 'Vaultwarden');
	} catch (error: unknown) {
		throw new BwCliError(error instanceof Error ? error.message : 'Vaultwarden: host not allowed');
	}
	const email = typeof config?.email === 'string' ? config.email.trim() : '';
	// A leading "-" would be read by bw as a flag.
	if (!email || email.startsWith('-') || email.includes('\0')) {
		throw new BwCliError('Vaultwarden email is empty or invalid');
	}
	const masterPassword = typeof config?.masterPassword === 'string' ? config.masterPassword : '';
	if (!masterPassword || masterPassword.includes('\0')) {
		throw new BwCliError('Vaultwarden master password is empty or invalid');
	}
	const clientId = typeof config?.clientId === 'string' ? config.clientId.trim() : '';
	const clientSecret = typeof config?.clientSecret === 'string' ? config.clientSecret.trim() : '';
	if (!clientId !== !clientSecret || clientId.includes('\0') || clientSecret.includes('\0')) {
		throw new BwCliError('Vaultwarden API key needs both the client ID and the client secret');
	}
	return {
		server: server.replace(/\/+$/, ''),
		email,
		masterPassword,
		apiKey: clientId ? { clientId, clientSecret } : undefined
	};
}

/**
 * A device id that stays the same for an account. bw invents a new one for every empty
 * data directory, so each call would otherwise register another device on the server
 * and trigger another "new device" email.
 */
function deviceId(acct: Account): string {
	const hex = createHash('sha256')
		.update(`dockhand\0${acct.server}\0${acct.email.toLowerCase()}`)
		.digest('hex');
	// Shaped as a version 4 UUID, the form bw generates itself.
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Logs in inside a fresh private data directory, which the caller must discard. */
async function openSession(acct: Account): Promise<Session> {
	let stateDir: string | undefined;
	try {
		stateDir = await mkdtemp(join(tmpdir(), 'dockhand-bw-'));
		await chmod(stateDir, 0o700);
		// bw's own storage key. If a future bw renames it, bw just generates an id again.
		await writeFile(
			join(stateDir, 'data.json'),
			JSON.stringify({ global_applicationId_appId: deviceId(acct) }),
			{ mode: 0o600 }
		);
	} catch {
		if (stateDir) await removeDir(stateDir);
		throw new BwCliError('Vaultwarden bw temporary state could not be created');
	}

	try {
		const configOutput = await executeBw(stateDir, ['config', 'server', acct.server], {
			phase: 'server configuration',
			stdoutBytes: SMALL_OUTPUT_LIMIT
		});
		configOutput.fill(0);

		if (acct.apiKey) {
			const loginOutput = await executeBw(stateDir, ['login', '--apikey'], {
				phase: 'API key login',
				stdoutBytes: SMALL_OUTPUT_LIMIT,
				secretEnv: {
					BW_CLIENTID: acct.apiKey.clientId,
					BW_CLIENTSECRET: acct.apiKey.clientSecret
				}
			});
			loginOutput.fill(0);
		}
		// After an API key login the vault is still locked; otherwise one command does both.
		const keyOutput = await executeBw(
			stateDir,
			[...(acct.apiKey ? ['unlock'] : ['login', acct.email]), '--passwordenv', PASSWORD_ENV, '--raw'],
			{
				phase: acct.apiKey ? 'unlock' : 'login',
				stdoutBytes: SMALL_OUTPUT_LIMIT,
				secretEnv: { [PASSWORD_ENV]: acct.masterPassword }
			}
		);
		const key = keyOutput.toString('utf8').trim();
		keyOutput.fill(0);
		if (!key) throw new BwCliError('Vaultwarden bw login returned no session key');
		return { stateDir, key };
	} catch (error: unknown) {
		await removeDir(stateDir);
		throw error;
	}
}

/** Best effort: a cleanup failure must not mask the real result. */
async function removeDir(dir: string): Promise<void> {
	await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

// Idle logins, by sessionKey().
const idleSessions = new Map<string, Session>();
// bw keeps its state in plain files, so calls sharing a login take turns. This also
// makes concurrent first calls share one login instead of each opening their own.
const turns = new KeyedSerializer();

// A shutdown inside the idle minute must not leave vault copies in the temp directory.
process.once('exit', () => {
	for (const { stateDir } of idleSessions.values()) {
		try {
			rmSync(stateDir, { recursive: true, force: true });
		} catch {
			// nothing more can be done while exiting
		}
	}
});

/** How long an unused login is kept. 0 turns reuse off; unusable values mean a minute. */
function sessionIdleMs(): number {
	const raw = process.env[SESSION_IDLE_ENV]?.trim();
	return raw === '0' ? 0 : cliTimeoutMs(raw, 60_000);
}

/** The credentials are part of the key, so wrong ones can never ride on a valid login. */
function sessionKey(acct: Account): string {
	return createHash('sha256')
		.update(JSON.stringify([acct.server, acct.email, acct.masterPassword, acct.apiKey]))
		.digest('hex');
}

/** Takes an idle login out of the pool and syncs it, or returns null if there is none. */
async function takeSession(key: string): Promise<Session | null> {
	const session = idleSessions.get(key);
	if (!session) return null;
	idleSessions.delete(key);
	clearTimeout(session.idleTimer);
	try {
		const output = await executeBw(session.stateDir, ['sync'], {
			phase: 'sync',
			stdoutBytes: SMALL_OUTPUT_LIMIT,
			secretEnv: { BW_SESSION: session.key }
		});
		output.fill(0);
		return session;
	} catch {
		// Revoked or expired: log in again, which reports the cause if it persists.
		await removeDir(session.stateDir);
		return null;
	}
}

/** Returns a login to the pool, or deletes it if it is broken or reuse is off. */
async function releaseSession(key: string, session: Session): Promise<void> {
	const idleMs = sessionIdleMs();
	if (session.broken || idleMs === 0) {
		await removeDir(session.stateDir);
		return;
	}
	session.idleTimer = setTimeout(() => {
		idleSessions.delete(key);
		void removeDir(session.stateDir);
	}, idleMs);
	session.idleTimer.unref?.(); // never keeps the process alive
	idleSessions.set(key, session);
}

/** Runs `fn` with a logged-in, up-to-date session for the account. */
async function withSession<T>(acct: Account, fn: (session: Session) => Promise<T>): Promise<T> {
	const key = sessionKey(acct);
	return turns.run(key, async () => {
		const session = (await takeSession(key)) ?? (await openSession(acct));
		try {
			return await fn(session);
		} finally {
			await releaseSession(key, session);
		}
	});
}

/** Runs `bw list <what>` in the session and returns its JSON array of objects. */
async function list(session: Session, what: string, filter: string[] = []): Promise<JsonObject[]> {
	let output: Buffer;
	try {
		output = await executeBw(session.stateDir, ['list', what, ...filter], {
			phase: `${what} listing`,
			stdoutBytes: LIST_OUTPUT_LIMIT,
			secretEnv: { BW_SESSION: session.key }
		});
	} catch (error: unknown) {
		session.broken = true;
		throw error;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(output.toString('utf8'));
	} catch {
		throw new BwCliError('Vaultwarden bw returned invalid JSON');
	} finally {
		output.fill(0);
	}
	if (!Array.isArray(parsed) || parsed.some((e) => !asObject(e))) {
		throw new BwCliError('Vaultwarden bw returned an invalid JSON response');
	}
	return parsed as JsonObject[];
}

function asObject(value: unknown): JsonObject | null {
	return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : null;
}

function selectorName(selector: string): string {
	const name = typeof selector === 'string' ? selector.trim() : '';
	if (!name) throw new BwCliError('Vaultwarden folder or collection selector is empty');
	return name;
}

/** Finds the one folder or collection whose id or exact name is the selector. */
async function findScope(session: Session, selector: string): Promise<Scope> {
	const matches: Scope[] = [];
	for (const kind of ['folder', 'collection'] as const) {
		for (const entry of await list(session, `${kind}s`)) {
			// bw lists a "No Folder" pseudo-folder with a null id: not selectable, or a
			// typo'd setup could pull every unfiled login in the vault.
			if (typeof entry.id !== 'string' || !entry.id) continue;
			if (entry.id === selector) return { kind, id: entry.id };
			if (entry.name === selector) matches.push({ kind, id: entry.id });
		}
	}
	if (matches.length === 0) {
		throw new BwCliError('Vaultwarden has no folder or collection with the selected name or id');
	}
	if (matches.length > 1) {
		throw new BwCliError(
			'Vaultwarden has more than one folder or collection with the selected name; select it by id'
		);
	}
	return matches[0];
}

function inScope(item: JsonObject, scope: Scope): boolean {
	if (scope.kind === 'folder') return item.folderId === scope.id;
	return Array.isArray(item.collectionIds) && item.collectionIds.includes(scope.id);
}

/** A field's value, or null when the item does not have a usable one. */
function fieldValue(item: JsonObject, field: RefField): string | null {
	const value = field === 'notes' ? item.notes : asObject(item.login)?.[field];
	return typeof value === 'string' && value && !value.includes('\0') ? value : null;
}

/** Maps items to env vars. Every skipped item is logged, by name only. */
function bulkRecord(items: JsonObject[]): Record<string, string> {
	const result = Object.create(null) as Record<string, string>;
	for (const item of items) {
		const name = typeof item.name === 'string' ? item.name.trim() : '';
		// JSON.stringify keeps a control character in a name from forging log lines.
		const skip = (why: string) =>
			console.warn(`Vaultwarden bulk skipped item ${JSON.stringify(name)}: ${why}`);

		if (!ENV_NAME_RE.test(name)) {
			skip('not a valid environment variable name');
			continue;
		}
		if (DANGEROUS_KEYS.has(name)) {
			skip('reserved name');
			continue;
		}
		if (name in result) {
			skip('duplicate name, the first value is used');
			continue;
		}
		const value =
			item.type === ITEM_TYPE_LOGIN
				? fieldValue(item, 'password')
				: item.type === ITEM_TYPE_SECURE_NOTE
					? fieldValue(item, 'notes')
					: null;
		if (value === null) {
			skip('no password (login) or text (secure note)');
			continue;
		}
		result[name] = value;
	}
	return result;
}

/**
 * `bwv://ITEM[/FIELD]`. Only a known field name after the last "/" is taken as the
 * field, so an item whose own name contains a "/" still works.
 */
function parseReference(raw: string): { item: string; field: RefField } | null {
	const rest = stripSurroundingQuotes(raw).slice(BWV_PREFIX.length);
	const slash = rest.lastIndexOf('/');
	const field = REF_FIELDS.find((f) => f === rest.slice(slash + 1));
	const item = slash >= 0 && field ? rest.slice(0, slash) : rest;
	if (!item || item.endsWith('/')) return null;
	return { item, field: (slash >= 0 && field) || 'password' };
}

/**
 * Resolves references against an item list. A malformed reference is logged and left
 * as it is; a well-formed one that finds no single item or value is returned in
 * `misses`, which the callers refuse rather than let the literal reach a container.
 */
function lookupRefs(items: JsonObject[], refs: string[], logPrefix: string): { resolved: Map<string, string>; misses: string[] } {
	const resolved = new Map<string, string>();
	const misses: string[] = [];
	const prefix = logPrefix ? `${logPrefix} ` : '';
	for (const raw of new Set(refs)) {
		const skip = (why: string) => {
			console.warn(`${prefix}Vaultwarden reference ${JSON.stringify(raw)} did not resolve: ${why}`);
			misses.push(`${JSON.stringify(raw)} (${why})`);
		};

		const ref = parseReference(raw);
		if (!ref) {
			console.warn(`${prefix}Vaultwarden reference ${JSON.stringify(raw)} did not resolve: expected bwv://ITEM[/FIELD]`);
			continue;
		}
		const byId = items.filter((i) => i.id === ref.item);
		const matches = byId.length ? byId : items.filter((i) => i.name === ref.item);
		if (matches.length !== 1) {
			// Guessing between same-named logins could inject the wrong credential.
			skip(matches.length ? 'several items have this name, use the item id' : 'no such item');
			continue;
		}
		const value = fieldValue(matches[0], ref.field);
		if (value === null) {
			skip(`the item has no ${ref.field}`);
			continue;
		}
		resolved.set(raw, value);
	}
	return { resolved, misses };
}

/** The resolved references, or an error naming every one that did not resolve. */
function refsOrThrow({ resolved, misses }: { resolved: Map<string, string>; misses: string[] }): Map<string, string> {
	if (misses.length > 0) throw new BwCliError(`Vaultwarden could not resolve ${misses.join(', ')}`);
	return resolved;
}

function sanitized(error: unknown): BwCliError {
	return error instanceof BwCliError ? error : new BwCliError('Vaultwarden bw operation failed');
}

export const vaultwardenProvider: SecretProvider<VaultwardenConfig> = {
	type: 'vaultwarden',
	label: 'Vaultwarden',
	supportsReferences: true,
	supportsBulk: true,

	isReference(value: unknown): value is string {
		return typeof value === 'string' && stripSurroundingQuotes(value).startsWith(BWV_PREFIX);
	},

	async testConnection(config: VaultwardenConfig): Promise<TestConnectionResult> {
		try {
			// Listing folders proves the session key decrypts the vault, not just that
			// the login was accepted.
			await withSession(account(config), (session) => list(session, 'folders'));
			return { ok: true };
		} catch (error: unknown) {
			return { ok: false, error: sanitized(error).message };
		}
	},

	async resolveSecretReferences(
		config: VaultwardenConfig,
		refs: string[],
		logPrefix = ''
	): Promise<Map<string, string>> {
		if (refs.length === 0) return new Map();
		try {
			// One listing for the whole batch: every bw start costs a second or so.
			const items = await withSession(account(config), (session) => list(session, 'items'));
			return refsOrThrow(lookupRefs(items, refs, logPrefix));
		} catch (error: unknown) {
			throw sanitized(error);
		}
	},

	async resolveBulk(config: VaultwardenConfig, selector: string): Promise<Record<string, string>> {
		try {
			const name = selectorName(selector);
			return await withSession(account(config), async (session) => {
				const scope = await findScope(session, name);
				const items = await list(session, 'items', [`--${scope.kind}id`, scope.id]);
				// Filtered again here: if bw ever ignored the flag, the whole vault would
				// otherwise be injected into the stack.
				return bulkRecord(items.filter((item) => inScope(item, scope)));
			});
		} catch (error: unknown) {
			throw sanitized(error);
		}
	},

	async resolveCombined(
		config: VaultwardenConfig,
		selector: string | undefined,
		refs: string[],
		logPrefix = ''
	): Promise<{ bulk: Record<string, string>; refs: Map<string, string> }> {
		try {
			const name = selector ? selectorName(selector) : undefined;
			return await withSession(account(config), async (session) => {
				const scope = name ? await findScope(session, name) : undefined;
				const items = await list(session, 'items');
				return {
					bulk: scope ? bulkRecord(items.filter((item) => inScope(item, scope))) : {},
					refs: refsOrThrow(lookupRefs(items, refs, logPrefix))
				};
			});
		} catch (error: unknown) {
			throw sanitized(error);
		}
	}
};
