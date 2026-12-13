import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { authorize } from '$lib/server/authorize';
import {
	getEnvironmentTimezone,
	setEnvironmentTimezone,
	getEnvironment
} from '$lib/server/db';
import { refreshSchedulesForEnvironment } from '$lib/server/scheduler';

/** Map of modern IANA timezone names to their canonical equivalents recognized by ICU */
const TIMEZONE_ALIASES: Record<string, string> = {
	'Europe/Kyiv': 'Europe/Kiev',
	'Asia/Ho_Chi_Minh': 'Asia/Saigon',
	'America/Nuuk': 'America/Godthab',
	'Pacific/Kanton': 'Pacific/Enderbury',
	// Modern IANA names that Node.js ICU maps to legacy names
	'Asia/Kolkata': 'Asia/Calcutta',
	'Asia/Kathmandu': 'Asia/Katmandu',
	'Asia/Yangon': 'Asia/Rangoon',
	'Asia/Kashgar': 'Asia/Urumqi',
	'Atlantic/Faroe': 'Atlantic/Faeroe',
	'Europe/Uzhgorod': 'Europe/Kiev',
	'Europe/Zaporozhye': 'Europe/Kiev',
	'America/Atikokan': 'America/Coral_Harbour',
	'America/Argentina/Buenos_Aires': 'America/Buenos_Aires',
	'America/Argentina/Catamarca': 'America/Catamarca',
	'America/Argentina/Cordoba': 'America/Cordoba',
	'America/Argentina/Jujuy': 'America/Jujuy',
	'America/Argentina/Mendoza': 'America/Mendoza',
	'Pacific/Pohnpei': 'Pacific/Ponape',
	'Pacific/Chuuk': 'Pacific/Truk'
};

function normalizeTimezone(tz: string): string {
	return TIMEZONE_ALIASES[tz] || tz;
}

/**
 * Get timezone for an environment.
 *
 * @openapi
 * summary: Get the IANA timezone used for scheduling on an environment
 * path: id:integer! Environment id (from GET /api/environments)
 * resp-200: {timezone:string!}
 * resp-200-example: {"timezone":"Europe/Berlin"}
 * resp-403: Permission denied (RBAC 'environments:view' missing)
 * resp-404: Environment not found
 * resp-500: Unexpected error while loading the timezone
 */
export const GET: RequestHandler = async ({ params, cookies }) => {
	const auth = await authorize(cookies);
	if (auth.authEnabled && !await auth.can('environments', 'view')) {
		return json({ error: 'Permission denied' }, { status: 403 });
	}
	const id = parseInt(params.id);
	const envAccessDenied = await auth.requireEnvAccess(id);
	if (envAccessDenied) return envAccessDenied;
	// The permission must hold IN this environment: a role scoped to another one does not count.
	const envPermissionDenied = await auth.requirePermission('environments', 'view', id);
	if (envPermissionDenied) return envPermissionDenied;

	try {
		// Verify environment exists
		const env = await getEnvironment(id);
		if (!env) {
			return json({ error: 'Environment not found' }, { status: 404 });
		}

		const rawTimezone = await getEnvironmentTimezone(id);
		const timezone = normalizeTimezone(rawTimezone);

		return json({ timezone });
	} catch (error) {
		console.error('Failed to get environment timezone:', error);
		return json({ error: 'Failed to get environment timezone' }, { status: 500 });
	}
};

/**
 * Set timezone for an environment.
 *
 * @openapi
 * summary: Set the IANA timezone for an environment and refresh its schedules to use it
 * path: id:integer! Environment id (from GET /api/environments)
 * body: {timezone:string!}
 * body-example: {"timezone":"Europe/Berlin"}
 * resp-200: {success:boolean!, timezone:string!}
 * resp-400: Not a recognized IANA timezone (Intl.supportedValuesOf('timeZone'))
 * resp-403: Permission denied (RBAC 'environments:edit' missing)
 * resp-404: Environment not found
 * resp-500: Unexpected error while saving the timezone
 */
export const POST: RequestHandler = async ({ params, request, cookies }) => {
	const auth = await authorize(cookies);
	if (auth.authEnabled && !await auth.can('environments', 'edit')) {
		return json({ error: 'Permission denied' }, { status: 403 });
	}
	const id = parseInt(params.id);
	const envAccessDenied = await auth.requireEnvAccess(id);
	if (envAccessDenied) return envAccessDenied;
	// The permission must hold IN this environment: a role scoped to another one does not count.
	const envPermissionDenied = await auth.requirePermission('environments', 'edit', id ?? undefined);
	if (envPermissionDenied) return envPermissionDenied;

	try {
		// Verify environment exists
		const env = await getEnvironment(id);
		if (!env) {
			return json({ error: 'Environment not found' }, { status: 404 });
		}

		const data = await request.json();
		const timezone = normalizeTimezone(data.timezone || 'UTC');

		// Validate timezone
		const validTimezones = Intl.supportedValuesOf('timeZone');
		if (!validTimezones.includes(timezone) && timezone !== 'UTC') {
			return json({ error: 'Invalid timezone' }, { status: 400 });
		}

		await setEnvironmentTimezone(id, timezone);

		// Refresh all schedules for this environment to use the new timezone
		await refreshSchedulesForEnvironment(id);

		return json({ success: true, timezone });
	} catch (error) {
		console.error('Failed to set environment timezone:', error);
		return json({ error: 'Failed to set environment timezone' }, { status: 500 });
	}
};
