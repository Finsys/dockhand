// The rows a list view last showed, kept across page visits: coming back renders them at
// once and the page's own fetch replaces them in the background. One entry per view, for
// the last scope only, so a different scope never shows another scope's rows.

/** Key of what a view shows: the environment scope in multi view, else the one environment. */
export function viewScopeKey(scope: readonly number[], envId: number | null | undefined): string | null {
	if (scope.length >= 2) return `m:${scope.join(',')}`;
	return envId == null ? null : `s:${envId}`;
}

const caches = new Set<{ clear(): void }>();

/** Forget every view's rows, so the next user signed in to this tab never sees them. */
export function clearViewCaches() {
	for (const c of caches) c.clear();
}

export function createViewCache<T>() {
	let entry: { key: string; value: T } | null = null;
	const cache = {
		get(key: string | null): T | undefined {
			return key !== null && entry?.key === key ? entry.value : undefined;
		},
		set(key: string | null, value: T) {
			if (key !== null) entry = { key, value };
		},
		clear() {
			entry = null;
		}
	};
	caches.add(cache);
	return cache;
}
