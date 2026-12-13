<script lang="ts">
	import { batchItemKey, groupBatchItems, type BatchItem } from '$lib/utils/batch-groups-core';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import { Progress } from '$lib/components/ui/progress';
	import { Check, X, Loader2, Circle, Ban } from 'lucide-svelte';
	import { onDestroy } from 'svelte';
	import { formatBytes } from '$lib/utils/format';
	import { m } from '$lib/paraglide/messages.js';

	// Functions so the text is read in the active language at render time
	const progressText: Record<string, () => string> = {
		remove: m.batchop_progress_removing,
		start: m.batchop_progress_starting,
		stop: m.batchop_progress_stopping,
		restart: m.batchop_progress_restarting,
		pause: m.batchop_progress_pausing,
		unpause: m.batchop_progress_unpausing,
		down: m.batchop_progress_stopping
	};

	// The operation as a verb, for the "preparing" line
	const operationText: Record<string, () => string> = {
		remove: m.batchop_operation_remove,
		start: m.batchop_operation_start,
		stop: m.batchop_operation_stop,
		restart: m.batchop_operation_restart,
		pause: m.batchop_operation_pause,
		unpause: m.batchop_operation_unpause,
		down: m.batchop_operation_down
	};

	// "{count} containers" etc., so each language can inflect the noun
	const entityCountText: Record<Props['entityType'], (inputs: { count: number }) => string> = {
		containers: m.batchop_count_containers,
		images: m.batchop_count_images,
		volumes: m.batchop_count_volumes,
		networks: m.batchop_count_networks,
		stacks: m.batchop_count_stacks
	};

	// Local type definitions (matching server types)
	type ItemStatus = 'pending' | 'processing' | 'success' | 'error' | 'cancelled';

	type BatchEvent =
		| { type: 'start'; total: number }
		| { type: 'progress'; id: string; name: string; status: ItemStatus; message?: string; error?: string; current: number; total: number }
		| { type: 'complete'; summary: { total: number; success: number; failed: number } }
		| { type: 'error'; error: string };

	interface Props {
		open: boolean;
		title: string;
		operation: string;
		entityType: 'containers' | 'images' | 'volumes' | 'networks' | 'stacks';
		/** An item's envId (multi-environment views) sends it to that environment; else `envId`. */
		items: BatchItem[];
		envId?: number;
		options?: Record<string, any>;
		totalSize?: number;
		onClose: () => void;
		onComplete: () => void;
	}

	let {
		open = $bindable(),
		title,
		operation,
		entityType,
		items,
		envId,
		options = {},
		totalSize,
		onClose,
		onComplete
	}: Props = $props();

	// State
	type ItemState = {
		key: string;
		id: string;
		name: string;
		envName?: string;
		status: ItemStatus;
		error?: string;
	};

	let itemStates = $state<ItemState[]>([]);
	let isRunning = $state(false);
	let isComplete = $state(false);
	let successCount = $state(0);
	let failCount = $state(0);
	let cancelledCount = $state(0);
	// One token per run: closing the dialog retires it, so a run still in flight can
	// neither touch the next run's state nor block the next start.
	let run = { cancelled: false };

	// Progress calculation
	const progress = $derived(() => {
		if (itemStates.length === 0) return 0;
		const completed = itemStates.filter(i => i.status === 'success' || i.status === 'error' || i.status === 'cancelled').length;
		return Math.round((completed / itemStates.length) * 100);
	});

	// Initialize when modal opens
	$effect(() => {
		if (open && items.length > 0 && !isRunning && !isComplete) {
			startOperation();
		}
	});

	// Cleanup on destroy
	onDestroy(() => {
		run.cancelled = true;
	});

	async function startOperation() {
		// Initialize item states
		itemStates = items.map(item => ({
			key: batchItemKey(item),
			id: item.id,
			name: item.name,
			envName: item.envName,
			status: 'pending' as ItemStatus
		}));

		isRunning = true;
		isComplete = false;
		successCount = 0;
		failCount = 0;
		cancelledCount = 0;
		const myRun = { cancelled: false };
		run = myRun;

		try {
			// One request per environment; the counts carry over from group to group. A group
			// that fails as a whole marks its own items failed and the next one still runs.
			for (const group of groupBatchItems(items)) {
				if (myRun.cancelled) break;
				const base = { success: successCount, failed: failCount };
				let groupError = 'Request failed';
				try {
					await runGroup(group, base, myRun);
				} catch (error: any) {
					console.error('Batch operation error:', error);
					groupError = error?.message || groupError;
				}
				if (!myRun.cancelled) failUnfinished(new Set(group.items.map((i) => batchItemKey(i))), groupError);
			}

			if (myRun.cancelled && run === myRun) {
				// Mark remaining items as cancelled
				let cancelCount = 0;
				itemStates = itemStates.map(item => {
					if (item.status === 'pending' || item.status === 'processing') {
						cancelCount++;
						return { ...item, status: 'cancelled' as ItemStatus };
					}
					return item;
				});
				cancelledCount = cancelCount;
			}
		} catch (error: any) {
			console.error('Batch operation error:', error);
		} finally {
			if (run === myRun) {
				isRunning = false;
				isComplete = true;
			}
		}
	}

	async function runGroup(group: { envId?: number; items: BatchItem[] }, base: { success: number; failed: number }, myRun: { cancelled: boolean }) {
		const env = group.envId ?? envId;
		const response = await fetch(`/api/batch${env ? `?env=${env}` : ''}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ operation, entityType, items: group.items.map(({ id, name }) => ({ id, name })), options })
		});

		if (!response.ok) {
			const error = await response.json().catch(() => ({}));
			throw new Error(error.error || 'Request failed');
		}

		const { jobId } = await response.json();

		// Poll job for progress events
		let cursor = 0;
		let pollFailures = 0;
		while (!myRun.cancelled) {
			const jobRes = await fetch(`/api/jobs/${jobId}`).catch(() => null);
			if (!jobRes?.ok) {
				// A blip is retried; only a job we keep failing to read leaves items unknown.
				if (++pollFailures > 3) throw new Error('Lost track of the operation - check the list for its result');
				await new Promise((r) => setTimeout(r, 1000));
				continue;
			}
			pollFailures = 0;
			const job = await jobRes.json();
			if (myRun.cancelled) break;

			// Process new lines since last poll
			const newLines = job.lines.slice(cursor);
			cursor = job.lines.length;
			for (const line of newLines) {
				handleEvent(line.data as BatchEvent, group.envId, base);
			}

			if (job.status === 'error') throw new Error(job.result?.error || 'Request failed');
			if (job.status !== 'running') break;
			await new Promise((r) => setTimeout(r, 500));
		}
	}

	/** Items of a finished group that never got a result count as failed. */
	function failUnfinished(keys: Set<string>, error: string) {
		itemStates = itemStates.map(item => {
			if (!keys.has(item.key) || (item.status !== 'pending' && item.status !== 'processing')) return item;
			failCount++;
			return { ...item, status: 'error' as ItemStatus, error };
		});
	}

	function handleEvent(event: BatchEvent, groupEnvId: number | undefined, base: { success: number; failed: number }) {
		switch (event.type) {
			case 'progress': {
				const key = batchItemKey({ id: event.id, envId: groupEnvId });
				itemStates = itemStates.map(item =>
					item.key === key
						? { ...item, status: event.status, error: event.error }
						: item
				);
				if (event.status === 'success') successCount++;
				if (event.status === 'error') failCount++;
				break;
			}
			case 'complete':
				successCount = base.success + event.summary.success;
				failCount = base.failed + event.summary.failed;
				break;
		}
	}

	function handleCancel() {
		run.cancelled = true;
	}

	function handleClose() {
		if (isRunning) {
			// Confirm before closing during operation
			if (!confirm(m.batchop_confirm_cancel_close())) {
				return;
			}
			handleCancel();
		}
		const ran = isRunning || isComplete;
		run.cancelled = true;
		run = { cancelled: false };
		open = false;
		// Reset state for next use
		itemStates = [];
		isRunning = false;
		isComplete = false;
		successCount = 0;
		failCount = 0;
		cancelledCount = 0;
		onClose();
		if (ran) {
			onComplete();
		}
	}

	function handleOk() {
		run = { cancelled: false };
		open = false;
		itemStates = [];
		isRunning = false;
		isComplete = false;
		successCount = 0;
		failCount = 0;
		cancelledCount = 0;
		onClose();
		onComplete();
	}
</script>

<Dialog.Root bind:open onOpenChange={(isOpen) => !isOpen && handleClose()}>
	<Dialog.Content class="w-full max-w-lg" onInteractOutside={(e) => isRunning && e.preventDefault()}>
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			<Dialog.Description>
				{#if isRunning}
					{m.batchop_processing({ items: entityCountText[entityType]({ count: items.length }) })}
				{:else if isComplete}
					{m.batchop_completed({ count: successCount })}{#if failCount > 0}, {m.batchop_completed_failed({ count: failCount })}{/if}{#if cancelledCount > 0}, {m.batchop_completed_cancelled({ count: cancelledCount })}{/if}{#if totalSize && successCount > 0} ({formatBytes(totalSize)}){/if}
				{:else}
					{m.batchop_preparing({ operation: operationText[operation]?.() ?? operation, items: entityCountText[entityType]({ count: items.length }) })}
				{/if}
			</Dialog.Description>
		</Dialog.Header>

		<!-- Progress bar -->
		<div class="py-2">
			<Progress value={progress()} class="h-2" />
			<div class="text-xs text-muted-foreground mt-1 text-right">
				{progress()}%
			</div>
		</div>

		<!-- Items list -->
		<div class="max-h-80 overflow-y-auto border rounded-md">
			{#each itemStates as item (item.key)}
				<div class="px-3 py-2 border-b last:border-b-0 text-sm {item.status === 'error' ? 'bg-red-50 dark:bg-red-950/20' : ''} {item.status === 'cancelled' ? 'bg-amber-50 dark:bg-amber-950/20' : ''}">
					<div class="flex items-center gap-2">
						<!-- Status icon -->
						<div class="w-5 h-5 flex items-center justify-center flex-shrink-0">
							{#if item.status === 'pending'}
								<Circle class="w-4 h-4 text-muted-foreground" />
							{:else if item.status === 'processing'}
								<Loader2 class="w-4 h-4 text-blue-500 animate-spin" />
							{:else if item.status === 'success'}
								<Check class="w-4 h-4 text-green-500" />
							{:else if item.status === 'error'}
								<X class="w-4 h-4 text-red-500" />
							{:else if item.status === 'cancelled'}
								<Ban class="w-4 h-4 text-amber-500" />
							{/if}
						</div>

						<!-- Item name -->
						<span class="flex-1 truncate font-mono text-xs" title={item.name}>
							{item.name}{#if item.envName}<span class="ml-1.5 font-sans text-muted-foreground">{item.envName}</span>{/if}
						</span>

						<!-- Status text -->
						<span class="text-xs text-muted-foreground flex-shrink-0">
							{#if item.status === 'pending'}
								{m.batchop_status_pending()}
							{:else if item.status === 'processing'}
								{progressText[operation]?.() ?? operation}...
							{:else if item.status === 'success'}
								{m.batchop_status_done()}
							{:else if item.status === 'error'}
								<span class="text-red-500">{m.batchop_status_failed()}</span>
							{:else if item.status === 'cancelled'}
								<span class="text-amber-500">{m.batchop_status_cancelled()}</span>
							{/if}
						</span>
					</div>
					<!-- Error message on separate line -->
					{#if item.status === 'error' && item.error}
						<div class="mt-1 ml-7 text-xs text-red-600 dark:text-red-400 break-words">
							{item.error}
						</div>
					{/if}
				</div>
			{/each}
		</div>

		<!-- Footer: Summary + Button in one row -->
		<div class="flex items-center justify-between pt-2">
			<div class="flex items-center gap-3 text-sm">
				<div class="flex items-center gap-1" title={m.batchop_summary_succeeded()}>
					<Check class="w-4 h-4 text-green-500" />
					<span class="tabular-nums">{successCount}</span>
				</div>
				<div class="flex items-center gap-1" title={m.batchop_summary_failed()}>
					<X class="w-4 h-4 text-red-500" />
					<span class="tabular-nums">{failCount}</span>
				</div>
				<div class="flex items-center gap-1" title={m.batchop_summary_cancelled()}>
					<Ban class="w-4 h-4 text-amber-500" />
					<span class="tabular-nums">{cancelledCount}</span>
				</div>
				<div class="flex items-center gap-1 text-muted-foreground" title={m.batchop_summary_pending()}>
					<Circle class="w-4 h-4" />
					<span class="tabular-nums">{items.length - successCount - failCount - cancelledCount}</span>
				</div>
			</div>
			{#if isRunning}
				<Button variant="outline" size="sm" onclick={handleCancel}>
					{m.batchop_cancel()}
				</Button>
			{:else}
				<Button size="sm" onclick={handleOk}>
					OK
				</Button>
			{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>
