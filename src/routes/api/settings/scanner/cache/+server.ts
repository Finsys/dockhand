import { json, type RequestHandler } from '@sveltejs/kit';
import { cleanupScannerCache } from '$lib/server/scanner';
import { authorize } from '$lib/server/authorize';
import { getEnvironments } from '$lib/server/db';

/**
 * @openapi
 * summary: Clear the vulnerability-scanner cache (local volumes/bind-mount dirs plus each remote environment's scanner volume)
 * description: The local cache is shared by every environment, so under Enterprise RBAC only an administrator clears it; others clear the environments where they hold settings:edit.
 * resp-200: {success:boolean!, removedVolumes:array<string>!, removedDirs:array<string>!, skippedEnvironments:array<string>!}
 * resp-403: Permission denied
 * resp-500: Failed to clear scanner cache
 */
export const DELETE: RequestHandler = async ({ cookies }) => {
	const auth = await authorize(cookies);

	if (auth.authEnabled && !await auth.can('settings', 'edit')) {
		return json({ error: 'Permission denied' }, { status: 403 });
	}

	try {
		const allEnvs = await getEnvironments();

		// Only touch environments the caller may access: an env-scoped settings:edit role
		// must not clear the cache (and reach the Docker daemon) of environments outside
		// its scope. null = all environments (admin / unscoped).
		const accessibleIds = await auth.getAccessibleEnvironmentIds();
		const reachable = accessibleIds === null ? allEnvs : allEnvs.filter((e) => accessibleIds.includes(e.id));
		// ...and only those where settings:edit is granted in that environment.
		const envs = [];
		for (const e of reachable) if (!auth.authEnabled || (await auth.can('settings', 'edit', e.id))) envs.push(e);

		// The local cache (volumes + bind mount dirs) is shared by every environment: an
		// instance-wide action, admin-only under RBAC.
		const instanceWide = !auth.authEnabled || !auth.isEnterprise || auth.isAdmin;
		const result = instanceWide ? await cleanupScannerCache() : { volumes: [] as string[], dirs: [] as string[] };

		// Clean remote environment volumes
		const skippedEnvs: string[] = [];
		for (const env of envs) {
			try {
				const envResult = await cleanupScannerCache(env.id);
				result.volumes.push(...envResult.volumes);
			} catch {
				skippedEnvs.push(env.name);
			}
		}

		return json({
			success: true,
			removedVolumes: result.volumes,
			removedDirs: result.dirs,
			skippedEnvironments: skippedEnvs
		});
	} catch (error) {
		console.error('Failed to clear scanner cache:', error);
		return json({ error: 'Failed to clear scanner cache' }, { status: 500 });
	}
};
