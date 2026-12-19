/**
 * Merges the per-environment container states of a multi-environment view into the
 * one shape the Containers page reads. Docker container ids are random 256-bit values,
 * so maps keyed by id merge as they are; names repeat across hosts, so name-keyed
 * maps are re-keyed by environment and name.
 */

// One definition of the env-plus-identity key lives in scoped-fetch-core; container
// keys reuse it (exported as scopedNameKey) so a container rowKey and a resource rowKey
// can never drift apart.
import { scopedRowKey } from './scoped-fetch-core';
export { scopedRowKey as scopedNameKey };

export interface ScopedEnvironment<S> {
	envId: number;
	envName: string;
	state: S;
}

export interface MergeableContainerState<R extends { id: string; name: string }, St, A> {
	data: R[];
	stats: Map<string, St>;
	previousStats: Map<string, St>;
	autoUpdateSettings: Map<string, A>;
	pendingUpdateIds: string[];
	pendingUpdateNames: Map<string, string>;
	failedUpdateIds: string[];
	failedUpdateErrors: Map<string, string>;
	newerVersions: Map<string, unknown>;
	coolingDown: Map<string, number>;
	pinnedDigest: Set<string>;
	newImageVersions: Map<string, string>;
	loading: boolean;
	loadError: string | null;
	/** Whether this environment has a vulnerability scanner configured. */
	envHasScanning?: boolean;
}

/** rowKey: the same daemon can be added as two environments, so an id alone can repeat. */
export type ScopedRow<R> = R & { envId: number; envName: string; rowKey: string };


export interface MergedScope<R extends { id: string; name: string }, St, A> {
	data: ScopedRow<R>[];
	stats: Map<string, St>;
	previousStats: Map<string, St>;
	autoUpdateSettings: Map<string, A>;
	pendingUpdateIds: string[];
	pendingUpdateNames: Map<string, string>;
	failedUpdateIds: string[];
	failedUpdateErrors: Map<string, string>;
	newerVersions: Map<string, unknown>;
	coolingDown: Map<string, number>;
	pinnedDigest: Set<string>;
	newImageVersions: Map<string, string>;
	/** True only while no environment has delivered rows yet. */
	loading: boolean;
	/** Environments whose last list fetch failed, with the reason. */
	failed: { envId: number; envName: string; error: string }[];
	/** Environments with a vulnerability scanner configured. */
	scanningEnvIds: number[];
}

type Entries<R extends { id: string; name: string }, St, A> = ScopedEnvironment<MergeableContainerState<R, St, A>>[];
type Field = 'data' | 'stats' | 'previousStats' | 'autoUpdateSettings' | 'pendingUpdateIds' | 'pendingUpdateNames' | 'failedUpdateIds' | 'failedUpdateErrors' | 'newerVersions' | 'coolingDown' | 'pinnedDigest' | 'newImageVersions';

function mergeMaps<K, V>(maps: Map<K, V>[]): Map<K, V> {
	const out = new Map<K, V>();
	for (const m of maps) for (const [k, v] of m) out.set(k, v);
	return out;
}

function buildField<R extends { id: string; name: string }, St, A>(
	field: Field,
	entries: Entries<R, St, A>,
	rowsFor: (envId: number, envName: string, data: R[]) => ScopedRow<R>[]
): unknown {
	switch (field) {
		case 'data': return entries.flatMap(({ envId, envName, state }) => rowsFor(envId, envName, state.data));
		case 'autoUpdateSettings': {
			const out = new Map<string, A>();
			for (const { envId, state } of entries) for (const [name, v] of state.autoUpdateSettings) out.set(scopedRowKey(envId, name), v);
			return out;
		}
		case 'pendingUpdateIds':
		case 'failedUpdateIds': return entries.flatMap((e) => e.state[field]);
		case 'pinnedDigest': {
			const out = new Set<string>();
			for (const e of entries) for (const id of e.state.pinnedDigest) out.add(id);
			return out;
		}
		default: return mergeMaps(entries.map((e) => e.state[field] as Map<unknown, unknown>));
	}
}

const FIELDS: Field[] = ['data', 'stats', 'previousStats', 'autoUpdateSettings', 'pendingUpdateIds', 'pendingUpdateNames', 'failedUpdateIds', 'failedUpdateErrors', 'newerVersions', 'coolingDown', 'pinnedDigest', 'newImageVersions'];

function scopedRows<R extends { id: string; name: string }>(envId: number, envName: string, data: R[]): ScopedRow<R>[] {
	return data.map((row) => ({ ...row, envId, envName, rowKey: scopedRowKey(envId, row.id) }));
}

function mergeRest<R extends { id: string; name: string }, St, A>(entries: Entries<R, St, A>) {
	let loading = entries.length > 0;
	const failed: MergedScope<R, St, A>['failed'] = [];
	const scanningEnvIds: number[] = [];
	for (const { envId, envName, state } of entries) {
		if (!state.loading || state.data.length > 0) loading = false;
		if (state.loadError) failed.push({ envId, envName, error: state.loadError });
		if (state.envHasScanning) scanningEnvIds.push(envId);
	}
	return { loading, failed, scanningEnvIds };
}

export function mergeScopedStates<R extends { id: string; name: string }, St, A>(
	entries: Entries<R, St, A>
): MergedScope<R, St, A> {
	const out = mergeRest(entries) as MergedScope<R, St, A>;
	for (const f of FIELDS) (out as unknown as Record<Field, unknown>)[f] = buildField(f, entries, scopedRows);
	return out;
}

/**
 * Memoized mergeScopedStates for a live view. A merged field keeps its previous object
 * when every environment's input for it is the same reference, so a stats tick leaves
 * `data` (and every derived list, filter and sort built on it) untouched. Rows are also
 * cached per environment, keyed on that environment's `data` array.
 */
export function createScopedMerger<R extends { id: string; name: string }, St, A>() {
	let prevEntries: Entries<R, St, A> = [];
	let prev: MergedScope<R, St, A> | null = null;
	const rowCache = new WeakMap<R[], { envId: number; envName: string; rows: ScopedRow<R>[] }>();
	const rowsFor = (envId: number, envName: string, data: R[]) => {
		const hit = rowCache.get(data);
		if (hit && hit.envId === envId && hit.envName === envName) return hit.rows;
		const rows = scopedRows(envId, envName, data);
		rowCache.set(data, { envId, envName, rows });
		return rows;
	};
	const sameEnvs = (a: Entries<R, St, A>, b: Entries<R, St, A>) =>
		a.length === b.length && a.every((e, i) => e.envId === b[i].envId && e.envName === b[i].envName);

	return (entries: Entries<R, St, A>): MergedScope<R, St, A> => {
		const envsSame = prev !== null && sameEnvs(entries, prevEntries);
		const rest = mergeRest(entries);
		const out = {
			...rest,
			failed: envsSame && JSON.stringify(rest.failed) === JSON.stringify(prev!.failed) ? prev!.failed : rest.failed,
			scanningEnvIds: envsSame && rest.scanningEnvIds.join() === prev!.scanningEnvIds.join() ? prev!.scanningEnvIds : rest.scanningEnvIds
		} as MergedScope<R, St, A>;
		for (const f of FIELDS) {
			const unchanged = envsSame && entries.every((e, i) => e.state[f] === prevEntries[i].state[f]);
			(out as unknown as Record<Field, unknown>)[f] = unchanged
				? (prev as unknown as Record<Field, unknown>)[f]
				: buildField(f, entries, rowsFor);
		}
		prevEntries = entries;
		prev = out;
		return out;
	};
}

/** Run `task` for every item, at most `limit` at a time. */
/**
 * Map over items with a bounded number in flight, preserving input order in the result.
 * Unlike forEachLimited it collects return values and does NOT swallow errors: a rejected
 * task rejects the whole call (same failure semantics as Promise.all, just concurrency-capped).
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
	const out = new Array<R>(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			out[i] = await task(items[i]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return out;
}

export interface UpdateEnvGroup {
	envId: number;
	envName: string;
	containerIds: string[];
}

/**
 * Group the pending-update container ids by their environment for a multi-env "update all".
 * Ids whose row is missing, is a system container, or has no envId are left out - the same
 * exclusions the single-env update-count uses. Order follows first appearance per env.
 */
export function groupUpdateIdsByEnv(
	ids: readonly string[],
	rowFor: (id: string) => { systemContainer?: boolean; envId?: number; envName?: string } | undefined
): UpdateEnvGroup[] {
	const rows = [];
	for (const id of ids) {
		const row = rowFor(id);
		if (row) rows.push({ ...row, id });
	}
	return groupUpdateRowsByEnv(rows);
}

/** Same grouping from the rows themselves (each row knows its env), one id per env. */
export function groupUpdateRowsByEnv(
	rows: readonly { id: string; systemContainer?: boolean; envId?: number; envName?: string }[]
): UpdateEnvGroup[] {
	const byEnv = new Map<number, UpdateEnvGroup>();
	for (const row of rows) {
		if (row.systemContainer || row.envId === undefined) continue;
		let g = byEnv.get(row.envId);
		if (!g) { g = { envId: row.envId, envName: row.envName ?? String(row.envId), containerIds: [] }; byEnv.set(row.envId, g); }
		if (!g.containerIds.includes(row.id)) g.containerIds.push(row.id);
	}
	return [...byEnv.values()];
}

export async function forEachLimited<T>(items: readonly T[], limit: number, task: (item: T) => Promise<unknown>): Promise<void> {
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const item = items[next++];
			try {
				await task(item);
			} catch {
				// one environment failing does not stop the others
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * The rows the containers page may show now. The container stores outlive the page, so on
 * return they can still hold another environment's or another scope's rows: a single view
 * shows the store only when it was loaded for the current environment, a multi view only
 * the rows of environments still in scope. `stale` = the store holds rows for something else.
 */
export function visibleContainerRows<R extends { envId?: number }>(
	multi: boolean,
	singleStore: { data: readonly R[]; envId: number | null },
	scoped: readonly R[],
	currentEnvId: number | null,
	scope: readonly number[]
): { rows: R[]; stale: boolean } {
	// Hand back the store's own array when nothing is dropped, so a stats tick does not re-sort.
	if (multi) {
		const rows = scoped.filter((r) => r.envId !== undefined && scope.includes(r.envId));
		return { rows: rows.length === scoped.length ? (scoped as R[]) : rows, stale: false };
	}
	if (singleStore.envId !== currentEnvId) return { rows: [], stale: singleStore.data.length > 0 };
	return { rows: singleStore.data as R[], stale: false };
}


/**
 * Per-env tag/icon overlays for the multi view. Kept in a long-lived instance (created
 * once at module scope by container-scope.ts) so the overlays survive a page navigation
 * like the merged rows do; without this the page re-fetches every environment on re-entry.
 * Pure state, no store/SvelteKit import, so it is unit-testable here.
 */
export interface OverlayEntry {
	tags: { tags: Record<string, number[]>; stack: Record<string, number[]> };
	icons: Record<string, string>;
}
export function createScopeOverlay() {
	const overlay = new Map<number, OverlayEntry>();
	return {
		entries: (): [number, OverlayEntry][] => [...overlay],
		has: (id: number) => overlay.has(id),
		set: (id: number, entry: OverlayEntry) => overlay.set(id, entry),
		clear: () => overlay.clear()
	};
}
