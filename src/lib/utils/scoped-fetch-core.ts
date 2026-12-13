/**
 * Merging per-environment resource lists for a multi-environment view, for resources
 * that the page fetches as plain arrays (volumes, networks, images, stacks) rather than
 * through a container-style store. Names repeat across hosts, so every row is tagged
 * with its environment and given a rowKey that stays unique when the same daemon is
 * added as two environments.
 */

export interface ScopedResult<R> {
	envId: number;
	envName: string;
	/** The rows fetched for this environment, or null when the fetch failed. */
	rows: R[] | null;
	/** The reason this environment's fetch failed, when rows is null. */
	error?: string;
}

/** A row tagged with the environment it came from. */
export type ScopedResourceRow<R> = R & { envId: number; envName: string; rowKey: string };

export interface MergedResources<R> {
	rows: ScopedResourceRow<R>[];
	/** Environments whose fetch failed, with the reason, in scope order. */
	failed: { envId: number; envName: string; error: string }[];
}

// Unit separator: never part of a resource name or id.
const SEP = '\u001f';

/** The rowKey for a merged row: environment plus the row's own identity. */
export function scopedRowKey(envId: number, identity: string): string {
	return `${envId}${SEP}${identity}`;
}

/**
 * Merge per-environment results into one list. `identityOf` returns the row's own
 * stable identity within its environment (a volume/network/stack name, an image id);
 * it is combined with the environment id so a name shared across hosts stays distinct.
 */
export function mergeScopedResources<R>(
	results: readonly ScopedResult<R>[],
	identityOf: (row: R) => string
): MergedResources<R> {
	const out: MergedResources<R> = { rows: [], failed: [] };
	for (const { envId, envName, rows, error } of results) {
		if (rows === null) {
			out.failed.push({ envId, envName, error: error ?? 'failed to load' });
			continue;
		}
		for (const row of rows) {
			out.rows.push({ ...row, envId, envName, rowKey: scopedRowKey(envId, identityOf(row)) });
		}
	}
	return out;
}

/**
 * The rows to show while a multi-environment load is still running: what the finished
 * environments returned, plus the rows already on screen for environments still loading.
 * Rows of an environment that left the scope are dropped (it is not pending).
 */
export function progressiveRows<R extends { envId?: number }>(
	doneRows: readonly R[],
	previous: readonly R[],
	pendingEnvIds: readonly number[]
): R[] {
	const pending = new Set(pendingEnvIds);
	return [...doneRows, ...previous.filter((r) => r.envId !== undefined && pending.has(r.envId))];
}

/**
 * Swap in freshly fetched rows (and failures) for some environments of a multi view,
 * keeping every other environment's rows as they are. An environment that is no longer
 * in `scope` keeps nothing and takes nothing.
 */
export function replaceEnvRows<R extends { envId?: number }, F extends { envId: number }>(
	current: { rows: readonly R[]; failed: readonly F[] },
	refreshed: { envIds: readonly number[]; rows: readonly R[]; failed: readonly F[] },
	scope: readonly number[]
): { rows: R[]; failed: F[] } {
	const swapped = new Set(refreshed.envIds);
	const inScope = new Set(scope);
	const keep = (envId: number | undefined) => envId !== undefined && inScope.has(envId);
	return {
		rows: [
			...current.rows.filter((r) => keep(r.envId) && !swapped.has(r.envId!)),
			...refreshed.rows.filter((r) => keep(r.envId))
		],
		failed: [
			...current.failed.filter((f) => keep(f.envId) && !swapped.has(f.envId)),
			...refreshed.failed.filter((f) => keep(f.envId))
		]
	};
}

/**
 * Swap the entries of some environments in a map keyed by row key (env + identity) for
 * freshly fetched ones, keeping every other environment's entries.
 */
export function replaceEnvKeys<V>(current: Record<string, V>, envIds: readonly number[], fresh: Record<string, V>): Record<string, V> {
	const prefixes = envIds.map((id) => scopedRowKey(id, ''));
	const kept = Object.entries(current).filter(([k]) => !prefixes.some((p) => k.startsWith(p)));
	return { ...Object.fromEntries(kept), ...fresh };
}

export interface EnvFetchToken {
	readonly envId: number | null;
	readonly signal: AbortSignal;
}

export interface EnvFetchGuard {
	/** Start a load for `envId`. A different env aborts the load in flight and takes over;
	 *  the same env while its load is still running returns null (let it finish) and
	 *  remembers to load once more when it ends - unless that load has run longer than
	 *  `staleAfterMs`, which counts as hung and is replaced. */
	begin(envId: number | null): EnvFetchToken | null;
	/** True once a newer `begin` for another env (or `abort`) has superseded this token - its
	 *  result must be dropped so a slow env A cannot repaint the list after a switch to env B. */
	isStale(token: EnvFetchToken): boolean;
	/** Mark this load finished. True when calls arrived meanwhile for the same env, so the
	 *  caller should load once more to pick up the latest change. */
	end(token: EnvFetchToken): boolean;
	/** Abort the current load and mark it stale (environment left / cleared). */
	abort(): void;
}

/**
 * Guards a per-environment single-env list load against the switch-while-loading race: a
 * slow load for env A must not overwrite the view after the user has switched to env B.
 * Switching env aborts the previous load's fetch and makes the new one the only non-stale
 * token. Repeat loads of the SAME env never abort each other - on a slow or busy host each
 * refresh would cut the last one short and the list would never update - they wait for the
 * running one and then run once more. The scoped (multi-env) path has its own `singleFlight`.
 */
export function createEnvFetchGuard(staleAfterMs = 60_000, now: () => number = () => Date.now()): EnvFetchGuard {
	let current: EnvFetchToken | null = null;
	let running = false;
	let again = false;
	let startedAt = 0;
	return {
		begin(envId) {
			if (current && running && current.envId === envId && now() - startedAt < staleAfterMs) {
				again = true;
				return null;
			}
			// Abort the prior load's fetch so it rejects rather than lands late.
			if (current) abortToken(current);
			const ac = new AbortController();
			const token: EnvFetchToken = { envId, signal: ac.signal };
			current = token;
			running = true;
			again = false;
			startedAt = now();
			tokenControllers.set(token, ac);
			return token;
		},
		isStale(token) {
			return current !== token;
		},
		end(token) {
			if (current !== token) return false;
			running = false;
			const rerun = again;
			again = false;
			return rerun;
		},
		abort() {
			if (current) abortToken(current);
			current = null;
			running = false;
			again = false;
		},
	};
}

// Each token's AbortController, kept off the public token shape (which exposes only the
// read-only signal). A WeakMap lets a dropped token's controller be collected.
const tokenControllers = new WeakMap<EnvFetchToken, AbortController>();
function abortToken(token: EnvFetchToken): void {
	tokenControllers.get(token)?.abort();
}

/**
 * Run `task` one at a time. A call while it runs schedules exactly one more run after it
 * (any number of calls coalesce into that one) and resolves when that run is done, so the
 * last write always comes from a run that started after the latest call. `abort()` cuts
 * the running one short through its signal (a scope change must not wait for a slow host);
 * the task then drops its result. `task` should not throw: a throw ends the loop and
 * rejects every waiting call without the follow-up run.
 */
export function singleFlight(task: (signal: AbortSignal) => Promise<unknown>): (() => Promise<void>) & { abort(): void } {
	let running: Promise<void> | null = null;
	let again = false;
	let controller: AbortController | null = null;
	const loop = async () => {
		try {
			do {
				again = false;
				controller = new AbortController();
				await task(controller.signal);
			} while (again);
		} finally {
			running = null;
			controller = null;
		}
	};
	const run = () => {
		if (running) {
			again = true;
			return running;
		}
		running = loop();
		return running;
	};
	// Also drops a queued rerun: callers that want a fresh load call run() after abort().
	run.abort = () => {
		again = false;
		controller?.abort();
	};
	return run;
}

/** The entries of a row-key map that belong to the given environments. */
export function pickEnvKeys<V>(map: Record<string, V>, envIds: readonly number[]): Record<string, V> {
	const prefixes = envIds.map((id) => scopedRowKey(id, ''));
	return Object.fromEntries(Object.entries(map).filter(([k]) => prefixes.some((p) => k.startsWith(p))));
}

/**
 * The result of a full scope load, except that environments refetched since the load
 * started (`newer`) keep what is on screen, which is fresher than what the load read.
 */
export function keepNewerEnvs<R extends { envId?: number }, F extends { envId: number }>(
	loaded: { rows: readonly R[]; failed: readonly F[] },
	onScreen: { rows: readonly R[]; failed: readonly F[] },
	newer: readonly number[],
	scope: readonly number[]
): { rows: R[]; failed: F[] } {
	const isNewer = (envId: number | undefined) => envId !== undefined && newer.includes(envId);
	return replaceEnvRows(
		loaded,
		{ envIds: newer, rows: onScreen.rows.filter((r) => isNewer(r.envId)), failed: onScreen.failed.filter((f) => isNewer(f.envId)) },
		scope
	);
}

