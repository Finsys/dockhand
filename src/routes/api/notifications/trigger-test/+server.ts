import { json, type RequestHandler } from '@sveltejs/kit';
import { sendEventNotification, sendEnvironmentNotification } from '$lib/server/notifications';
import { NOTIFICATION_EVENT_TYPES, type NotificationEventType } from '$lib/server/db';
import { authorize } from '$lib/server/authorize';

/**
 * Trigger a notification for a given event type.
 *
 * Named a test helper, but it delivers for real: whatever channels the environment
 * has configured receive the message, so it is gated like sending is.
 *
 * @openapi
 * summary: Trigger a real notification for a given event type (development/testing helper)
 * description: Delivers to the configured channels for real, so it requires notifications:test and access to the environment. environmentId from GET /api/environments.
 * body: {eventType:string!, environmentId:integer, payload:{title:string!, message:string!, type:string}}
 * body-example: {"eventType":"container_unhealthy","environmentId":1,"payload":{"title":"Container unhealthy","message":"web-1 is unhealthy","type":"warning"}}
 * resp-200: {success:boolean!, sent:integer, eventType:string!, environmentId:integer}
 * resp-200-example: {"success":true,"sent":1,"eventType":"container_unhealthy","environmentId":1}
 * resp-400: eventType required, payload with title and message required, unknown event type, or environmentId missing for a non-system event
 * resp-401: Not authenticated
 * resp-403: Permission denied (missing notifications:test, or no access to the environment)
 * resp-500: Unknown error while sending the notification
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	const auth = await authorize(cookies);
	if (auth.authEnabled && !auth.isAuthenticated) {
		return json({ error: 'Authentication required' }, { status: 401 });
	}
	// Anyone who reaches this can send mail, chat messages and phone alerts from this
	// instance to addresses they cannot see, so it asks for the same permission that
	// testing a channel does.
	const denied = await auth.requirePermission('notifications', 'test');
	if (denied) return denied;

	try {
		const body = await request.json();
		const { eventType, environmentId, payload } = body;

		if (!eventType) {
			return json({ error: 'eventType is required' }, { status: 400 });
		}

		if (!payload || !payload.title || !payload.message) {
			return json({ error: 'payload with title and message is required' }, { status: 400 });
		}

		// The environment arrives in the body, so it is checked here rather than beside
		// the permission: notifying through an environment the caller cannot see would
		// reach channels they were never shown. A non-number is refused rather than
		// waved past, because the branch that picks the target below only tests for a
		// truthy value - "5" would slip the check and still deliver.
		if (environmentId !== undefined && environmentId !== null) {
			if (!Number.isInteger(environmentId)) {
				return json({ error: 'environmentId must be a number' }, { status: 400 });
			}
			const noAccess = await auth.requireEnvAccess(environmentId);
			if (noAccess) return noAccess;
			const notInEnv = await auth.requirePermission('notifications', 'test', environmentId);
			if (notInEnv) return notInEnv;
		}

		// Validate event type - NOTIFICATION_EVENT_TYPES is array of {id, label, ...}
		const validEventIds = NOTIFICATION_EVENT_TYPES.map(e => e.id);
		if (!validEventIds.includes(eventType)) {
			return json({
				error: `Invalid event type: ${eventType}`,
				validTypes: validEventIds
			}, { status: 400 });
		}

		// Determine if this is a system event or environment event
		const isSystemEvent = eventType === 'license_expiring';

		let result;

		if (isSystemEvent) {
			// System events don't have an environment
			result = await sendEventNotification(
				eventType as NotificationEventType,
				{
					title: payload.title,
					message: payload.message,
					type: payload.type || 'info'
				}
			);
		} else if (environmentId) {
			// Environment-scoped events
			result = await sendEventNotification(
				eventType as NotificationEventType,
				{
					title: payload.title,
					message: payload.message,
					type: payload.type || 'info'
				},
				environmentId
			);
		} else {
			return json({
				error: 'environmentId is required for non-system events'
			}, { status: 400 });
		}

		return json({
			success: result.success,
			sent: result.sent,
			eventType,
			environmentId: isSystemEvent ? null : environmentId
		});
	} catch (error) {
		console.error('[Notification Test] Error:', error);
		return json({
			error: error instanceof Error ? error.message : 'Unknown error'
		}, { status: 500 });
	}
};

/**
 * GET endpoint to list all available event types
 *
 * @openapi
 * summary: List all available notification event types, grouped into categories
 * resp-200: {eventTypes:array<{id:string!, label:string}>, categories:{container:array<string>, autoUpdate:array<string>, gitStack:array<string>, stack:array<string>, security:array<string>, system:array<string>}}
 * resp-401: Not authenticated
 */
export const GET: RequestHandler = async ({ cookies }) => {
	const auth = await authorize(cookies);
	if (auth.authEnabled && !auth.isAuthenticated) {
		return json({ error: 'Not authenticated' }, { status: 401 });
	}
	return json({
		eventTypes: NOTIFICATION_EVENT_TYPES,
		categories: {
			container: [
				'container_started',
				'container_stopped',
				'container_restarted',
				'container_exited',
				'container_unhealthy',
				'container_oom',
				'container_updated',
				'image_pulled',
				'container_scheduled_start',
				'container_scheduled_stop',
				'container_scheduled_failed',
			],
			autoUpdate: [
				'auto_update_success',
				'auto_update_failed',
				'auto_update_blocked',
			],
			gitStack: [
				'git_sync_success',
				'git_sync_failed',
				'git_sync_skipped',
			],
			stack: [
				'stack_started',
				'stack_stopped',
				'stack_deployed',
				'stack_deploy_failed',
			],
			security: [
				'vulnerability_critical',
				'vulnerability_high',
				'vulnerability_any',
			],
			system: [
				'environment_offline',
				'environment_online',
				'disk_space_warning',
				'license_expiring',
			],
		}
	});
};
