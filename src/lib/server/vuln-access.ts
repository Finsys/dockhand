/**
 * Shared access check for the vulnerability endpoints (grid / count / export /
 * per-image export). Parses `env`, then enforces the same two guards every
 * endpoint needs: images:view RBAC, and (enterprise) environment scoping.
 *
 * Returns the parsed envIdNum plus a `denied` reason when access is refused —
 * the caller renders it with whatever error helper it already uses (json vs
 * jsonError), so response shape stays each endpoint's choice.
 */
import { authorize } from '$lib/server/authorize';
import { parseEnvList, filterAccessibleEnvs } from '$lib/server/vuln-access-core';
import type { Cookies } from '@sveltejs/kit';

export interface VulnAccess {
	envIdNum: number | undefined;
	/** Whether app auth is enabled (a tenant boundary exists to enforce). */
	authEnabled: boolean;
	/** Present when access is refused; { message, status } for the caller to render. */
	denied?: { message: string; status: number };
}

export async function authorizeVulnAccess(cookies: Cookies, url: URL): Promise<VulnAccess> {
	const auth = await authorize(cookies);

	// Parse env strictly: only a non-negative integer counts as a concrete env.
	// A present-but-garbage value is a client error, not "all environments".
	const envParam = url.searchParams.get('env');
	let envIdNum: number | undefined;
	if (envParam !== null) {
		const n = Number(envParam);
		if (!Number.isInteger(n) || n < 0) {
			return { envIdNum: undefined, authEnabled: auth.authEnabled, denied: { message: 'Invalid env', status: 400 } };
		}
		envIdNum = n;
	}

	if (auth.authEnabled && !(await auth.can('images', 'view', envIdNum))) {
		return { envIdNum, authEnabled: auth.authEnabled, denied: { message: 'Permission denied', status: 403 } };
	}
	if (envIdNum !== undefined && auth.isEnterprise && !(await auth.canAccessEnvironment(envIdNum))) {
		return { envIdNum, authEnabled: auth.authEnabled, denied: { message: 'Access denied to this environment', status: 403 } };
	}
	return { envIdNum, authEnabled: auth.authEnabled };
}

export interface VulnAccessMulti {
	/** The subset of the requested environments the caller may read, in request order. */
	envIds: number[];
	/** Present when the request itself is malformed; { message, status } for the caller. */
	denied?: { message: string; status: number };
}

/**
 * Access check for the multi-environment vulnerability endpoints. Parses a comma-separated
 * `env` list and keeps only the environments the caller may read: the same images:view +
 * (enterprise) canAccessEnvironment guard runs PER env, and an env that fails is DROPPED,
 * not 403'd - so a mixed list never leaks a denied env and never fails the whole request
 * because one env is out of scope. Only a malformed token (not an integer) is a 400.
 */
export async function authorizeVulnAccessMulti(cookies: Cookies, url: URL): Promise<VulnAccessMulti> {
	const auth = await authorize(cookies);

	const { ids, invalid } = parseEnvList(url.searchParams.get('env'));
	if (invalid) return { envIds: [], denied: { message: 'Invalid env', status: 400 } };

	const envIds = await filterAccessibleEnvs(ids, async (id) => {
		if (auth.authEnabled && !(await auth.can('images', 'view', id))) return false;
		if (auth.isEnterprise && !(await auth.canAccessEnvironment(id))) return false;
		return true;
	});
	return { envIds };
}
