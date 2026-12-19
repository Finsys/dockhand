import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unpackTar } from 'modern-tar';
import {
	buildSftpRepository,
	isSftpRepository,
	parseSftpRepository,
	validateSftpCredentials,
	validateSftpRepository,
} from '../../src/lib/shared/sftp-repository';
import { validateRepositoryForSave } from '../../src/lib/server/backups/helpers';
import {
	applyNssWrapperForSftp,
	buildSftpCredentialEntries,
	buildSftpResticOptionArgs,
	classifySftpKeygenExecutionError,
	extractKeygenReason,
	normalizeSftpPrivateKey,
	SFTP_HELPER_KNOWN_HOSTS_FILE,
	SFTP_HELPER_PRIVATE_KEY_FILE,
	sftpResticPreamble,
	validateSftpPrivateKey,
	withSftpCredentialFiles,
} from '../../src/lib/server/backups/sftp';
import { buildTar } from '../../src/lib/server/backups/tar';
import { prepareBackupDestinationResponse } from '../../src/lib/server/backups/destination-response';

const PRIVATE_KEY = generateKeyPairSync('rsa', {
	modulusLength: 1024,
	privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
	publicKeyEncoding: { type: 'spki', format: 'pem' },
}).privateKey;
const KNOWN_HOSTS = '[backup.example.com]:2222 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestOnly\n';
const REPOSITORY = 'sftp://backup@backup.example.com:2222//srv/restic';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('SFTP repository syntax', () => {
	it('builds and parses a native SFTP URL with a custom port and absolute path', () => {
		const repository = buildSftpRepository({
			username: 'backup',
			host: 'backup.example.com',
			port: '2222',
			path: '/srv/restic',
		});
		assert.equal(repository, REPOSITORY);
		assert.deepEqual(parseSftpRepository(repository), {
			username: 'backup',
			host: 'backup.example.com',
			port: '2222',
			path: '/srv/restic',
		});
	});

	it('uses the default SSH port implicitly and preserves relative paths', () => {
		const repository = buildSftpRepository({
			username: 'backup',
			host: 'backup.example.com',
			port: '22',
			path: 'restic',
		});
		assert.equal(repository, 'sftp://backup@backup.example.com/restic');
		assert.equal(parseSftpRepository(repository)?.path, 'restic');
		assert.equal(parseSftpRepository(repository)?.port, '22');
	});

	it('uses the account home directory when the repository path is empty', () => {
		const repository = buildSftpRepository({
			username: 'backup',
			host: 'backup.example.com',
			port: '22',
			path: '',
		});
		assert.equal(repository, 'sftp://backup@backup.example.com/.');
		assert.equal(parseSftpRepository(repository)?.path, '');
		assert.equal(validateSftpRepository(repository), null);
		assert.equal(validateSftpRepository('sftp://backup@backup.example.com/'), null);
	});

	it('accepts restic traditional syntax, including domain-confined users', () => {
		assert.deepEqual(parseSftpRepository('sftp:user@domain@host:/repo'), {
			username: 'user@domain',
			host: 'host',
			port: '22',
			path: '/repo',
		});
	});

	it('rejects passwords, invalid ports, missing users, and tilde paths', () => {
		assert.match(validateSftpRepository('sftp://user:password@host/repo') ?? '', /passwords/);
		assert.notEqual(validateSftpRepository('sftp://user@host:99999/repo'), null);
		assert.match(validateSftpRepository('sftp://host/repo') ?? '', /username/);
		assert.match(validateSftpRepository('sftp:user@host:~/repo') ?? '', /instead of ~/);
	});

	it('is admitted by shared repository validation but still receives the host SSRF guard', () => {
		assert.equal(isSftpRepository(REPOSITORY), true);
		assert.equal(validateRepositoryForSave(REPOSITORY), null);
		assert.match(validateRepositoryForSave('sftp://backup@127.0.0.1:2222//srv/restic') ?? '', /not allowed/);
	});

	// The URL parser canonicalises an IPv4 host only for a special scheme (http, https),
	// so for sftp: the policy has to recognise every spelling a resolver accepts.
	it('blocks every spelling of a loopback or metadata host', () => {
		for (const host of ['2130706433', '127.1', '017700000001', '0x7f.0.0.1', '2852039166']) {
			assert.match(
				validateRepositoryForSave(`sftp://backup@${host}//srv/restic`) ?? '',
				/not allowed/,
				`expected ${host} to be blocked`
			);
		}
		// The legacy form is parsed without new URL(), so it is covered separately.
		assert.match(validateRepositoryForSave('sftp:backup@2130706433:/srv/restic') ?? '', /not allowed/);
	});

	// Over-blocking would break the ordinary self-hosted case, so the allowed side is
	// asserted too: a guard that blocked everything would pass the test above.
	it('still admits a LAN address, a hostname and an IPv6 literal', () => {
		for (const host of ['192.168.1.7', '10.0.0.5', 'nas.local', '[fd00::1]']) {
			assert.equal(
				validateRepositoryForSave(`sftp://backup@${host}//srv/restic`),
				null,
				`expected ${host} to be allowed`
			);
		}
	});

	it('rejects a host that would reach ssh as an option', () => {
		assert.match(validateRepositoryForSave('sftp://backup@-oSomeOption//srv/restic') ?? '', /cannot start with/);
		assert.match(validateRepositoryForSave('sftp:backup@-x:/srv/restic') ?? '', /cannot start with/);
	});
});

describe('SFTP credential validation and edit semantics', () => {
	it('requires both the private key and verified known_hosts data on create', () => {
		assert.match(validateSftpCredentials({ repository: REPOSITORY }) ?? '', /private key/);
		assert.match(validateSftpCredentials({ repository: REPOSITORY, sshPrivateKey: PRIVATE_KEY }) ?? '', /known_hosts/);
		assert.equal(validateSftpCredentials({
			repository: REPOSITORY,
			sshPrivateKey: PRIVATE_KEY,
			sshKnownHosts: KNOWN_HOSTS,
		}), null);
	});

	it('supports keep and replace while rejecting a clear that would leave SFTP unverified', () => {
		assert.equal(validateSftpCredentials({
			repository: REPOSITORY,
			hasStoredSshPrivateKey: true,
			hasStoredSshKnownHosts: true,
		}), null);
		assert.equal(validateSftpCredentials({
			repository: REPOSITORY,
			sshPrivateKey: PRIVATE_KEY,
			sshKnownHosts: KNOWN_HOSTS,
			hasStoredSshPrivateKey: true,
			hasStoredSshKnownHosts: true,
		}), null);
		assert.match(validateSftpCredentials({
			repository: REPOSITORY,
			sshPrivateKey: '',
			hasStoredSshPrivateKey: true,
			hasStoredSshKnownHosts: true,
		}) ?? '', /private key/);
	});

	it('allows an explicit clear after switching to a non-SFTP backend', () => {
		assert.equal(validateSftpCredentials({
			repository: 's3:https://s3.example.com/bucket',
			sshPrivateKey: '',
			sshKnownHosts: '',
			hasStoredSshPrivateKey: true,
			hasStoredSshKnownHosts: true,
		}), null);
	});

	// ssh-keygen is NOT installed in the unit-test image, so the verdict is injected
	// rather than taken from the host: what is under test here is how the result is
	// read, not whether this machine has OpenSSH. The real binary is exercised by the
	// SFTP smoke test.
	it('normalizes line endings and reads the OpenSSH verdict', () => {
		const accepts = () => ({ status: 0 });
		const rejects = () => ({ status: 255, stderr: 'invalid format' });
		const written: string[] = [];
		const record = ((path: unknown, data: unknown) => {
			written.push(String(data));
		}) as unknown as typeof writeFileSync;

		const crlfWithoutFinalNewline = PRIVATE_KEY.trimEnd().replace(/\r?\n/g, '\r\n');
		assert.equal(validateSftpPrivateKey(crlfWithoutFinalNewline, record, accepts), null);
		// The key reaches ssh-keygen normalised, whatever line endings were pasted in.
		assert.equal(written[0], PRIVATE_KEY);
		assert.equal(normalizeSftpPrivateKey(crlfWithoutFinalNewline), PRIVATE_KEY);

		const logs: string[] = [];
		assert.match(
			validateSftpPrivateKey('-----BEGIN OPENSSH PRIVATE KEY-----\ninvalid\n-----END OPENSSH PRIVATE KEY-----', record, rejects, (m) => logs.push(m)) ?? '',
			/invalid or unsupported/
		);
		// The raw ssh-keygen output is logged server-side so the real reason is visible even
		// though the client message is sanitized (closes the "nothing in the logs" gap).
		assert.ok(logs.some((l) => l.includes('ssh-keygen rejected') && l.includes('invalid format')));
	});

	// ssh-keygen writes `Load key "<path>": <reason>`. The user sees <reason> so they can
	// act on it, but never the server-side temp path embedded in the line.
	it('surfaces the ssh-keygen reason without the temp-file path', () => {
		assert.equal(
			extractKeygenReason('Load key "/tmp/dockhand-sftp-key-abc/id": invalid format'),
			'invalid format'
		);
		// Last meaningful line wins; warnings above it are ignored.
		assert.equal(
			extractKeygenReason('some warning\nLoad key "/tmp/x/id": error in libcrypto\n'),
			'error in libcrypto'
		);
		// A line that is not the ssh-keygen shape is dropped, so no path can leak through.
		assert.equal(extractKeygenReason('Permissions 0644 for /tmp/x/id are too open.'), null);
		assert.equal(extractKeygenReason(''), null);

		// Fallback: ssh-keygen sometimes prints the reason WITHOUT the `Load key` prefix
		// (e.g. a bare libcrypto line). A known, path-free reason is still surfaced.
		assert.equal(extractKeygenReason('error in libcrypto'), 'error in libcrypto');
		// But a standalone line carrying a path is never surfaced.
		assert.equal(extractKeygenReason('error in libcrypto reading /tmp/x/id'), null);

		const noop = () => {};
		const rejectsWithPath = () => ({
			status: 255,
			stderr: 'Load key "/tmp/dockhand-sftp-key-abc/id": invalid format',
		});
		const message = validateSftpPrivateKey(
			'-----BEGIN OPENSSH PRIVATE KEY-----\ninvalid\n-----END OPENSSH PRIVATE KEY-----',
			writeFileSync,
			rejectsWithPath,
			noop
		) ?? '';
		assert.match(message, /invalid or unsupported by OpenSSH: invalid format/);
		assert.doesNotMatch(message, /tmp|dockhand-sftp-key/);
	});

	it('reports a passphrase-protected key distinctly', () => {
		const noop = () => {};
		const passphrase = () => ({ status: 255, stderr: 'Load key: incorrect passphrase supplied' });
		assert.match(validateSftpPrivateKey(PRIVATE_KEY, writeFileSync, passphrase, noop) ?? '', /must not be passphrase-protected/);
	});

	it('distinguishes ssh-keygen timeout, missing binary, and other execution failures', () => {
		assert.match(classifySftpKeygenExecutionError(Object.assign(new Error(), { code: 'ETIMEDOUT' })), /timed out/);
		assert.match(classifySftpKeygenExecutionError(Object.assign(new Error(), { code: 'ENOENT' })), /unavailable/);
		assert.match(classifySftpKeygenExecutionError(Object.assign(new Error(), { code: 'EACCES' })), /could not be validated/);
	});

	it('logs the raw error when ssh-keygen cannot run at all', () => {
		const logs: string[] = [];
		const cannotRun = () => ({ error: Object.assign(new Error('spawnSync ssh-keygen ENOENT'), { code: 'ENOENT' }) });
		assert.match(validateSftpPrivateKey(PRIVATE_KEY, writeFileSync, cannotRun, (m) => logs.push(m)) ?? '', /unavailable/);
		assert.ok(logs.some((l) => l.includes('could not run ssh-keygen') && l.includes('ENOENT')));
	});

	it('removes the validation directory when writing the key fails', () => {
		let temporaryDirectory = '';
		assert.throws(
			() => validateSftpPrivateKey(PRIVATE_KEY, (path) => {
				temporaryDirectory = dirname(path.toString());
				throw new Error('simulated validation write failure');
			}),
			/simulated validation write failure/
		);
		assert.equal(existsSync(temporaryDirectory), false);
	});
});

describe('SFTP runtime credential materialization', () => {
	const createdPaths: string[] = [];
	afterEach(() => {
		for (const path of createdPaths.splice(0)) assert.equal(existsSync(path), false);
	});

	it('writes local credentials as 0600 files and removes them after use', async () => {
		await withSftpCredentialFiles(
			REPOSITORY,
			{ privateKey: PRIVATE_KEY, knownHosts: KNOWN_HOSTS },
			async (files) => {
				assert.notEqual(files, null);
				createdPaths.push(files!.privateKeyPath, files!.knownHostsPath);
				assert.equal(statSync(files!.privateKeyPath).mode & 0o777, 0o600);
				assert.equal(statSync(files!.knownHostsPath).mode & 0o777, 0o600);
				assert.equal(readFileSync(files!.privateKeyPath, 'utf8'), PRIVATE_KEY);
				assert.equal(readFileSync(files!.knownHostsPath, 'utf8'), KNOWN_HOSTS);
			}
		);
	});

	it('does not rerun OpenSSH validation while materializing a previously validated key', async () => {
		const storedKey = 'stored-key-that-was-validated-on-save\n';
		await withSftpCredentialFiles(
			REPOSITORY,
			{ privateKey: storedKey, knownHosts: KNOWN_HOSTS },
			async (files) => {
				assert.equal(readFileSync(files!.privateKeyPath, 'utf8'), storedKey);
			}
		);
		assert.equal(
			buildSftpCredentialEntries(REPOSITORY, { privateKey: storedKey, knownHosts: KNOWN_HOSTS })[0].content.toString(),
			storedKey
		);
	});

	it('removes the temporary directory when writing credentials fails', async () => {
		let temporaryDirectory = '';
		let writes = 0;
		await assert.rejects(
			withSftpCredentialFiles(
				REPOSITORY,
				{ privateKey: PRIVATE_KEY, knownHosts: KNOWN_HOSTS },
				async () => undefined,
				(path, data, options) => {
					temporaryDirectory = dirname(path.toString());
					writes += 1;
					if (writes === 2) throw new Error('simulated write failure');
					writeFileSync(path, data, options);
				}
			),
			/simulated write failure/
		);
		assert.equal(existsSync(temporaryDirectory), false);
	});

	it('builds strict public-key-only SSH options without embedding credential contents', () => {
		const args = buildSftpResticOptionArgs(REPOSITORY, {
			privateKeyPath: '/tmp/key',
			knownHostsPath: '/tmp/known_hosts',
		});
		const rendered = args.join(' ');
		assert.ok(rendered.includes('StrictHostKeyChecking=yes'));
		assert.ok(rendered.includes('UserKnownHostsFile=/tmp/known_hosts'));
		assert.ok(rendered.includes('GlobalKnownHostsFile=/dev/null'));
		assert.ok(rendered.includes('PasswordAuthentication=no'));
		assert.ok(rendered.includes('KbdInteractiveAuthentication=no'));
		assert.ok(rendered.includes('IdentityAgent=none'));
		assert.ok(rendered.includes('ForwardAgent=no'));
		assert.ok(!rendered.includes('StrictHostKeyChecking=no'));
		assert.ok(!rendered.includes(PRIVATE_KEY));
		assert.ok(!rendered.includes(KNOWN_HOSTS));
	});

	it('injects the same options into every scripted helper restic call', () => {
		const preamble = sftpResticPreamble(REPOSITORY, {
			privateKeyPath: SFTP_HELPER_PRIVATE_KEY_FILE,
			knownHostsPath: SFTP_HELPER_KNOWN_HOSTS_FILE,
		});
		assert.ok(preamble.includes('restic() { command restic'));
		assert.ok(preamble.includes('StrictHostKeyChecking=yes'));
		assert.ok(preamble.includes('"$@"'));
	});

	it('packs helper credentials with 0600 modes and no environment-value indirection', async () => {
		const entries = buildSftpCredentialEntries(REPOSITORY, {
			privateKey: PRIVATE_KEY,
			knownHosts: KNOWN_HOSTS,
		});
		assert.deepEqual(entries.map((entry) => entry.path), [
			SFTP_HELPER_PRIVATE_KEY_FILE,
			SFTP_HELPER_KNOWN_HOSTS_FILE,
		]);
		const unpacked = await unpackTar(await buildTar(entries, 1000));
		assert.deepEqual(unpacked.map((entry) => entry.header.mode), [0o600, 0o600]);
	});

	it('is a no-op for non-SFTP repositories', async () => {
		await withSftpCredentialFiles(
			's3:https://s3.example.com/bucket',
			{ privateKey: null, knownHosts: null },
			async (files) => assert.equal(files, null)
		);
		assert.deepEqual(buildSftpCredentialEntries(
			's3:https://s3.example.com/bucket',
			{ privateKey: null, knownHosts: null }
		), []);
	});
});

// restic spawns `ssh` for the sftp backend, which aborts with "No user exists for uid X"
// when the host process UID has no /etc/passwd entry (TrueNAS apps run as UID 568).
// buildResticEnv drops LD_PRELOAD from its allowlist, so the libnss_wrapper shim has to be
// re-applied to a LOCAL restic run's env - but only for SFTP (no other backend forks ssh).
describe('the SFTP ssh-subprocess passwd shim', () => {
	const WRAP = { LD_PRELOAD: '/usr/lib/libnss_wrapper.so', NSS_WRAPPER_PASSWD: '/tmp/p', NSS_WRAPPER_GROUP: '/tmp/g' };
	// Stands in for applyNssWrapperEnv: records that it ran and merges the shim vars.
	const makeApply = (calls: number[]) => (env: Record<string, string>) => {
		calls.push(1);
		return { ...env, ...WRAP };
	};

	it('applies the shim to a local SFTP run so the ssh it spawns can resolve the UID', () => {
		const calls: number[] = [];
		const out = applyNssWrapperForSftp(REPOSITORY, { PATH: '/usr/bin', RESTIC_REPOSITORY: REPOSITORY }, makeApply(calls));
		assert.equal(calls.length, 1);
		assert.equal(out.LD_PRELOAD, WRAP.LD_PRELOAD);
		assert.equal(out.NSS_WRAPPER_PASSWD, WRAP.NSS_WRAPPER_PASSWD);
		assert.equal(out.NSS_WRAPPER_GROUP, WRAP.NSS_WRAPPER_GROUP);
		assert.equal(out.PATH, '/usr/bin');
	});

	it('also matches the restic traditional SFTP syntax (no scheme slashes)', () => {
		const calls: number[] = [];
		applyNssWrapperForSftp('sftp:backup@host:/srv/restic', { PATH: '/usr/bin' }, makeApply(calls));
		assert.equal(calls.length, 1);
	});

	// No other backend forks ssh, so the shim (and its LD_PRELOAD) must not touch their env.
	it('never runs for a non-SFTP backend', () => {
		for (const repo of [
			's3:https://s3.example.com/bucket',
			'b2:bucket:/restic',
			'/var/lib/dockhand/local-repo',
			'rest:https://restic.example.com/',
		]) {
			const calls: number[] = [];
			const out = applyNssWrapperForSftp(repo, { PATH: '/usr/bin' }, makeApply(calls));
			assert.equal(calls.length, 0, `${repo} must not invoke the shim`);
			assert.equal('LD_PRELOAD' in out, false, `${repo} env must stay free of LD_PRELOAD`);
		}
	});

	// With the real applyNssWrapperEnv the test image resolves its own UID, so the shim is a
	// no-op: the env must pass through unchanged, never crash, for an SFTP repo on a normal host.
	it('passes the env through unchanged when the UID already resolves (default apply)', () => {
		const env = { PATH: '/usr/bin', RESTIC_REPOSITORY: REPOSITORY };
		const out = applyNssWrapperForSftp(REPOSITORY, { ...env });
		assert.equal(out.PATH, '/usr/bin');
		assert.equal(out.RESTIC_REPOSITORY, REPOSITORY);
	});
});

describe('SFTP secret persistence and response surfaces', () => {
	it('allows extensionless OpenSSH key and known_hosts files in the upload picker', () => {
		const modalSource = readFileSync(join(root, 'src/routes/settings/backups/DestinationModal.svelte'), 'utf8');
		assert.match(modalSource, /accept=\{field\.accept\}/);
		assert.doesNotMatch(modalSource, /accept:\s*['"][^'"]*(?:\.pem|\.known_hosts)/);
	});

	it('shows stored-secret guidance and uses the SFTP server icon', () => {
		const modalSource = readFileSync(join(root, 'src/routes/settings/backups/DestinationModal.svelte'), 'utf8');
		const backupUtils = readFileSync(join(root, 'src/lib/utils/backup.ts'), 'utf8');
		// UI texts live in the message catalogue; the English source text is what this check pins.
		const en = JSON.parse(readFileSync(join(root, 'src/lib/i18n/messages/en.json'), 'utf8'));
		assert.match(modalSource, /m\.settings_backups_ssh_key_stored_placeholder\(\)/);
		assert.match(en.settings_backups_ssh_key_stored_placeholder, /an SSH private key is stored - leave blank to keep it/);
		assert.match(backupUtils, /repository\.startsWith\('sftp:'\)\) return Server/);
	});

	it('encrypts both dedicated fields', () => {
		const dbSource = readFileSync(join(root, 'src/lib/server/db.ts'), 'utf8');
		assert.match(dbSource, /sshPrivateKey:\s*data\.sshPrivateKey\s*\?\s*encrypt\(data\.sshPrivateKey\)/);
		assert.match(dbSource, /sshKnownHosts:\s*data\.sshKnownHosts\s*\?\s*encrypt\(data\.sshKnownHosts\)/);
		assert.match(dbSource, /decryptStrict\(dest\.sshPrivateKey\)/);
		assert.match(dbSource, /decryptStrict\(dest\.sshKnownHosts\)/);
	});

	it('serializes list, viewer, and editor responses without leaking the private key', () => {
		const stored = {
			id: 42,
			name: 'SFTP',
			password: 'encrypted-password',
			envVars: 'encrypted-env',
			cacert: 'encrypted-ca',
			tlsClientCert: 'encrypted-client-cert',
			sshPrivateKey: 'encrypted-private-key',
			sshKnownHosts: 'encrypted-known-hosts'
		};

		const listOrViewer = prepareBackupDestinationResponse(stored);
		assert.equal('password' in listOrViewer, false);
		assert.equal('envVars' in listOrViewer, false);
		assert.equal('cacert' in listOrViewer, false);
		assert.equal('tlsClientCert' in listOrViewer, false);
		assert.equal('sshPrivateKey' in listOrViewer, false);
		assert.equal('sshKnownHosts' in listOrViewer, false);
		assert.equal(listOrViewer.hasSshPrivateKey, true);
		assert.equal(listOrViewer.hasSshKnownHosts, true);

		const editor = prepareBackupDestinationResponse(stored, {
			envVars: { AWS_ACCESS_KEY_ID: 'public-id' },
			sshKnownHosts: KNOWN_HOSTS
		});
		assert.equal('password' in editor, false);
		assert.equal('sshPrivateKey' in editor, false);
		assert.deepEqual(editor.envVars, { AWS_ACCESS_KEY_ID: 'public-id' });
		assert.equal(editor.sshKnownHosts, KNOWN_HOSTS);
	});

	it('populates known_hosts for editing without resubmitting unchanged data', () => {
		const modalSource = readFileSync(join(root, 'src/routes/settings/backups/DestinationModal.svelte'), 'utf8');
		assert.match(modalSource, /fields\.sshKnownHosts = destination\.sshKnownHosts \?\? ''/);
		assert.match(modalSource, /formFields\.sshKnownHosts \?\? ''\) !== initialSshKnownHosts/);
	});

	it('ships OpenSSH in both helper variants and both database migrations', () => {
		assert.match(readFileSync(join(root, 'Dockerfile.backup'), 'utf8'), /openssh-client/);
		assert.match(readFileSync(join(root, 'Dockerfile.backup.baseline'), 'utf8'), /openssh-client/);
		for (const migration of [
			'drizzle/0019_add_backup_sftp.sql',
			'drizzle-pg/0019_add_backup_sftp.sql',
		]) {
			const source = readFileSync(join(root, migration), 'utf8');
			assert.match(source, /ssh_private_key/);
			assert.match(source, /ssh_known_hosts/);
		}
	});
});

/**
 * An empty private key means "not supplied", not "malformed".
 *
 * A non-SFTP destination sends the field blank, so forking ssh-keygen on it refuses a
 * test that has nothing to do with SSH - validateSftpPrivateKey('') DOES return an
 * error, which is why every route has to check for content before calling it.
 */
describe('the empty-private-key contract', () => {
	it('validation rejects an empty key, so callers must not pass one', () => {
		// ssh-keygen refuses an empty file; injected, since the test image has no OpenSSH.
		const rejects = () => ({ status: 255, stderr: 'invalid format' });
		const noop = () => {};
		assert.match(validateSftpPrivateKey('', writeFileSync, rejects, noop) ?? '', /invalid or unsupported/);
		assert.match(validateSftpPrivateKey('   ', writeFileSync, rejects, noop) ?? '', /invalid or unsupported/);
	});

	// All three routes that accept the field gate on `.trim()` before validating. The
	// handlers pull in the DB layer, so the shared condition is asserted at source.
	it('create, update and the inline test all gate on a non-blank key', () => {
		const routes = [
			'src/routes/api/backup/destinations/+server.ts',
			'src/routes/api/backup/destinations/[id]/+server.ts',
			'src/routes/api/backup/destinations/test/+server.ts'
		];
		for (const route of routes) {
			const src = readFileSync(route, 'utf8');
			assert.match(
				src,
				/typeof body\.sshPrivateKey === 'string' && body\.sshPrivateKey\.trim\(\)/,
				`${route} must require a non-blank key before validating it`
			);
		}
	});
});
