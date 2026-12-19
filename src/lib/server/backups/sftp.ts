import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { isSftpRepository } from '$lib/shared/sftp-repository';
import { applyNssWrapperEnv } from '../nss-wrapper';
import { shellQuote } from './restic-script';
import type { TarEntry } from './tar';

export interface SftpCredentials {
	privateKey: string | null;
	knownHosts: string | null;
}

export interface SftpCredentialFiles {
	privateKeyPath: string;
	knownHostsPath: string;
}

export const SFTP_HELPER_PRIVATE_KEY_FILE = '/tmp/dockhand-sftp/id';
export const SFTP_HELPER_KNOWN_HOSTS_FILE = '/tmp/dockhand-sftp/known_hosts';

export function normalizeSftpPrivateKey(privateKey: string): string {
	return `${privateKey.replace(/\r\n?/g, '\n').trimEnd()}\n`;
}

export function classifySftpKeygenExecutionError(error: NodeJS.ErrnoException): string {
	if (error.code === 'ETIMEDOUT') return 'SSH private key validation timed out';
	if (error.code === 'ENOENT') return 'SSH private key could not be validated because OpenSSH ssh-keygen is unavailable';
	return 'SSH private key could not be validated with OpenSSH';
}

/** The subset of spawnSync's result this validation reads. */
export interface KeygenResult {
	error?: NodeJS.ErrnoException;
	status?: number | null;
	stderr?: string;
}

// Reason phrases ssh-keygen prints without the `Load key "<path>":` prefix (e.g. from
// libcrypto). They carry no path, so they are safe to surface to the UI. Matched
// case-insensitively as a whole-line fallback when the `Load key` line is absent.
const STANDALONE_KEYGEN_REASONS = [
	'error in libcrypto',
	'invalid format',
	'incorrect passphrase supplied to decrypt private key',
	'unsupported key type',
	'key is not encrypted'
];

/**
 * Pull the human reason out of ssh-keygen's stderr for the user, dropping the temp-file
 * path it embeds. ssh-keygen usually writes `Load key "<path>": <reason>`; we keep <reason>
 * only, so the server-side temp path never reaches the UI. If that shape is absent, a
 * known standalone reason line is surfaced instead. Any line that still mentions a path is
 * never returned (the full stderr is in the server log for the rest).
 */
export function extractKeygenReason(stderr: string): string | null {
	const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
	for (const line of [...lines].reverse()) {
		const match = line.match(/^Load key "[^"]*":\s*(.+)$/);
		if (match) return match[1].trim();
	}
	for (const line of [...lines].reverse()) {
		const lower = line.toLowerCase();
		const hit = STANDALONE_KEYGEN_REASONS.find((r) => lower.includes(r));
		// Only surface a line that carries no filesystem path (avoid leaking the temp path).
		if (hit && !line.includes('/')) return line;
	}
	return null;
}

/** Run ssh-keygen against a key file. Injectable so a test needs no OpenSSH present. */
export type RunKeygen = (privateKeyPath: string) => KeygenResult;

const runKeygenWithOpenSsh: RunKeygen = (privateKeyPath) =>
	// ssh-keygen calls getpwuid() and aborts with "No user exists for uid XXXX" when the
	// process UID has no /etc/passwd entry (e.g. TrueNAS apps run as UID 568).
	// applyNssWrapperEnv merges a synthetic-passwd shim (libnss_wrapper) onto the inherited
	// env, which must be kept so the child still has PATH to find ssh-keygen; it is a no-op
	// when the UID already resolves.
	spawnSync('ssh-keygen', ['-y', '-P', '', '-f', privateKeyPath], {
		encoding: 'utf8',
		timeout: 5000,
		env: applyNssWrapperEnv({ ...process.env } as Record<string, string>)
	});

export function validateSftpPrivateKey(
	privateKey: string,
	writeFile: typeof writeFileSync = writeFileSync,
	runKeygen: RunKeygen = runKeygenWithOpenSsh,
	// The UI message is deliberately sanitized (no temp path), so when the key is rejected
	// the full OpenSSH output is logged here instead - that is the detail a reporter needs
	// and the reason it was previously "nothing in the logs".
	log: (msg: string) => void = (m) => console.warn(m)
): string | null {
	const dir = mkdtempSync(join(tmpdir(), 'dockhand-sftp-key-'));
	try {
		const privateKeyPath = join(dir, 'id');
		writeFile(privateKeyPath, normalizeSftpPrivateKey(privateKey), { mode: 0o600 });
		const result = runKeygen(privateKeyPath);
		if (result.error) {
			log(`[Backups] SSH private key validation could not run ssh-keygen: ${result.error.code ?? ''} ${result.error.message}`.trim());
			return classifySftpKeygenExecutionError(result.error);
		}
		if (result.status === 0) return null;
		const stderr = result.stderr ?? '';
		// The raw ssh-keygen output (exit status + stderr) goes to the server log so the real
		// reason is visible, even though the client message stays sanitized.
		log(`[Backups] ssh-keygen rejected the SSH private key (exit ${result.status}): ${stderr.trim() || '(no stderr)'}`);
		const lower = stderr.toLowerCase();
		if (lower.includes('incorrect passphrase') || lower.includes('bad passphrase')) {
			return 'SSH private key must not be passphrase-protected';
		}
		const reason = extractKeygenReason(stderr);
		return reason
			? `SSH private key is invalid or unsupported by OpenSSH: ${reason}`
			: 'SSH private key is invalid or unsupported by OpenSSH';
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function requireSftpCredentials(repository: string, credentials: SftpCredentials): void {
	if (!isSftpRepository(repository)) return;
	if (!credentials.privateKey?.trim()) throw new Error('SFTP destination is missing its SSH private key');
	if (!credentials.knownHosts?.trim()) throw new Error('SFTP destination is missing its verified SSH known_hosts data');
}

function buildSshArgs(files: SftpCredentialFiles): string {
	const args = [
		'-F', '/dev/null',
		'-i', files.privateKeyPath,
		'-o', `UserKnownHostsFile=${files.knownHostsPath}`,
		'-o', 'GlobalKnownHostsFile=/dev/null',
		'-o', 'StrictHostKeyChecking=yes',
		'-o', 'UpdateHostKeys=no',
		'-o', 'BatchMode=yes',
		'-o', 'NumberOfPasswordPrompts=0',
		'-o', 'PasswordAuthentication=no',
		'-o', 'KbdInteractiveAuthentication=no',
		'-o', 'PreferredAuthentications=publickey',
		'-o', 'IdentitiesOnly=yes',
		'-o', 'IdentityAgent=none',
		'-o', 'ForwardAgent=no',
	];
	return args.map(shellQuote).join(' ');
}

/** Merge env vars into `env` that make the current UID resolvable for a spawned OpenSSH
 * tool. Injectable so a test needs no libnss_wrapper present. */
export type ApplyNssWrapper = (env: Record<string, string>) => Record<string, string>;

/**
 * For a LOCAL restic run of an SFTP repo, restic spawns `ssh`, which calls getpwuid() and
 * aborts with "No user exists for uid XXXX" when the process UID has no /etc/passwd entry
 * (Docker --user, TrueNAS apps run as UID 568). buildResticEnv drops LD_PRELOAD from its
 * allowlist, so the libnss_wrapper shim has to be re-applied here, from the trusted process
 * side (never destination env vars). A no-op for every non-SFTP backend (none spawn ssh)
 * and when the UID already resolves. Mutates and returns `env`.
 */
export function applyNssWrapperForSftp(
	repository: string,
	env: Record<string, string>,
	apply: ApplyNssWrapper = applyNssWrapperEnv
): Record<string, string> {
	if (!isSftpRepository(repository)) return env;
	return apply(env);
}

export function buildSftpResticOptionArgs(
	repository: string,
	files: SftpCredentialFiles | null
): string[] {
	if (!isSftpRepository(repository)) return [];
	if (!files) throw new Error('SFTP credential files were not materialized');
	return ['-o', `sftp.args=${buildSshArgs(files)}`];
}

export function sftpResticPreamble(
	repository: string,
	files: SftpCredentialFiles | null
): string {
	const args = buildSftpResticOptionArgs(repository, files);
	if (args.length === 0) return '';
	return `restic() { command restic ${args.map(shellQuote).join(' ')} "$@"; }; `;
}

export async function withSftpCredentialFiles<T>(
	repository: string,
	credentials: SftpCredentials,
	fn: (files: SftpCredentialFiles | null) => Promise<T>,
	writeFile: typeof writeFileSync = writeFileSync
): Promise<T> {
	if (!isSftpRepository(repository)) return fn(null);
	requireSftpCredentials(repository, credentials);

	const dir = mkdtempSync(join(tmpdir(), 'dockhand-sftp-'));
	try {
		const files = {
			privateKeyPath: join(dir, 'id'),
			knownHostsPath: join(dir, 'known_hosts'),
		};
		writeFile(files.privateKeyPath, normalizeSftpPrivateKey(credentials.privateKey!), { mode: 0o600 });
		writeFile(files.knownHostsPath, credentials.knownHosts!, { mode: 0o600 });
		return await fn(files);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

export function buildSftpCredentialEntries(
	repository: string,
	credentials: SftpCredentials
): TarEntry[] {
	if (!isSftpRepository(repository)) return [];
	requireSftpCredentials(repository, credentials);
	return [
		{
			path: SFTP_HELPER_PRIVATE_KEY_FILE,
			content: Buffer.from(normalizeSftpPrivateKey(credentials.privateKey!), 'utf8'),
			mode: 0o600,
		},
		{
			path: SFTP_HELPER_KNOWN_HOSTS_FILE,
			content: Buffer.from(credentials.knownHosts!, 'utf8'),
			mode: 0o600,
		},
	];
}
