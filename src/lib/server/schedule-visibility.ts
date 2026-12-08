import type { AuthorizationContext } from './authorize';
import { filterByAccessibleEnv } from './env-scope-filter';
import { viewableTypesByEnv, executionVisible } from './schedule-execution-access-core';

/**
 * The schedule rows a caller may see: environments they can reach, and in each only the
 * types whose resource (schedules, stacks, backups) they may view IN that environment.
 */
export async function visibleSchedules<T extends { environmentId: number | null; type: string }>(
	auth: AuthorizationContext,
	rows: T[]
): Promise<T[]> {
	const reachable = filterByAccessibleEnv(rows, await auth.getAccessibleEnvironmentIds());
	if (!auth.authEnabled || !auth.isEnterprise || auth.isAdmin) return reachable;
	const envIds = [...new Set(reachable.map((r) => r.environmentId).filter((id): id is number => id !== null))];
	const types = [...new Set(reachable.map((r) => r.type))];
	const byEnv = await viewableTypesByEnv(envIds, (resource, id) => auth.can(resource, 'view', id), types);
	return reachable.filter((r) => executionVisible({ environmentId: r.environmentId, scheduleType: r.type }, byEnv));
}
