/**
 * Toggle schedule enabled/disabled
 * POST /api/schedules/:type/:id/toggle
 */

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getAutoUpdateSettingById, updateAutoUpdateSettingById, getScheduledContainerActionById, setScheduledContainerActionEnabled, getGitStack, updateGitStack, getEnvUpdateCheckSettings, setEnvUpdateCheckSettings, getImagePruneSettings, setImagePruneSettings, getBuildCachePruneSettings, setBuildCachePruneSettings, getBackupConfig, updateBackupConfig, getBackupDestination, updateBackupDestination } from '$lib/server/db';
import { registerSchedule, unregisterSchedule, registerContainerActionSchedules, unregisterContainerActionSchedules } from '$lib/server/scheduler';
import { backupsAllowedIn, denyDestinationOutsideScope } from '$lib/server/backups/route-guards';
import { authorize } from '$lib/server/authorize';
import { auditBackup, auditBackupDestination } from '$lib/server/audit';

/**
 * @openapi
 * summary: Toggle a schedule's enabled/disabled state (registers/unregisters the croner job accordingly)
 * path: type:string! Schedule type (container_update, container_start, container_stop (toggles both of the container's times), git_stack_sync, env_update_check, image_prune, backup, repo_prune, repo_check, repo_verify, system_cleanup, deploy_log_reconcile)
 * path: id:integer! Schedule id (semantics depend on type) (from GET /api/schedules)
 * resp-200: {success:boolean!, enabled:boolean!}
 * resp-400: Invalid schedule id, unsupported type, or system_cleanup/deploy_log_reconcile (cannot be paused)
 * resp-403: Permission denied (switching a container start/stop on also needs containers start and stop; backup types need backups:manage in the config's environment, repo_* types in every environment that uses the destination)
 * resp-404: Schedule, backup config, or backup destination not found
 * resp-500: Unexpected error while toggling the schedule
 */
export const POST: RequestHandler = async (event) => {
	const { params, cookies } = event;
	const auth = await authorize(cookies);

	const permDenied = await auth.requirePermission('schedules', 'edit');
	if (permDenied) return permDenied;

	try {
		const { type, id } = params;
		const scheduleId = parseInt(id, 10);

		if (isNaN(scheduleId)) {
			return json({ error: 'Invalid schedule ID' }, { status: 400 });
		}

		if (type === 'container_update') {
			const setting = await getAutoUpdateSettingById(scheduleId);
			if (!setting) {
				return json({ error: 'Schedule not found' }, { status: 404 });
			}
			const envDenied = await auth.requireEnvAccess(setting.environmentId);
			if (envDenied) return envDenied;
			// In the schedule's own environment: a role scoped to another one does not count.
			const envPermissionDenied = await auth.requirePermission('schedules', 'edit', setting.environmentId ?? undefined);
			if (envPermissionDenied) return envPermissionDenied;

			const newEnabled = !setting.enabled;
			await updateAutoUpdateSettingById(scheduleId, {
				enabled: newEnabled
			});

			// Register or unregister schedule with croner
			if (newEnabled && setting.cronExpression) {
				await registerSchedule(scheduleId, 'container_update', setting.environmentId);
			} else {
				unregisterSchedule(scheduleId, 'container_update');
			}

			return json({ success: true, enabled: newEnabled });
		} else if (type === 'container_start' || type === 'container_stop') {
			// One switch for the container's start and stop together.
			const row = await getScheduledContainerActionById(scheduleId);
			if (!row) {
				return json({ error: 'Schedule not found' }, { status: 404 });
			}
			const envDenied = await auth.requireEnvAccess(row.environmentId);
			if (envDenied) return envDenied;

			const newEnabled = !row.enabled;
			// Switching it on schedules starts and stops, so it needs what setting it needs.
			const denied =
				(await auth.requirePermission('schedules', 'edit', row.environmentId)) ??
				(newEnabled ? await auth.requirePermission('containers', 'start', row.environmentId) : null) ??
				(newEnabled ? await auth.requirePermission('containers', 'stop', row.environmentId) : null);
			if (denied) return denied;
			await setScheduledContainerActionEnabled(scheduleId, newEnabled);
			if (newEnabled) await registerContainerActionSchedules(scheduleId, row.environmentId);
			else unregisterContainerActionSchedules(scheduleId);

			return json({ success: true, enabled: newEnabled });
		} else if (type === 'git_stack_sync') {
			const stack = await getGitStack(scheduleId);
			if (!stack) {
				return json({ error: 'Schedule not found' }, { status: 404 });
			}
			const envDenied = await auth.requireEnvAccess(stack.environmentId);
			if (envDenied) return envDenied;
			// In the schedule's own environment: a role scoped to another one does not count.
			const envPermissionDenied = await auth.requirePermission('schedules', 'edit', stack.environmentId ?? undefined);
			if (envPermissionDenied) return envPermissionDenied;

			const newEnabled = !stack.autoUpdate;
			await updateGitStack(scheduleId, {
				autoUpdate: newEnabled
			});

			// Register or unregister schedule with croner
			if (newEnabled && stack.autoUpdateCron) {
				await registerSchedule(scheduleId, 'git_stack_sync', stack.environmentId);
			} else {
				unregisterSchedule(scheduleId, 'git_stack_sync');
			}

			return json({ success: true, enabled: newEnabled });
		} else if (type === 'env_update_check') {
			// scheduleId is environmentId for env update check
			const envDenied = await auth.requireEnvAccess(scheduleId);
			if (envDenied) return envDenied;
			// In the schedule's own environment: a role scoped to another one does not count.
			const envPermissionDenied = await auth.requirePermission('schedules', 'edit', scheduleId ?? undefined);
			if (envPermissionDenied) return envPermissionDenied;
			const config = await getEnvUpdateCheckSettings(scheduleId);
			if (!config) {
				return json({ error: 'Schedule not found' }, { status: 404 });
			}

			const newEnabled = !config.enabled;
			await setEnvUpdateCheckSettings(scheduleId, {
				...config,
				enabled: newEnabled
			});

			// Register or unregister schedule with croner
			if (newEnabled && config.cron) {
				await registerSchedule(scheduleId, 'env_update_check', scheduleId);
			} else {
				unregisterSchedule(scheduleId, 'env_update_check');
			}

			return json({ success: true, enabled: newEnabled });
		} else if (type === 'image_prune') {
			// scheduleId is environmentId for image prune
			const envDenied = await auth.requireEnvAccess(scheduleId);
			if (envDenied) return envDenied;
			// In the schedule's own environment: a role scoped to another one does not count.
			const envPermissionDenied = await auth.requirePermission('schedules', 'edit', scheduleId ?? undefined);
			if (envPermissionDenied) return envPermissionDenied;
			const config = await getImagePruneSettings(scheduleId);
			if (!config) {
				return json({ error: 'Schedule not found' }, { status: 404 });
			}

			const newEnabled = !config.enabled;
			await setImagePruneSettings(scheduleId, {
				...config,
				enabled: newEnabled
			});

			// Register or unregister schedule with croner
			if (newEnabled && config.cronExpression) {
				await registerSchedule(scheduleId, 'image_prune', scheduleId);
			} else {
				unregisterSchedule(scheduleId, 'image_prune');
			}

			return json({ success: true, enabled: newEnabled });
		} else if (type === 'build_cache_prune') {
			// scheduleId is environmentId for build cache prune
			const envDenied = await auth.requireEnvAccess(scheduleId);
			if (envDenied) return envDenied;
			// In the schedule's own environment: a role scoped to another one does not count.
			const envPermissionDenied = await auth.requirePermission('schedules', 'edit', scheduleId ?? undefined);
			if (envPermissionDenied) return envPermissionDenied;
			const config = await getBuildCachePruneSettings(scheduleId);
			if (!config) {
				return json({ error: 'Schedule not found' }, { status: 404 });
			}

			const newEnabled = !config.enabled;
			await setBuildCachePruneSettings(scheduleId, {
				...config,
				enabled: newEnabled
			});

			// Register or unregister schedule with croner
			if (newEnabled && config.cronExpression) {
				await registerSchedule(scheduleId, 'build_cache_prune', scheduleId);
			} else {
				unregisterSchedule(scheduleId, 'build_cache_prune');
			}

			return json({ success: true, enabled: newEnabled });
		} else if (type === 'backup') {
			const config = await getBackupConfig(scheduleId);
			if (!config) {
				return json({ error: 'Backup config not found' }, { status: 404 });
			}
			const envDenied = await auth.requireEnvAccess(config.environmentId);
			if (envDenied) return envDenied;
			// In the schedule's own environment: a role scoped to another one does not count.
			const envPermissionDenied = await auth.requirePermission('schedules', 'edit', config.environmentId ?? undefined);
			if (envPermissionDenied) return envPermissionDenied;
			if (config.environmentId && auth.isEnterprise && !(await backupsAllowedIn(auth, 'manage', config.environmentId))) {
				return json({ error: 'Permission denied' }, { status: 403 });
			}

			const newEnabled = !config.enabled;
			await updateBackupConfig(scheduleId, { enabled: newEnabled });

			if (newEnabled && config.schedule) {
				await registerSchedule(scheduleId, 'backup', config.environmentId);
			} else {
				unregisterSchedule(scheduleId, 'backup');
			}

			await auditBackup(event, 'update', config.targetName, config.environmentId, { configId: scheduleId, enabled: newEnabled });

			return json({ success: true, enabled: newEnabled });
		} else if (type === 'repo_prune' || type === 'repo_check' || type === 'repo_verify') {
			// Repo maintenance schedules are policy-driven on the destination.
			// Toggling flips the corresponding *Enabled flag in the destination's
			// policies JSON (audit #18). The schedule id is synthetic — decode it
			// back to the real destination id (same offsets as the run endpoint).
			const REPO_ID_OFFSET: Record<string, number> = {
				repo_prune: 100000, repo_check: 200000, repo_verify: 300000
			};
			const destId = scheduleId - REPO_ID_OFFSET[type];
			const dest = await getBackupDestination(destId);
			if (!dest) {
				return json({ error: 'Destination not found' }, { status: 404 });
			}
			const outOfScope = await denyDestinationOutsideScope(auth, destId);
			if (outOfScope) return outOfScope;

			const policies = dest.policies
				? (() => { try { return JSON.parse(dest.policies); } catch { return {}; } })()
				: {};
			const enabledKey = type === 'repo_prune' ? 'pruneEnabled'
				: type === 'repo_check' ? 'checkEnabled' : 'verifyEnabled';
			const newEnabled = !policies[enabledKey];
			policies[enabledKey] = newEnabled;

			await updateBackupDestination(destId, { policies: JSON.stringify(policies) });

			// Re-register (or unregister) the repo maintenance job (env-less).
			await registerSchedule(destId, type, null);

			await auditBackupDestination(event, 'update', destId, dest.name, { policy: enabledKey, enabled: newEnabled });

			return json({ success: true, enabled: newEnabled });
		} else if (type === 'system_cleanup' || type === 'deploy_log_reconcile') {
			// Both are global, settings-driven system schedules (own enabled flag +
			// cron, configured on the schedule settings page) -- not a per-item
			// cron the way container_update/git_stack_sync are. stack_deploy never
			// reaches here: it has no schedule to toggle (no cron, no settings row).
			return json({ error: 'System schedules cannot be paused' }, { status: 400 });
		} else {
			return json({ error: 'Invalid schedule type' }, { status: 400 });
		}
	} catch (error) {
		console.error('Failed to toggle schedule:', error);
		return json({ error: 'Failed to toggle schedule' }, { status: 500 });
	}
};
