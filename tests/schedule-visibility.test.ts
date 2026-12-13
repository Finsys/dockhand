import { describe, test, expect } from 'bun:test';
import { visibleSchedules } from '../src/lib/server/schedule-visibility';

// env 1: schedules + backups; env 2: reachable, containers only; env 3: not reachable.
const grants: Record<number, string[]> = { 1: ['schedules', 'backups'], 2: [] };
const auth = (over: Partial<{ isAdmin: boolean; isEnterprise: boolean; authEnabled: boolean }> = {}): any => ({
	authEnabled: over.authEnabled ?? true,
	isEnterprise: over.isEnterprise ?? true,
	isAdmin: over.isAdmin ?? false,
	getAccessibleEnvironmentIds: async () => (over.isAdmin ? null : [1, 2]),
	can: async (resource: string, _action: string, envId?: number) => envId !== undefined && (grants[envId] ?? []).includes(resource)
});
const rows = [
	{ id: 1, environmentId: 1, type: 'container_update' },
	{ id: 2, environmentId: 1, type: 'backup' },
	{ id: 3, environmentId: 1, type: 'stack_deploy' },
	{ id: 4, environmentId: 2, type: 'container_update' },
	{ id: 5, environmentId: 3, type: 'container_update' },
	{ id: 6, environmentId: null, type: 'system_cleanup' }
];
const ids = (r: { id: number }[]) => r.map((x) => x.id);

describe('visibleSchedules', () => {
	test('a non-admin sees per environment only the types viewable there, plus system rows', async () => {
		expect(ids(await visibleSchedules(auth(), rows))).toEqual([1, 2, 6]);
	});

	test('admin, free edition and auth off see every row', async () => {
		expect(ids(await visibleSchedules(auth({ isAdmin: true }), rows))).toEqual([1, 2, 3, 4, 5, 6]);
		expect(ids(await visibleSchedules(auth({ isEnterprise: false, isAdmin: true }), rows))).toEqual([1, 2, 3, 4, 5, 6]);
		expect(ids(await visibleSchedules(auth({ authEnabled: false, isAdmin: true }), rows))).toEqual([1, 2, 3, 4, 5, 6]);
	});
});
