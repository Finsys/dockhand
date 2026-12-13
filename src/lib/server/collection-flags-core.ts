// Which collector loops run for an environment: its own toggles, overridden by the
// DISABLE_METRICS / DISABLE_EVENTS env vars. No docker/db imports, unit-tested.

export interface CollectionEnv {
	collectMetrics?: boolean | null;
	collectActivity?: boolean | null;
}

export interface CollectionSwitches {
	disableMetrics: boolean;
	disableEvents: boolean;
}

export function collectionSwitches(env: Record<string, string | undefined> = process.env): CollectionSwitches {
	return { disableMetrics: env.DISABLE_METRICS === 'true', disableEvents: env.DISABLE_EVENTS === 'true' };
}

export function collectionFor(env: CollectionEnv, switches: CollectionSwitches): { metrics: boolean; events: boolean } {
	return {
		metrics: env.collectMetrics !== false && !switches.disableMetrics,
		events: env.collectActivity !== false && !switches.disableEvents
	};
}

/**
 * What the worker must be told about an environment: an environment with both toggles off
 * is dropped, and one already running must be removed, or its old loops keep going.
 */
export function collectorAction(env: CollectionEnv, alreadyConfigured: boolean): 'configure' | 'remove' | 'none' {
	if (env.collectMetrics === false && env.collectActivity === false) return alreadyConfigured ? 'remove' : 'none';
	return 'configure';
}
