import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { authorize } from '$lib/server/authorize';
import { requireBackups, denyDestinationOutsideScope } from '$lib/server/backups/route-guards';
import { auditBackupDestination } from '$lib/server/audit';
import {
	getBackupDestination,
	updateBackupDestination,
	deleteBackupDestination,
	decryptBackupDestination,
	getBackupConfigs
} from '$lib/server/db';
import { validateSftpPrivateKey } from '$lib/server/backups/sftp';
import { prepareBackupDestinationResponse } from '$lib/server/backups/destination-response';
import { registerSchedule, unregisterSchedule } from '$lib/server/scheduler';
import { validatePolicySchedules, validateRepositoryForSave, validateAndSerializeFlags, parseBackupFlags, validateSftpCredentials } from '$lib/server/backups/helpers';
import { destinationHasRunningBackup } from '$lib/server/backups';

/**
 * Single-destination response shape. envVars (decrypted cloud credentials) are
 * ONLY included for callers with backups:manage. Public SSH known_hosts data follows
 * that same rule. Passwords, TLS PEMs, and SSH private keys are always stripped.
 */
function prepareDestination(dest: any, includeSecrets: boolean): any {
	let result;
	if (includeSecrets) {
		const decrypted = decryptBackupDestination(dest);
		result = prepareBackupDestinationResponse(dest, {
			envVars: decrypted.decryptedEnvVars,
			sshKnownHosts: decrypted.decryptedSshKnownHosts
		});
	} else {
		result = prepareBackupDestinationResponse(dest);
	}
	// Split the stored `flags` JSON into separate fields the edit form binds to (legacy
	// bare strings surface as backupFlags), so the UI never parses the string-vs-JSON column.
	const { backup, restore } = parseBackupFlags(dest.flags);
	result.backupFlags = backup;
	result.restoreFlags = restore;
	return result;
}

/**
 * GET /api/backup/destinations/{id} - Get a single backup destination
 *
 * @openapi
 * summary: Fetch one backup destination; cloud env vars and public SSH known_hosts data require manage permission, while passwords, TLS PEMs, and SSH private keys are always stripped
 * description: Permission denial (403, "backups:view") is produced by the shared requireBackups route guard.
 * path: id:integer! Backup destination id (from GET /api/backup/destinations)
 * resp-200: The destination with has... presence flags; envVars and sshKnownHosts require "backups:manage", and private credential values are never returned
 * resp-400: Invalid id (not a number)
 * resp-404: Destination not found
 */
export const GET: RequestHandler = async ({ params, cookies }) => {
	const auth = await authorize(cookies);
	const denied = await requireBackups(auth, 'view');
	if (denied) return denied;

	const id = parseInt(params.id);
	if (isNaN(id)) return json({ error: 'Invalid ID' }, { status: 400 });

	const destination = await getBackupDestination(id);
	if (!destination) return json({ error: 'Destination not found' }, { status: 404 });

	// Only surface decrypted cloud credentials to users who can edit the
	// destination; Viewers get the row without secrets.
	const canManage = !auth.authEnabled || await auth.can('backups', 'manage');
	return json(prepareDestination(destination, canManage));
};

/**
 * PUT /api/backup/destinations/{id} - Update a backup destination
 *
 * @openapi
 * summary: Update a backup destination, re-validating repository and flags when supplied and re-registering maintenance schedules when policies change
 * description: Permission denial (403) is produced by the shared route guards - backups:manage, needed in every environment whose configs use this destination (enterprise).
 * path: id:integer! Backup destination id (from GET /api/backup/destinations)
 * body: {name:string, repository:string, password:string, envVars:{}, flags:string, backupFlags:string, restoreFlags:string, hostPath:string, cacert:string, tlsClientCert:string, sshPrivateKey:string, sshKnownHosts:string, policies:string}
 * body-example: {"name":"S3 Offsite (renamed)","policies":"{\"pruneEnabled\":true,\"pruneSchedule\":\"0 0 1 * *\"}"}
 * resp-200: The updated destination with password and dedicated TLS/SFTP credential values stripped
 * resp-400: Invalid input — invalid id, unsupported/SSRF-blocked repository, invalid restic flags, invalid policy cron, or switching to a local repository used by a remote-environment config
 * resp-404: Destination not found
 * resp-409: A backup using this destination is currently running, or a destination with the new name already exists
 * resp-500: Update failed (persistence error)
 */
export const PUT: RequestHandler = async (event) => {
	const { params, request, cookies } = event;
	const auth = await authorize(cookies);
	const denied = await requireBackups(auth, 'manage');
	if (denied) return denied;

	const id = parseInt(params.id);
	if (isNaN(id)) return json({ error: 'Invalid ID' }, { status: 400 });
	const outOfScope = await denyDestinationOutsideScope(auth, id);
	if (outOfScope) return outOfScope;

	const existing = await getBackupDestination(id);
	if (!existing) return json({ error: 'Destination not found' }, { status: 404 });

	const body = await request.json();

	// Changing the repo target or password while a backup is writing to this
	// destination would break the in-flight run. A policy/name-only edit is safe.
	if (
		(body.repository !== undefined
			|| body.password !== undefined
			|| body.sshPrivateKey !== undefined
			|| body.sshKnownHosts !== undefined)
		&& await destinationHasRunningBackup(id)
	) {
		return json({ error: 'A backup using this destination is currently running. Try again once it finishes.' }, { status: 409 });
	}

	// Validate any cron schedules in the supplied policies (audit #7)
	const policyCronError = validatePolicySchedules(body.policies);
	if (policyCronError) {
		return json({ error: policyCronError }, { status: 400 });
	}

	// (audit #7/#53) The PUT edit path previously never re-validated: validate the
	// repository scheme/SSRF host and restic flags when supplied, before persisting.
	if (body.repository !== undefined) {
		const repoError = validateRepositoryForSave(body.repository);
		if (repoError) return json({ error: repoError }, { status: 400 });
	}
	const sftpError = validateSftpCredentials({
		repository: body.repository ?? existing.repository,
		sshPrivateKey: body.sshPrivateKey,
		sshKnownHosts: body.sshKnownHosts,
		hasStoredSshPrivateKey: !!existing.sshPrivateKey,
		hasStoredSshKnownHosts: !!existing.sshKnownHosts
	});
	if (sftpError) return json({ error: sftpError }, { status: 400 });
	if (typeof body.sshPrivateKey === 'string' && body.sshPrivateKey.trim()) {
		const privateKeyError = validateSftpPrivateKey(body.sshPrivateKey);
		if (privateKeyError) return json({ error: privateKeyError }, { status: 400 });
	}
	// Flags: prefer the split shape; fall back to a legacy `flags` string. undefined for ALL
	// three means "don't touch flags". Validate+serialize to the JSON stored in `flags`.
	let flagsColumn: string | null | undefined = undefined;
	if (body.backupFlags !== undefined || body.restoreFlags !== undefined) {
		try { flagsColumn = validateAndSerializeFlags(body.backupFlags, body.restoreFlags); }
		catch (e) { return json({ error: e instanceof Error ? e.message : 'Invalid restic flags' }, { status: 400 }); }
	} else if (body.flags !== undefined) {
		try { flagsColumn = validateAndSerializeFlags(body.flags, ''); }
		catch (e) { return json({ error: e instanceof Error ? e.message : 'Invalid restic flags' }, { status: 400 }); }
	}

	// A local-path repo is allowed on any env; a wrong-host mount fails loud via
	// the helper's localRepoGuard at backup/restore time.

	try {
		const updated = await updateBackupDestination(id, {
			name: body.name,
			repository: body.repository,
			password: body.password,
			envVars: body.envVars !== undefined ? JSON.stringify(body.envVars) : undefined,
			flags: flagsColumn,
			hostPath: body.hostPath,
			cacert: body.cacert,
			tlsClientCert: body.tlsClientCert,
			sshPrivateKey: body.sshPrivateKey,
			sshKnownHosts: body.sshKnownHosts,
			policies: body.policies
		});
		if (!updated) return json({ error: 'Update failed' }, { status: 500 });

		// Re-register maintenance schedules only when the policies actually changed
		// (audit #22) — a metadata-only edit (rename, flags, etc.) shouldn't churn
		// the repo_prune/check/verify cron jobs.
		if (body.policies !== undefined) {
			try {
				await registerSchedule(id, 'repo_prune', null);
				await registerSchedule(id, 'repo_check', null);
				await registerSchedule(id, 'repo_verify', null);
			} catch {}
		}

		// Audit: don't log the new password — only the fact that it changed
		await auditBackupDestination(event, 'update', id, updated.name, {
			repositoryChanged: body.repository !== undefined && body.repository !== existing.repository,
			passwordChanged: body.password !== undefined,
			sshPrivateKeyChanged: body.sshPrivateKey !== undefined,
			sshKnownHostsChanged: body.sshKnownHosts !== undefined,
			policiesChanged: body.policies !== undefined
		});

		// PUT caller holds backups:manage, so envVars and public known_hosts data
		// may be included; passwords, TLS PEMs, and SSH private keys remain stripped.
		return json(prepareDestination(updated, true));
	} catch (error: any) {
		if (error.message?.includes('UNIQUE constraint')) {
			return json({ error: 'A destination with this name already exists' }, { status: 409 });
		}
		return json({ error: error.message }, { status: 500 });
	}
};

/**
 * DELETE /api/backup/destinations/{id} - Delete a backup destination
 *
 * @openapi
 * summary: Delete a backup destination and unregister all its maintenance and dependent backup-config schedules
 * description: Permission denial (403) is produced by the shared route guards - backups:manage, needed in every environment whose configs use this destination (enterprise).
 * path: id:integer! Backup destination id (from GET /api/backup/destinations)
 * resp-200: Returns { success: true } once the destination is deleted
 * resp-200-example: {"success":true}
 * resp-400: Invalid id (not a number)
 * resp-404: Destination not found
 * resp-409: A backup using this destination is currently running — try again once it finishes
 */
export const DELETE: RequestHandler = async (event) => {
	const { params, cookies } = event;
	const auth = await authorize(cookies);
	const denied = await requireBackups(auth, 'manage');
	if (denied) return denied;

	const id = parseInt(params.id);
	if (isNaN(id)) return json({ error: 'Invalid ID' }, { status: 400 });
	const outOfScope = await denyDestinationOutsideScope(auth, id);
	if (outOfScope) return outOfScope;

	const existing = await getBackupDestination(id);
	if (!existing) return json({ error: 'Destination not found' }, { status: 404 });

	// Don't delete a destination out from under a backup that's writing to its repo.
	if (await destinationHasRunningBackup(id)) {
		return json({ error: 'A backup using this destination is currently running. Try again once it finishes.' }, { status: 409 });
	}

	// Unregister all maintenance schedules for this destination
	unregisterSchedule(id, 'repo_prune');
	unregisterSchedule(id, 'repo_check');
	unregisterSchedule(id, 'repo_verify');

	// Tear down in-memory croner jobs for any backup configs that reference this
	// destination (audit #47). The config rows may cascade-delete, but the croner
	// jobs would otherwise stay registered as orphans. Mirrors env-delete teardown.
	try {
		const allConfigs = await getBackupConfigs();
		for (const config of allConfigs) {
			if (config.destinationId === id) {
				unregisterSchedule(config.id, 'backup');
			}
		}
	} catch (err) {
		console.error(`Failed to unregister backup schedules for destination "${existing.name}":`, err);
	}

	await deleteBackupDestination(id);
	await auditBackupDestination(event, 'delete', id, existing.name, { repository: existing.repository });
	return json({ success: true });
};
