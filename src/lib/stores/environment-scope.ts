import { writable, derived, get } from 'svelte/store';
import { browser } from '$app/environment';
import { environments, currentEnvironment } from '$lib/stores/environment';
import { sanitizeScope, toggleScope, inScopeCurrent } from '$lib/utils/environment-scope-core';
import { isScopeRoute } from '$lib/utils/header-routes';

const STORAGE_KEY = 'dockhand:environment-scope';

function load(): number[] {
	if (!browser) return [];
	try {
		const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
		return Array.isArray(parsed) ? parsed.map(Number).filter(Number.isFinite) : [];
	} catch {
		return [];
	}
}

const raw = writable<number[]>(load());

function save(ids: number[]) {
	if (browser) {
		try {
			if (ids.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
			else localStorage.removeItem(STORAGE_KEY);
		} catch {
			// storage unavailable: the scope lasts for this page only
		}
	}
	raw.set(ids);
}

const availableIds = () => get(environments).map((e) => e.id);

function setCurrent(id: number | null) {
	if (id === null || id === get(currentEnvironment)?.id) return;
	const env = get(environments).find((e) => e.id === id);
	if (env) currentEnvironment.set({ id: env.id, name: env.name, highlightChanges: env.highlightChanges });
}

/**
 * Environments the resource pages (Containers, Stacks, Volumes, Networks, Images, Terminal) show together, in list order. Empty
 * means the single view of the current environment. Read against the live list, so a
 * deleted or no longer accessible environment drops out on its own.
 */
export const environmentScope = {
	// Sanitize against the live list so a deleted or inaccessible environment drops out
	// on its own - but ONLY once the list has loaded. Before then the list is empty,
	// which would wrongly collapse a persisted multi-env scope to the single view for a
	// tick (and flip the pages back to a single-environment fetch mid-load).
	subscribe: derived([raw, environments, environments.loaded], ([ids, list, loaded]) =>
		loaded ? sanitizeScope(ids, list.map((e) => e.id)) : ids
	).subscribe,
	toggle(id: number) {
		const next = toggleScope(get(environmentScope), id, get(currentEnvironment)?.id ?? null, availableIds());
		save(next.scope);
		setCurrent(next.current);
	},
	selectAll() {
		save(sanitizeScope(availableIds(), availableIds()));
	},
	clear() {
		save([]);
	}
};

/**
 * The environments in the current multi-env scope, as the create modals' env picker wants
 * them: {id, name}[] when two or more are ticked, else empty (single view hides the picker).
 */
export const environmentsInScope = derived(
	[environmentScope, environments],
	([ids, list]) =>
		ids.length >= 2 ? list.filter((e) => ids.includes(e.id)).map((e) => ({ id: e.id, name: e.name })) : []
);

/** Whether the page on screen is one of the scope pages; kept in sync by the root layout. */
export const onScopeRoute = writable(browser && isScopeRoute(location.pathname));

/** True while a scope page shows several environments at once. */
export const multiScope = derived([environmentScope, onScopeRoute], ([scope, onRoute]) => onRoute && scope.length >= 2);

/**
 * The environment a dialog or panel falls back to when it is given none: the current
 * one in the single view, NONE in the multi view, where every action names its own.
 */
export const fallbackEnv = derived([multiScope, currentEnvironment], ([multi, current]) => (multi ? null : current));

/**
 * Make an environment current. Picking one environment leaves the multi view; with
 * keepScope a jump to an environment that is already ticked keeps it.
 */
export function enterEnvironment(id: number, keepScope = false) {
	const scope = get(environmentScope);
	if (scope.length > 0 && (!keepScope || !scope.includes(id))) save([]);
	setCurrent(id);
}

// On a scope page the current environment is always one of the ticked ones (a persisted
// scope, a deleted environment, or a caller setting it directly can break that). Pages
// that show one environment (/logs, /registry, ...) pick freely and keep the scope.
if (browser) {
	derived([environmentScope, currentEnvironment, onScopeRoute], (x) => x).subscribe(([scope, current, onRoute]) => {
		if (onRoute) setCurrent(inScopeCurrent(scope, current?.id ?? null));
	});
}
