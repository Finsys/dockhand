import { get } from 'svelte/store';
import { environments } from '$lib/stores/environment';
import {
	mergeScopedResources,
	type MergedResources,
	type ScopedResult
} from '$lib/utils/scoped-fetch-core';
import { forEachLimited } from '$lib/utils/container-scope-core';

// Environments fetched at once: the rest wait, so a large scope arrives in waves
// instead of one burst against every daemon.
const CONCURRENCY = 4;

/**
 * Fetch one list resource (volumes, networks, images, stacks) across every environment
 * in `envIds` and merge the results for a multi-environment view. `fetchRows` performs
 * the per-environment load (it may hit several endpoints and shape the rows); it should
 * throw on failure so that environment is reported in `failed` without sinking the rest.
 * `identityOf` returns a row's identity within its environment (name or id).
 */
export async function fetchScopedResource<R>(
	envIds: readonly number[],
	fetchRows: (envId: number) => Promise<R[]>,
	identityOf: (row: R) => string,
	signal?: AbortSignal,
	/** Called as each environment finishes: the merge so far, and the envs still loading. */
	onProgress?: (partial: MergedResources<R>, pendingEnvIds: number[]) => void
): Promise<MergedResources<R>> {
	const names = new Map(get(environments).map((e) => [e.id, e.name]));
	const results = new Array<ScopedResult<R>>(envIds.length);

	// Enumerate so the bounded pool can place each result back in scope order; the task
	// captures its own failure into `results` (forEachLimited only swallows to keep the
	// pool going), so a down host lands in `failed` instead of sinking the rest.
	await forEachLimited(
		envIds.map((envId, i) => ({ envId, i })),
		CONCURRENCY,
		async ({ envId, i }) => {
			const envName = names.get(envId) ?? String(envId);
			if (signal?.aborted) {
				results[i] = { envId, envName, rows: null, error: 'aborted' };
				return;
			}
			try {
				results[i] = { envId, envName, rows: await fetchRows(envId) };
			} catch (e) {
				results[i] = { envId, envName, rows: null, error: e instanceof Error ? e.message : String(e) };
			}
			if (onProgress && !signal?.aborted) {
				const done = results.filter(Boolean);
				onProgress(mergeScopedResources(done, identityOf), envIds.filter((_, k) => !results[k]));
			}
		}
	);
	return mergeScopedResources(results, identityOf);
}
