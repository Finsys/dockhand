<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Button } from '$lib/components/ui/button';
	import { CircleArrowUp, Check, XCircle } from 'lucide-svelte';
	import UpdateCheckProgress from './UpdateCheckProgress.svelte';
	import { toast } from 'svelte-sonner';
	import { noUpdatesOutcome, summarizeCheck, type UpdateCheckResultItem, type PinnedDigestItem, type NewerVersionItem, type FailedCheckItem, type CheckResult } from '$lib/utils/update-check-outcome';
	import CheckUpdatesToast from './CheckUpdatesToast.svelte';
	import { appendEnvParam } from '$lib/stores/environment';
	import { watchJob } from '$lib/utils/sse-fetch';
	import type { NewerVersion } from '$lib/types';
	import { m } from '$lib/paraglide/messages.js';

	interface Props {
		envId: number | null;
		/** Multi-env scope: check every env in this list in turn. When set it supersedes
		 *  envId, onComplete fires once per env (with its envId), and an env whose check
		 *  fails is skipped so the rest still run. */
		envIds?: number[];
		/** When true and no check is running, the button reflects the "updates found" (green) state — e.g. from persisted pending updates loaded on mount. */
		hasPendingUpdates?: boolean;
		/** Only these containers count toward the result; the stacks page passes its stacks' containers. */
		containerIds?: Set<string>;
		/** Called when a check finishes with the containers that have updates and any failures. */
		onComplete?: (result: {
			withUpdates: UpdateCheckResultItem[];
			failed: FailedCheckItem[];
			newerVersions: NewerVersionItem<NewerVersion>[];
			/** Containers whose tag moved to a new digest but which stay pinned to the old one. */
			pinned: PinnedDigestItem[];
			/** Containers whose update is held by the minimum image age, as id -> hours left. */
			coolingDown: Map<string, number>;
			/** The environment these results are for; set only in the multi-env (envIds) path. */
			envId?: number;
		}) => void;
		/** Multi-env only: called once when a multi check begins, before any per-env
		 *  onComplete, so the caller can reset per-run accumulated state. */
		onStart?: () => void;
		/** Multi-env only: called once after every env's check has finished, for a single
		 *  reconciling refresh (the per-env onComplete fires once per env). */
		onAllComplete?: () => void;
		/** Fired when a check starts (true) and finishes (false), single-env and multi. Lets the
		 *  caller hide controls like "Update all" while a check is still running - its count
		 *  would otherwise climb as each env reports in. */
		onCheckingChange?: (checking: boolean) => void;
		/** The most containers one environment in scope has (the current one in single-env mode). Sizes the progress counter up front so it holds one width for the whole run. */
		maxEnvTotal?: number;
	}

	let { envId, envIds, hasPendingUpdates = false, containerIds, onComplete, onStart, onAllComplete, onCheckingChange, maxEnvTotal }: Props = $props();

	const multiEnvCount = $derived(envIds?.length ?? 0);
	// Digits of the container counter for the run: known up front from maxEnvTotal, otherwise it
	// grows to the largest total seen so far, never shrinking mid-run.
	const plannedDigits = $derived(Math.max(2, String(maxEnvTotal ?? 0).length));
	let runDigits = $state(2);
	$effect(() => { if (progress.total > 0 && String(progress.total).length > runDigits) runDigits = String(progress.total).length; });
	const counterDigits = $derived(Math.max(plannedDigits, runDigits));
	const widestTotal = $derived(10 ** counterDigits - 1);

	type Status = 'idle' | 'checking' | 'found' | 'none' | 'error';
	let status = $state<Status>('idle');
	// Notify the parent whenever the checking state flips, so it can gate controls on it.
	let wasChecking = false;
	$effect(() => {
		const checking = status === 'checking';
		if (checking !== wasChecking) {
			wasChecking = checking;
			onCheckingChange?.(checking);
		}
	});
	// checked/total are the CURRENT environment's own counts (straight from its backend
	// ticks). envIndex/envCount position it in a multi-env run ("env 2 of 3"); both 0 in
	// single-env mode, which hides the prefix.
	let progress = $state({ checked: 0, total: 0, envIndex: 0, envCount: 0 });
	let btnEl = $state<HTMLButtonElement | null>(null);
	let errorTimeout: ReturnType<typeof setTimeout> | null = null;

	function unlockWidth() {
		if (btnEl) btnEl.style.minWidth = '';
	}

	// Reset the button state when the environment changes — a "Latest" result
	// from one environment must not linger on another.
	let lastEnvId = $state<number | null>(null);
	$effect(() => {
		if (envId !== lastEnvId) {
			lastEnvId = envId;
			unlockWidth();
			status = 'idle';
		}
	});

	// Exposed so parents can reset after a related action (e.g. batch update).
	export function reset() {
		unlockWidth();
		status = 'idle';
	}

	onDestroy(() => {
		if (errorTimeout) clearTimeout(errorTimeout);
	});

	// When idle, reflect persisted pending updates as the "found" (green) state.
	const displayStatus = $derived(status === 'idle' && hasPendingUpdates ? 'found' : status);

	type SummaryCounts = { updates: number; newerTags: number; pinned: number; coolingDown: number };
	const NO_COUNTS: SummaryCounts = { updates: 0, newerTags: 0, pinned: 0, coolingDown: 0 };

	// A toast with failures stays until dismissed, so the list can be read.
	function showSummaryToast(counts: SummaryCounts, failed: FailedCheckItem[], headline?: string) {
		toast.custom(CheckUpdatesToast, {
			componentProps: { ...counts, failed, headline, envId },
			duration: failed.length > 0 ? Infinity : undefined,
			unstyled: true
		});
	}

	const failError = () => {
		status = 'error';
		if (errorTimeout) clearTimeout(errorTimeout);
		errorTimeout = setTimeout(() => { status = 'idle'; }, 3000);
		unlockWidth();
	};

	type Summary = ReturnType<typeof summarizeCheck>;

	// Run the check for one environment and return its summarized result, or null if the
	// job failed/returned no results. `onProgress` receives per-container progress ticks.
	async function runCheck(targetEnvId: number | null, onProgress: (p: { checked: number; total: number }) => void): Promise<Summary | null> {
		const response = await fetch(appendEnvParam('/api/containers/check-updates', targetEnvId), { method: 'POST' });
		if (!response.ok) return null;
		const { jobId } = await response.json();
		const data: any = await watchJob(jobId, (line) => {
			if (line.event === 'progress') onProgress(line.data as { checked: number; total: number });
		});
		// A failed/malformed job resolves without a results array - treat as "no result".
		if (!data || !Array.isArray(data.results)) return null;
		return summarizeCheck(data.results as CheckResult<NewerVersion>[], containerIds);
	}

	function toCoolingMap(deferred: Summary['deferred']): Map<string, number> {
		return new Map(deferred.map((r: any) => [r.containerId, r.releaseAgeRemainingHours as number]));
	}

	async function checkForUpdates() {
		if (envIds && envIds.length > 0) return checkMulti(envIds);

		status = 'checking';
		progress = { checked: 0, total: 0, envIndex: 0, envCount: 0 };
		runDigits = 2;
		if (btnEl) btnEl.style.minWidth = `${btnEl.offsetWidth}px`;

		try {
			const result = await runCheck(envId, (p) => { progress = { ...p, envIndex: 0, envCount: 0 }; });
			if (!result) { failError(); return; }
			unlockWidth();
			const { withUpdates, pinned, failed, deferred, newerVersions, counts } = result;

			if (withUpdates.length === 0 && newerVersions.length === 0 && pinned.length === 0) {
				const outcome = noUpdatesOutcome(counts.failed, counts.checkable, deferred.length);
				if (outcome.status === 'error') {
					// Every check failed: nothing is known to be current, so no "Latest" state.
					failError();
				} else {
					// Keep the "Latest" status until re-check / env-switch - don't auto-revert (#1019)
					status = 'none';
				}
				if (failed.length > 0) {
					// Held updates show as their own count; a headline stands in only when there is none.
					if (outcome.headline === 'cooling-down') {
						showSummaryToast({ ...NO_COUNTS, coolingDown: deferred.length }, failed);
					} else {
						showSummaryToast(NO_COUNTS, failed, outcome.headline === 'all-failed' ? m.updates_check_failed_all() : m.updates_rest_up_to_date());
					}
				} else if (deferred.length > 0) {
					toast.info(m.updates_cooling_down({ count: deferred.length }), {
						description: deferred.map((r: any) => m.updates_hours_remaining({ name: r.containerName, count: r.releaseAgeRemainingHours })).join('\n'),
						descriptionClass: 'whitespace-pre-line'
					});
				} else {
					toast.success(m.updates_all_up_to_date());
				}
			} else {
				status = 'found';
				// A newer version tag is a real result even when no digest update exists,
				// so it counts toward the "found" state and the summary.
				showSummaryToast(
					{ updates: withUpdates.length, newerTags: newerVersions.length, pinned: pinned.length, coolingDown: deferred.length },
					failed
				);
			}

			onComplete?.({ withUpdates, failed, newerVersions, pinned, coolingDown: toCoolingMap(deferred) });
		} catch {
			failError();
		}
	}

	// Multi-env check: run each env in turn, routing its results to the caller (with the
	// envId) so it lands in that env's store. An env whose check fails is skipped. The
	// button shows "<env N of M>: <checked>/<total>" - the current env's own progress
	// against its own backend total, so the counter neither climbs a lazily-grown
	// denominator nor stalls when one env has fewer containers than another.
	async function checkMulti(ids: number[]) {
		status = 'checking';
		progress = { checked: 0, total: 0, envIndex: 0, envCount: ids.length };
		runDigits = 2;
		if (btnEl) btnEl.style.minWidth = `${btnEl.offsetWidth}px`;
		onStart?.();

		let totalUpdates = 0, totalNewer = 0, totalPinned = 0, totalCooling = 0, anyResult = false;
		const allFailed: FailedCheckItem[] = [];

		let envIndex = 0;
		for (const eid of ids) {
			envIndex++;
			progress = { checked: 0, total: 0, envIndex, envCount: ids.length };
			let result: Summary | null = null;
			try {
				result = await runCheck(eid, (p) => { progress = { ...p, envIndex, envCount: ids.length }; });
			} catch {
				result = null;
			}
			if (!result) continue; // env offline/failed - skip, keep the rest
			anyResult = true;
			totalUpdates += result.withUpdates.length;
			totalNewer += result.newerVersions.length;
			totalPinned += result.pinned.length;
			totalCooling += result.deferred.length;
			allFailed.push(...result.failed);
			onComplete?.({
				withUpdates: result.withUpdates,
				failed: result.failed,
				newerVersions: result.newerVersions,
				pinned: result.pinned,
				coolingDown: toCoolingMap(result.deferred),
				envId: eid
			});
		}

		unlockWidth();
		// One reconciling refresh after every env, whatever the outcome.
		onAllComplete?.();
		if (!anyResult) { failError(); return; }

		const found = totalUpdates > 0 || totalNewer > 0 || totalPinned > 0;
		status = found ? 'found' : 'none';
		if (found || allFailed.length > 0) {
			showSummaryToast({ updates: totalUpdates, newerTags: totalNewer, pinned: totalPinned, coolingDown: totalCooling }, allFailed);
		} else if (totalCooling > 0) {
			toast.info(m.updates_cooling_down({ count: totalCooling }));
		} else {
			toast.success(m.updates_all_up_to_date());
		}
	}
</script>

<Button
	bind:ref={btnEl}
	size="sm"
	variant="outline"
	onclick={checkForUpdates}
	disabled={status === 'checking'}
	title={m.updates_check_title()}
	class="relative overflow-hidden"
>
	<!-- Invisible copies of the widest counter and the widest idle label share one grid cell with the content, so the button keeps one width through the whole run. -->
	<span class="grid place-items-center">
		<span class="invisible col-start-1 row-start-1 inline-flex items-center gap-1.5" aria-hidden="true"><CircleArrowUp class="w-3.5 h-3.5" /><UpdateCheckProgress envIndex={multiEnvCount} envCount={multiEnvCount} checked={widestTotal} total={widestTotal} digits={counterDigits} /></span>
		<span class="invisible col-start-1 row-start-1 inline-flex items-center gap-1.5" aria-hidden="true"><Check class="w-3.5 h-3.5 mr-1" />{m.updates_check()}</span>
		<span class="col-start-1 row-start-1 inline-flex items-center gap-1.5">
			{#if displayStatus === 'checking'}
				<CircleArrowUp class="w-3.5 h-3.5 animate-spin" />
				<UpdateCheckProgress envIndex={progress.envIndex} envCount={progress.envCount} checked={progress.checked} total={progress.total} digits={counterDigits} />
			{:else if displayStatus === 'none' || displayStatus === 'found'}
				<Check class="w-3.5 h-3.5 mr-1 text-green-600" />
				{m.updates_check()}
			{:else if displayStatus === 'error'}
				<XCircle class="w-3.5 h-3.5 mr-1 text-destructive" />
				{m.updates_check()}
			{:else}
				<CircleArrowUp class="w-3.5 h-3.5" />
				{m.updates_check()}
			{/if}
		</span>
	</span>
	{#if displayStatus === 'checking' && progress.total > 0}
		<div
			class="absolute bottom-0 left-0 h-px bg-foreground transition-[width] duration-150 ease-out"
			style="width: {(progress.checked / progress.total) * 100}%"
		></div>
	{/if}
</Button>
