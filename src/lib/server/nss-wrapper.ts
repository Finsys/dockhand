// SSH/OpenSSH call getpwuid() and fail with "No user exists for uid XXXX" when the
// process UID has no /etc/passwd entry (Docker --user, TrueNAS apps run as UID 568,
// read-only containers). libnss_wrapper supplies a synthetic passwd entry via
// LD_PRELOAD. This module builds the env vars any spawned OpenSSH tool needs; both the
// git SSH path and the backup SSH-key validation path use it.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { planNssWrapper } from './nss-wrapper-core';

const NSS_WRAPPER_LIB = '/usr/lib/libnss_wrapper.so';
const TMP_PASSWD = '/tmp/dockhand-passwd';
const TMP_GROUP = '/tmp/dockhand-group';

// Resolved once per process: the env vars to merge, or {} when the current UID is
// already resolvable (root, has a passwd entry) or the wrapper is unavailable.
let cached: Record<string, string> | null = null;

function readOrNull(path: string): string | null {
	try {
		return readFileSync(path, 'utf-8');
	} catch {
		return null;
	}
}

/**
 * Env vars that make the current UID resolvable for a spawned OpenSSH tool. Returns an
 * empty object when nothing is needed (UID in /etc/passwd, running as root, wrapper
 * missing); callers merge it into the child env. The passwd/group temp files are created
 * once, lazily. Never throws - on any failure it logs and returns {} so the spawn still
 * runs (and fails with OpenSSH's own message).
 */
function nssWrapperEnv(log: (msg: string) => void = (m) => console.warn(m)): Record<string, string> {
	if (cached !== null) return cached;
	cached = {};

	const plan = planNssWrapper({
		uid: process.getuid?.(),
		gid: process.getgid?.(),
		passwd: readOrNull('/etc/passwd'),
		group: readOrNull('/etc/group'),
		wrapperAvailable: existsSync(NSS_WRAPPER_LIB),
	});

	if (plan.kind === 'none') return cached;
	if (plan.kind === 'unavailable') {
		log(`[nss-wrapper] UID ${plan.uid} not in /etc/passwd and libnss_wrapper not found - SSH may fail`);
		return cached;
	}

	try {
		writeFileSync(TMP_PASSWD, plan.passwdContent);
		writeFileSync(TMP_GROUP, plan.groupContent);
		cached = {
			LD_PRELOAD: NSS_WRAPPER_LIB,
			NSS_WRAPPER_PASSWD: TMP_PASSWD,
			NSS_WRAPPER_GROUP: TMP_GROUP,
		};
		log(`[nss-wrapper] Created temp passwd for UID ${plan.uid} with libnss_wrapper`);
	} catch (err) {
		log(`[nss-wrapper] Failed to create temp passwd: ${err}`);
		cached = {};
	}
	return cached;
}

/**
 * Merge the nss-wrapper env into an existing env object, preserving any LD_PRELOAD the
 * caller already set (git may chain its own). Mutates and returns `env`.
 */
export function applyNssWrapperEnv(env: Record<string, string>): Record<string, string> {
	const extra = nssWrapperEnv();
	if (extra.LD_PRELOAD) {
		env.LD_PRELOAD = env.LD_PRELOAD ? `${env.LD_PRELOAD}:${extra.LD_PRELOAD}` : extra.LD_PRELOAD;
		env.NSS_WRAPPER_PASSWD = extra.NSS_WRAPPER_PASSWD;
		env.NSS_WRAPPER_GROUP = extra.NSS_WRAPPER_GROUP;
	}
	return env;
}
