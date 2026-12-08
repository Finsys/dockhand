<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Button } from '$lib/components/ui/button';
	import { CircleArrowUp, Check, XCircle } from 'lucide-svelte';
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
	}

	let { envId, envIds, hasPendingUpdates = false, containerIds, onComplete, onStart, onAllComplete, onCheckingChange }: Props = $props();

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
	let progress = $state({ checked: 0, total: 0 });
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
		progress = { checked: 0, total: 0 };
		if (btnEl) btnEl.style.minWidth = `${btnEl.offsetWidth}px`;

		try {
			const result = await runCheck(envId, (p) => { progress = p; });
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
	// button shows aggregate progress and one combined summary toast.
	async function checkMulti(ids: number[]) {
		status = 'checking';
		progress = { checked: 0, total: 0 };
		if (btnEl) btnEl.style.minWidth = `${btnEl.offsetWidth}px`;
		onStart?.();

		let totalUpdates = 0, totalNewer = 0, totalPinned = 0, totalCooling = 0, anyResult = false;
		const allFailed: FailedCheckItem[] = [];
		// Per-env progress is reported against that env's own total; accumulate a global
		// checked/total so the bar reflects the whole scope. Each env's total is learned
		// from its first progress tick and added to the running total as it arrives.
		let doneBefore = 0;
		let totalSoFar = 0;

		for (const eid of ids) {
			let envTotal = 0;
			let result: Summary | null = null;
			try {
				result = await runCheck(eid, (p) => {
					if (p.total > envTotal) { totalSoFar += p.total - envTotal; envTotal = p.total; }
					progress = { checked: doneBefore + p.checked, total: totalSoFar };
				});
			} catch {
				result = null;
			}
			doneBefore += envTotal;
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
	{#if displayStatus === 'checking'}
		<CircleArrowUp class="w-3.5 h-3.5 animate-spin" />
		{#if progress.total > 0}
			<span class="tabular-nums">{m.updates_checking_progress({ checked: String(progress.checked).padStart(String(progress.total).length, ' '), total: progress.total })}</span>
			<div
				class="absolute bottom-0 left-0 h-px bg-foreground transition-[width] duration-150 ease-out"
				style="width: {(progress.checked / progress.total) * 100}%"
			></div>
		{:else}
			{m.updates_check()}
		{/if}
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
</Button>
