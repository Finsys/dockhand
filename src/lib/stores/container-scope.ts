import { writable, derived, get, type Readable } from 'svelte/store';
import { createContainerStore, type ContainerStoreState } from '$lib/stores/containers';
import { environments } from '$lib/stores/environment';
import { mergeScopedStates, createScopedMerger, forEachLimited, createScopeOverlay, type MergedScope } from '$lib/utils/container-scope-core';
import type { ContainerInfo, ContainerStats } from '$lib/types';
import type { AutoUpdateSetting } from '$lib/stores/containers';

type Store = ReturnType<typeof createContainerStore>;
export type ScopedContainers = MergedScope<ContainerInfo, ContainerStats, AutoUpdateSetting>;

// Environments refreshed at once: the rest wait, so a large scope arrives in waves
// instead of one burst against every daemon.
const CONCURRENCY = 4;

const stores = new Map<number, Store>();
const scopeIds = writable<number[]>([]);

/**
 * Per-env tag/icon overlays for the multi view, kept here (not in the page component) so
 * they survive a page navigation like the merged rows do. Without this the overlays reset
 * on every mount and the page re-fetches every environment on re-entry although the rows
 * are still cached. Cleared on sign-out together with the rows (resetUserViewState).
 */
export const scopeOverlay = createScopeOverlay();

// Merges at most this often. Every environment's stats stream and refresh lands as
// separate store updates; one merge per window keeps the page cost independent of
// how many environments are in scope.
const MERGE_INTERVAL_MS = 250;

// One merger for the store's lifetime, so a scope change keeps the row cache of the
// environments that stay in scope.
const merge = createScopedMerger<ContainerInfo, ContainerStats, AutoUpdateSetting>();

const merged: Readable<ScopedContainers> = derived(
	[scopeIds, environments],
	([ids, envList], set) => {
		const names = new Map(envList.map((e) => [e.id, e.name]));
		const live = ids.map((id) => stores.get(id)).filter((s): s is Store => !!s);
		if (live.length === 0) {
			set(mergeScopedStates([]));
			return;
		}
		const latest = new Map<number, ContainerStoreState>();
		const flush = () => {
			timer = null;
			lastFlush = performance.now();
			set(merge(ids.filter((id) => latest.has(id)).map((id) => ({
				envId: id,
				envName: names.get(id) ?? String(id),
				state: latest.get(id)!
			}))));
		};
		let timer: ReturnType<typeof setTimeout> | null = null;
		let lastFlush = 0;
		let subscribing = true;
		const emit = () => {
			if (subscribing || timer) return;
			timer = setTimeout(flush, Math.max(0, MERGE_INTERVAL_MS - (performance.now() - lastFlush)));
		};
		const unsubs = ids.map((id) =>
			stores.get(id)!.subscribe((s) => {
				latest.set(id, s);
				emit();
			})
		);
		// The scope itself changed: show it at once, cached rows included.
		subscribing = false;
		flush();
		return () => {
			if (timer) clearTimeout(timer);
			unsubs.forEach((u) => u());
		};
	},
	mergeScopedStates([])
);

/**
 * Container state for a multi-environment view: one ordinary container store per
 * environment in scope, merged for the page. The single-environment page keeps using
 * `containerStore` and never touches this.
 */
export const containerScope = {
	subscribe: merged.subscribe,
	/**
	 * Follow the scope and return the environments that were not in it before. A store
	 * dropped from a non-empty scope is parked (stream stopped, rows kept) so ticking the
	 * environment again shows its rows at once; leaving the multi view drops them all.
	 */
	setScope(ids: number[]): number[] {
		const prev = get(scopeIds);
		const added = ids.filter((id) => !prev.includes(id));
		for (const id of ids) if (!stores.has(id)) stores.set(id, createContainerStore({ quiet: true }));
		for (const id of [...stores.keys()]) if (!ids.includes(id)) {
			if (ids.length === 0) {
				stores.get(id)!.clear();
				stores.delete(id);
			} else stores.get(id)!.stopStats();
		}
		scopeIds.set([...ids]);
		return added;
	},
	storeFor(envId: number): Store | undefined {
		return stores.get(envId);
	},
	/** Full refresh of the given environments (default: the whole scope). */
	refresh(envIds: number[] = get(scopeIds)) {
		return forEachLimited(envIds, CONCURRENCY, (id) => stores.get(id)?.refresh(id) ?? Promise.resolve());
	},
	refreshContainers(envId?: number) {
		if (envId !== undefined) return stores.get(envId)?.refreshContainers(envId);
		return forEachLimited(get(scopeIds), CONCURRENCY, (id) => stores.get(id)!.refreshContainers(id));
	},
	refreshStats() {
		return forEachLimited(get(scopeIds), CONCURRENCY, (id) => stores.get(id)!.refreshStats(id));
	},
	loadPendingUpdates(envId?: number) {
		if (envId !== undefined) return stores.get(envId)?.loadPendingUpdates(envId);
		return forEachLimited(get(scopeIds), CONCURRENCY, (id) => stores.get(id)!.loadPendingUpdates(id));
	}
};
