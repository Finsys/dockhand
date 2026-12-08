/**
 * Which environments the resource pages (Containers, Stacks, Volumes, Networks, Images, Terminal) show together. An empty scope
 * means the single-environment view of the current environment; a scope always holds
 * at least two ids, since one selected environment is just that environment.
 */

/** Keep the ids that still exist, once each, in the order of the environment list. */
export function sanitizeScope(scope: readonly number[], available: readonly number[]): number[] {
	const wanted = new Set(scope.map(Number));
	const kept = available.map(Number).filter((id) => wanted.has(id));
	return kept.length >= 2 ? kept : [];
}

/**
 * Tick or untick one environment. Leaving the single view starts from the current
 * environment plus the ticked one; unticking down to one environment returns to the
 * single view of the environment that is left. The current environment always stays
 * one of the ticked ones, so nothing can act on an environment that is not on screen.
 */
export function toggleScope(
	scope: readonly number[],
	id: number,
	currentId: number | null,
	available: readonly number[]
): { scope: number[]; current: number | null } {
	const base = scope.length > 0 ? scope : currentId !== null ? [currentId] : [];
	const next = new Set(base.includes(id) ? base.filter((x) => x !== id) : [...base, id]);
	const kept = available.map(Number).filter((x) => next.has(x));
	if (kept.length >= 2) return { scope: kept, current: inScopeCurrent(kept, currentId) };
	return { scope: [], current: kept[0] ?? currentId };
}

export function toggleInScope(
	scope: readonly number[],
	id: number,
	currentId: number | null,
	available: readonly number[]
): number[] {
	return toggleScope(scope, id, currentId, available).scope;
}

/** The current environment a multi scope allows: unchanged when ticked, else the first ticked one. */
export function inScopeCurrent(scope: readonly number[], currentId: number | null): number | null {
	if (scope.length < 2) return currentId;
	return currentId !== null && scope.includes(currentId) ? currentId : scope[0];
}

export function isMultiScope(scope: readonly number[]): boolean {
	return scope.length >= 2;
}
