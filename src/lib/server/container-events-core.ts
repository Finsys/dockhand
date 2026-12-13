// What a container list needs from a recorded container event: which environment and
// container changed. No docker/db imports, unit-tested.

import type { ContainerChange } from '../utils/container-change-core';
import { collectionFor, type CollectionEnv, type CollectionSwitches } from './collection-flags-core';

/**
 * The change to send for a recorded event, or null when the caller may not see that
 * environment (`accessibleEnvIds` null = every environment) or the event names none.
 */
export function containerChangeFor(
	event: { environmentId?: number | null; containerId?: string | null; action?: string | null },
	accessibleEnvIds: readonly number[] | null
): ContainerChange | null {
	const envId = event.environmentId;
	if (typeof envId !== 'number') return null;
	if (accessibleEnvIds !== null && !accessibleEnvIds.includes(envId)) return null;
	return { envId, containerId: event.containerId ?? '', action: event.action ?? '' };
}

/**
 * Environments whose container changes reach no live stream, so a list has to poll them:
 * every one when the collector is off, else those whose event collection is off (their
 * own toggle or DISABLE_EVENTS). Hawser edge agents push their events themselves.
 */
export function envsWithoutLiveEvents(
	envs: readonly ({ id: number; connectionType?: string | null } & CollectionEnv)[],
	collectorDisabled: boolean,
	switches: CollectionSwitches,
	accessibleEnvIds: readonly number[] | null = null
): number[] {
	return envs
		.filter((e) => accessibleEnvIds === null || accessibleEnvIds.includes(e.id))
		// Edge agents push their own events (the collector plays no part); the env's toggles
		// and DISABLE_EVENTS still decide whether they are kept.
		.filter((e) => (e.connectionType === 'hawser-edge' ? false : collectorDisabled) || !collectionFor(e, switches).events)
		.map((e) => e.id);
}
