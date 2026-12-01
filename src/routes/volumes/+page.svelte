<svelte:head>
	<title>{m.nav_volumes()} - Dockhand</title>
</svelte:head>

<script module lang="ts">
	import { createViewCache } from '$lib/utils/view-cache';
	// Last rows shown, kept across visits so the list renders at once (see view-cache.ts).
	const viewCache = createViewCache<{ rows: unknown[]; failed: { envId: number; envName: string; error: string }[] }>();
</script>

<script lang="ts">
	import { base } from '$app/paths';
	import type { BatchItem } from '$lib/utils/batch-groups-core';
	import { onMount, onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { SearchInput } from '$lib/components/ui/search-input';
	import { Trash2, Plus, Eye, Check, XCircle, RefreshCw, Icon, AlertTriangle, X, HardDrive, Stamp, FolderOpen, Download, Database, Server, CircleDot, Circle } from 'lucide-svelte';
	import { broom } from '@lucide/lab';
	import ConfirmPopover from '$lib/components/ConfirmPopover.svelte';
	import EnvironmentIcon from '$lib/components/EnvironmentIcon.svelte';
	import BatchOperationModal from '$lib/components/BatchOperationModal.svelte';
	import CreateVolumeModal from './CreateVolumeModal.svelte';
	import VolumeInspectModal from './VolumeInspectModal.svelte';
	import VolumeBrowserModal from './VolumeBrowserModal.svelte';
	import CloneVolumeModal from './CloneVolumeModal.svelte';
	import ContainerInspectModal from '../containers/ContainerInspectModal.svelte';
	import { appSettings } from '$lib/stores/settings';
	import ContainerIcon from '$lib/components/ContainerIcon.svelte';
	import type { VolumeInfo } from '$lib/types';
	import { currentEnvironment, environments, appendEnvParam, clearStaleEnvironment } from '$lib/stores/environment';
	import { environmentScope } from '$lib/stores/environment-scope';
	// The environments store's first-fetch flag, so the no-environment empty state
	// never flashes before the environment list has loaded.
	const environmentsLoaded = environments.loaded;
	import { fetchScopedResource } from '$lib/stores/scoped-fetch';
	import { singleFlight, progressiveRows, replaceEnvRows, createEnvFetchGuard } from '$lib/utils/scoped-fetch-core';
	import { viewScopeKey } from '$lib/utils/view-cache';
	import type { ScopedResourceRow } from '$lib/utils/scoped-fetch-core';
	import { rowKeyOf, envOfRow, rowEnvLabel } from '$lib/utils/scoped-row-core';
	import MultiSelectFilter from '$lib/components/MultiSelectFilter.svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import { onDockerEvent, onScopedDockerEvents, isVolumeListChange } from '$lib/stores/events';
	import { canAccess } from '$lib/stores/auth';
	import { formatDateTime } from '$lib/stores/settings';
	import { EmptyState, NoEnvironment } from '$lib/components/ui/empty-state';
	import { DataGrid } from '$lib/components/data-grid';
	import { m } from '$lib/paraglide/messages.js';

	type SortField = 'name' | 'driver' | 'type' | 'stack' | 'created' | 'environment';
	type SortDirection = 'asc' | 'desc';

	// Several environments ticked in the selector show together. Every row then carries
	// its own envId, and per-row actions go to that environment (envOf).
	const multi = $derived($environmentScope.length >= 2);
	type Row = VolumeInfo & { envId?: number; envName?: string; rowKey?: string };

	const cachedView = viewCache.get(viewScopeKey($environmentScope, $currentEnvironment?.id));
	let volumes = $state<Row[]>((cachedView?.rows as Row[]) ?? []);
	let loading = $state(!cachedView);
	let envId = $state<number | null>(null);
	// Environments whose list fetch failed in the multi view, with the reason.
	let scopeFailed = $state<{ envId: number; envName: string; error: string }[]>(cachedView?.failed ?? []);

	/** The environment a row belongs to: its own in the multi view (never a fallback), the page's otherwise. */
	function envOf(v: { envId?: number } | null | undefined): number | null {
		return envOfRow(v, multi ? null : envId);
	}
	/** The grid/selection key for a volume: env-qualified in the multi view. */
	function keyOf(v: Row): string {
		return multi ? (v.rowKey ?? rowKeyOf(true, v.envId, v.name)) : v.name;
	}
	/** The row's environment NAME, resolved live so it is never a bare id mid-load. */
	const envLabel = (row: Row) => rowEnvLabel(row, $environments);

	// Polling interval - module scope for cleanup in onDestroy
	let refreshInterval: ReturnType<typeof setInterval> | null = null;
	// List changes come live: the current environment's stream in the single view, one
	// stream for all ticked environments in the multi view (a burst refetches the hosts it
	// came from, once).
	let eventRefreshTimer: ReturnType<typeof setTimeout> | null = null;
	const eventEnvs = new Set<number>();
	// Keyed by a string so a re-emitted but unchanged scope does not reopen the streams.
	const eventScopeKey = $derived(multi ? [...$environmentScope].sort((a, b) => a - b).join(',') : '');
	$effect(() => {
		const scope = eventScopeKey ? eventScopeKey.split(',').map(Number) : null;
		const stop = scope
			? onScopedDockerEvents(scope, (env, event) => {
					if (!isVolumeListChange(event)) return;
					eventEnvs.add(env);
					if (eventRefreshTimer) clearTimeout(eventRefreshTimer);
					eventRefreshTimer = setTimeout(() => {
						eventRefreshTimer = null;
						const ids = [...eventEnvs];
						eventEnvs.clear();
						refetchScopedEnvs(ids);
					}, 300);
				})
			: onDockerEvent((event) => {
					if (envId && isVolumeListChange(event)) fetchVolumes();
				});
		return () => {
			stop();
			if (eventRefreshTimer) clearTimeout(eventRefreshTimer);
		};
	});

	// Search and sort state - with debounce
	let searchInput = $state('');
	let searchQuery = $state('');
	let sortField = $state<SortField>('name');
	let sortDirection = $state<SortDirection>('asc');

	// Filter state
	let driverFilter = $state<string[]>([]);
	let usageFilter = $state<string[]>([]);

	// Driver icon mapping
	const driverIconMap: Record<string, { icon: any; color: string }> = {
		local: { icon: Database, color: 'text-emerald-500' },
		nfs: { icon: Server, color: 'text-sky-500' },
		cifs: { icon: Server, color: 'text-sky-500' },
		tmpfs: { icon: Database, color: 'text-amber-500' }
	};

	// Available filter options (derived from current volumes)
	const driverOptions = $derived(
		[...new Set(volumes.map(v => v.driver))].sort().map(d => {
			const mapping = driverIconMap[d] || { icon: Database, color: 'text-muted-foreground' };
			return { value: d, label: d, icon: mapping.icon, color: mapping.color };
		})
	);

	// Usage filter options (static)
	const usageOptions = [
		{ value: 'in-use', label: m.volumes_list_filter_in_use(), icon: CircleDot, color: 'text-emerald-500' },
		{ value: 'unused', label: m.volumes_list_filter_unused(), icon: Circle, color: 'text-muted-foreground' }
	];

	// Confirmation popover state
	let confirmDeleteName = $state<string | null>(null);

	// Delete error state; `key` matches the row (env-qualified in the multi view),
	// `name` is shown to the user.
	let deleteError = $state<{ key: string; name: string; message: string } | null>(null);

	// Timeout tracking for cleanup
	let pendingTimeouts: ReturnType<typeof setTimeout>[] = [];

	// Multi-select state
	let selectedVolumes = $state<Set<string>>(new Set());
	// A selection belongs to the environments it was made in: the same names and ids
	// exist on other hosts, so a switch must not carry it over.
	const selectionEnvKey = $derived(multi ? $environmentScope.join(',') : String($currentEnvironment?.id ?? ''));
	let selectionEnvKeySeen = '';
	$effect(() => {
		if (selectionEnvKey !== selectionEnvKeySeen) {
			selectionEnvKeySeen = selectionEnvKey;
			selectedVolumes = new Set();
		}
	});
	let confirmBulkRemove = $state(false);

	// Row highlighting state
	let highlightedRowId = $state<string | null>(null);

	// Batch operation modal state
	let showBatchOpModal = $state(false);
	let batchOpTitle = $state('');
	let batchOpOperation = $state('');
	let batchOpItems = $state<BatchItem[]>([]);

	// Selection keys by keyOf, so a volume name on two environments stays two selections.
	const allFilteredSelected = $derived(
		filteredVolumes.length > 0 && filteredVolumes.every(v => selectedVolumes.has(keyOf(v as Row)))
	);
	const someFilteredSelected = $derived(
		filteredVolumes.some(v => selectedVolumes.has(keyOf(v as Row))) && !allFilteredSelected
	);
	const selectedInFilter = $derived(
		filteredVolumes.filter(v => selectedVolumes.has(keyOf(v as Row)))
	);

	function selectNone() {
		selectedVolumes = new Set();
	}

	function bulkRemove() {
		batchOpTitle = m.volumes_list_batch_removing({ count: selectedInFilter.length });
		batchOpOperation = 'remove';
		batchOpItems = selectedInFilter.map((v: Row) => (multi ? { id: v.name, name: v.name, envId: v.envId, envName: v.envName } : { id: v.name, name: v.name }));
		showBatchOpModal = true;
	}

	function handleBatchComplete() {
		selectedVolumes = new Set();
		fetchVolumes();
	}

	// Modal state
	let showCreateModal = $state(false);
	let showInspectModal = $state(false);
	let inspectVolumeName = $state('');
	let showBrowserModal = $state(false);
	let browseVolumeName = $state('');
	let showCloneModal = $state(false);
	let cloneVolumeName = $state('');
	let exportingVolume = $state<string | null>(null);

	// Container inspect modal state
	let showContainerInspectModal = $state(false);
	let inspectContainerId = $state('');
	let inspectContainerName = $state('');

	// The environment the open modal / running export acts in (the row's env in the
	// multi view, the current environment otherwise).
	let actionEnvId = $state<number | null>(null);

	// Prune state
	let confirmPrune = $state(false);
	let pruneStatus = $state<'idle' | 'pruning' | 'success' | 'error'>('idle');

	// Debounce search input
	let searchTimeout: ReturnType<typeof setTimeout>;
	$effect(() => {
		const input = searchInput; // Track dependency
		clearTimeout(searchTimeout);
		searchTimeout = setTimeout(() => {
			searchQuery = input;
		}, 200);
		return () => clearTimeout(searchTimeout);
	});

	// Track if initial fetch has been done
	let initialFetchDone = $state(false);

	// Subscribe to environment changes using $effect
	$effect(() => {
		const env = $currentEnvironment;
		const newEnvId = env?.id ?? null;
		// The multi view refetches on scope changes; the current env changing there fetches nothing.
		if (multi && initialFetchDone) {
			envId = newEnvId;
			return;
		}

		// Only fetch if environment actually changed or this is initial load
		if (env && (newEnvId !== envId || !initialFetchDone)) {
			envId = newEnvId;
			initialFetchDone = true;
			// Mark the scope the mount fetch covers so the scope effect does not refetch it.
			lastScopeKey = $environmentScope.join(',');
			fetchVolumes();
		} else if (!env) {
			// No environment - clear data and stop loading
			volumesGuard.abort();
			envId = null;
			volumes = [];
			loading = false;
		}
	});

	// The multi view follows the ticked environments: refetch when the scope changes,
	// and when it collapses back to a single environment fall back to the single fetch.
	// Seeded with the current scope so the first run does not duplicate the fetch the
	// environment effect already issues on mount.
	let lastScopeKey = $state<string | null>(null);
	$effect(() => {
		const key = $environmentScope.join(',');
		if (!initialFetchDone || key === lastScopeKey) return;
		lastScopeKey = key;
		scopeFailed = [];
		// A run for the previous scope must not hold the new one back on a slow host.
		fetchScopedVolumesOnce.abort();
		fetchVolumes();
	});

	// Filtered and sorted volumes - use $derived.by for complex logic
	const filteredVolumes = $derived.by(() => {
		let result = volumes;

		// Filter by driver
		if (driverFilter.length > 0) {
			result = result.filter(vol => driverFilter.includes(vol.driver));
		}

		// Filter by usage
		if (usageFilter.length > 0) {
			result = result.filter(vol => {
				const isInUse = vol.usedBy && vol.usedBy.length > 0;
				if (usageFilter.includes('in-use') && usageFilter.includes('unused')) {
					return true; // Both selected = show all
				}
				if (usageFilter.includes('in-use')) {
					return isInUse;
				}
				if (usageFilter.includes('unused')) {
					return !isInUse;
				}
				return true;
			});
		}

		// Filter by search query
		if (searchQuery.trim()) {
			const query = searchQuery.toLowerCase();
			result = result.filter(vol =>
				vol.name.toLowerCase().includes(query) ||
				(vol.labels['com.docker.compose.project'] || '').toLowerCase().includes(query) ||
				// Match the driver_opts type (e.g. "nfs", "cifs") so users can
				// quickly find network-mounted volumes by typing the protocol.
				(vol.options?.type || '').toLowerCase().includes(query)
			);
		}

		// Sort
		result = [...result].sort((a, b) => {
			let cmp = 0;
			switch (sortField) {
				case 'name':
					cmp = a.name.localeCompare(b.name);
					break;
				case 'driver':
					cmp = a.driver.localeCompare(b.driver);
					break;
				case 'type':
					// Volumes without driver_opts.type sort below those with one.
					cmp = (a.options?.type || '').localeCompare(b.options?.type || '');
					break;
				case 'stack':
					const stackA = a.labels['com.docker.compose.project'] || '';
					const stackB = b.labels['com.docker.compose.project'] || '';
					cmp = stackA.localeCompare(stackB);
					break;
				case 'created':
					cmp = new Date(a.created).getTime() - new Date(b.created).getTime();
					break;
				case 'environment':
					cmp = ((a as Row).envName ?? '').localeCompare((b as Row).envName ?? '');
					break;
			}
			// Secondary sort by name for stability when primary values are equal
			if (cmp === 0 && sortField !== 'name') {
				cmp = a.name.localeCompare(b.name);
			}
			return sortDirection === 'asc' ? cmp : -cmp;
		});

		return result;
	});


	const volumesGuard = createEnvFetchGuard();

	async function fetchVolumes() {
		if (multi) return fetchScopedVolumesOnce();
		const cacheKey = viewScopeKey([], envId);
		// A slow load for env A must not repaint the list after a switch to env B: the guard
		// aborts the previous load and marks a superseded one stale.
		const token = volumesGuard.begin(envId);
		// The same env already loading: it finishes, then loads once more (see the guard).
		if (!token) return;
		loading = true;
		try {
			const response = await fetch(appendEnvParam('/api/volumes', envId), { signal: token.signal });
			if (!response.ok) {
				// Handle stale environment ID (e.g., after database reset)
				if (response.status === 404 && envId) {
					clearStaleEnvironment(envId);
					environments.refresh();
					return;
				}
				throw new Error(`HTTP ${response.status}: ${response.statusText}`);
			}
			const data = await response.json();
			// The scope can flip to multi, or the env can change, while this single-env fetch
			// is in flight; do not clobber the newer view with this environment's data.
			if (multi || volumesGuard.isStale(token)) return;
			volumes = data;
			scopeFailed = [];
			viewCache.set(cacheKey, { rows: data, failed: [] });
		} catch (error) {
			if (error instanceof DOMException && error.name === 'AbortError') return;
			console.error('Failed to fetch volumes:', error);
			toast.error(m.volumes_list_toast_load_failed());
		} finally {
			if (!volumesGuard.isStale(token)) loading = false;
			if (volumesGuard.end(token)) void fetchVolumes();
		}
	}

	// Fetch volumes for every environment in scope and show them together.
	// Docker events and scope changes can fire faster than a whole scope loads: one load
	// at a time, the rest coalesce into one more, so an older load never lands last.
	const fetchScopedVolumesOnce = singleFlight(fetchScopedVolumes);
	async function volumesOf(id: number, signal?: AbortSignal): Promise<VolumeInfo[]> {
		const res = await fetch(appendEnvParam('/api/volumes', id), { signal });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return (await res.json()) as VolumeInfo[];
	}

	// A list event from one host refetches that host only and swaps its rows in.
	async function refetchScopedEnvs(ids: number[]) {
		const wanted = ids.filter((id) => $environmentScope.includes(id));
		if (!multi || wanted.length === 0) return;
		const merged = await fetchScopedResource<VolumeInfo>(wanted, (id) => volumesOf(id), (v) => v.name);
		if (!multi) return;
		const next = replaceEnvRows({ rows: volumes as Row[], failed: scopeFailed }, { envIds: wanted, rows: merged.rows, failed: merged.failed }, $environmentScope);
		volumes = next.rows as ScopedResourceRow<VolumeInfo>[];
		scopeFailed = next.failed;
	}

	async function fetchScopedVolumes(signal?: AbortSignal) {
		const cacheKey = viewScopeKey($environmentScope, envId);
		loading = true;
		try {
			const merged = await fetchScopedResource<VolumeInfo>(
				$environmentScope,
				(id) => volumesOf(id, signal),
				(v) => v.name,
				signal,
				(partial, pending) => {
					if (!multi || signal?.aborted) return;
					volumes = progressiveRows(partial.rows, volumes as Row[], pending) as ScopedResourceRow<VolumeInfo>[];
					scopeFailed = partial.failed;
					loading = false;
				}
			);
			// Scope may have collapsed to single, or changed, while this ran; don't clobber it.
			if (!multi || signal?.aborted) return;
			volumes = merged.rows as ScopedResourceRow<VolumeInfo>[];
			scopeFailed = merged.failed;
			viewCache.set(cacheKey, { rows: merged.rows, failed: merged.failed });
		} catch (error) {
			console.error('Failed to fetch volumes across environments:', error);
			toast.error(m.volumes_list_toast_load_failed());
		} finally {
			loading = false;
		}
	}

	async function removeVolume(name: string, env: number | null = multi ? null : envId) {
		const key = rowKeyOf(multi, env, name);
		deleteError = null;
		try {
			const response = await fetch(appendEnvParam(`/api/volumes/${encodeURIComponent(name)}?force=true`, env), { method: 'DELETE' });
			if (!response.ok) {
				const data = await response.json();
				deleteError = { key, name, message: data.details || data.error || m.volumes_list_error_remove() };
				toast.error(m.containers_list_toast_remove_failed({ name }));
				// Auto-hide error after 5 seconds
				pendingTimeouts.push(setTimeout(() => {
					if (deleteError?.key === key) deleteError = null;
				}, 5000));
				return;
			}
			toast.success(m.containers_list_toast_removed({ name }));
			await fetchVolumes();
		} catch (error) {
			console.error('Failed to remove volume:', error);
			deleteError = { key, name, message: m.volumes_list_error_remove() };
			toast.error(m.containers_list_toast_remove_failed({ name }));
			pendingTimeouts.push(setTimeout(() => {
				if (deleteError?.key === key) deleteError = null;
			}, 5000));
		}
	}

	function formatDate(dateString: string): string {
		if (!dateString) return m.containers_inspect_not_available();
		return formatDateTime(dateString);
	}

	function inspectVolume(volumeName: string, env: number | null = multi ? null : envId) {
		inspectVolumeName = volumeName;
		actionEnvId = env;
		showInspectModal = true;
	}

	function browseVolume(volumeName: string, env: number | null = multi ? null : envId) {
		browseVolumeName = volumeName;
		actionEnvId = env;
		showBrowserModal = true;
	}

	function cloneVolume(volumeName: string, env: number | null = multi ? null : envId) {
		cloneVolumeName = volumeName;
		actionEnvId = env;
		showCloneModal = true;
	}

	function openContainerInspect(containerId: string, containerName: string, env: number | null = multi ? null : envId) {
		inspectContainerId = containerId;
		inspectContainerName = containerName;
		actionEnvId = env;
		showContainerInspectModal = true;
	}

	async function exportVolume(volumeName: string, env: number | null = multi ? null : envId) {
		const key = rowKeyOf(multi, env, volumeName);
		exportingVolume = key;
		try {
			const format = $appSettings.downloadFormat || 'tar';
			const url = appendEnvParam(
				`${base}/api/volumes/${encodeURIComponent(volumeName)}/export?path=/&format=${format}`,
				env
			);

			const link = document.createElement('a');
			link.href = url;
			link.download = '';
			document.body.appendChild(link);
			link.click();
			document.body.removeChild(link);

			toast.success(m.volumes_list_toast_exporting({ name: volumeName }));
		} catch (err) {
			console.error('Failed to export volume:', err);
			toast.error(m.volumes_list_toast_export_failed({ name: volumeName }));
		} finally {
			pendingTimeouts.push(setTimeout(() => {
				if (exportingVolume === key) exportingVolume = null;
			}, 2000));
		}
	}

	async function pruneVolumes() {
		pruneStatus = 'pruning';
		confirmPrune = false;
		try {
			const response = await fetch(appendEnvParam('/api/prune/volumes', envId), {
				method: 'POST'
			});
			if (response.ok) {
				pruneStatus = 'success';
				toast.success(m.volumes_list_toast_pruned());
				await fetchVolumes();
			} else {
				pruneStatus = 'error';
				toast.error(m.volumes_list_toast_prune_failed());
			}
		} catch (error) {
			pruneStatus = 'error';
			toast.error(m.volumes_list_toast_prune_failed());
		}
		pendingTimeouts.push(setTimeout(() => {
			pruneStatus = 'idle';
		}, 3000));
	}


	// Handle tab visibility changes (e.g., user switches back from another tab)
	function handleVisibilityChange() {
		if (document.visibilityState === 'visible' && (multi || envId)) {
			fetchVolumes();
		}
	}

	onMount(() => {
		// Initial fetch is handled by $effect - no need to duplicate here

		// Listen for tab visibility changes to refresh when user returns
		document.addEventListener('visibilitychange', handleVisibilityChange);
		document.addEventListener('resume', handleVisibilityChange);

		refreshInterval = setInterval(() => {
			if (multi || envId) fetchVolumes();
		}, 30000);

		// Note: In Svelte 5, cleanup must be in onDestroy, not returned from onMount
	});

	// Cleanup on component destroy
	onDestroy(() => {
		// A load in flight must not finish, or run once more, after the page is gone.
		volumesGuard.abort();
		fetchScopedVolumesOnce.abort();
		// Clear polling interval
		if (refreshInterval) {
			clearInterval(refreshInterval);
			refreshInterval = null;
		}

		// Unsubscribe from Docker events

		document.removeEventListener('visibilitychange', handleVisibilityChange);
		document.removeEventListener('resume', handleVisibilityChange);
		pendingTimeouts.forEach(id => clearTimeout(id));
		pendingTimeouts = [];
	});
</script>

<div class="flex-1 min-h-0 flex flex-col gap-3 overflow-hidden">
	<div class="shrink-0 flex flex-wrap justify-between items-start gap-3 min-h-8">
		<PageHeader icon={HardDrive} title={m.nav_volumes()} count={filteredVolumes.length} total={volumes.length} countClass="min-w-20" class="shrink-0" />
		<div class="flex flex-wrap items-center gap-2">
			<SearchInput bind:value={searchInput} placeholder={m.volumes_list_search_placeholder()} class="h-8 w-48 text-sm" />
			<MultiSelectFilter
				bind:value={driverFilter}
				options={driverOptions}
				placeholder={m.volumes_driver()}
				pluralLabel={m.volumes_list_filter_drivers_plural()}
				defaultIcon={Database}
			/>
			<MultiSelectFilter
				bind:value={usageFilter}
				options={usageOptions}
				placeholder={m.volumes_list_filter_usage()}
				pluralLabel={m.volumes_list_filter_usages_plural()}
				defaultIcon={CircleDot}
			/>
			{#if $canAccess('volumes', 'remove') && !multi}
			<ConfirmPopover
				open={confirmPrune}
				localized
				action={m.confirm_action_prune()}
				itemType={m.volumes_list_confirm_unused_volumes()}
				title={m.volumes_list_prune_title()}
				position="left"
				onConfirm={pruneVolumes}
				onOpenChange={(open) => confirmPrune = open}
				unstyled
			>
				{#snippet children({ open })}
					<span class="inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-sm bg-background shadow-xs border hover:bg-accent hover:text-accent-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/50 {pruneStatus === 'pruning' ? 'opacity-50 pointer-events-none' : ''}">
						{#if pruneStatus === 'pruning'}
							<RefreshCw class="w-3.5 h-3.5 animate-spin" />
						{:else if pruneStatus === 'success'}
							<Check class="w-3.5 h-3.5 text-green-600" />
						{:else if pruneStatus === 'error'}
							<XCircle class="w-3.5 h-3.5 text-destructive" />
						{:else}
							<Icon iconNode={broom} class="w-3.5 h-3.5" />
						{/if}
						{m.containers_list_prune()}
					</span>
				{/snippet}
			</ConfirmPopover>
			{/if}
			<Button size="icon-sm" variant="outline" onclick={fetchVolumes} title={m.containers_list_refresh()} aria-label={m.containers_list_refresh()}><RefreshCw class="w-3.5 h-3.5" /></Button>
			{#if $canAccess('volumes', 'create')}
			<Button size="sm" variant="secondary" onclick={() => showCreateModal = true}>
				<Plus class="w-3.5 h-3.5" />
				{m.containers_list_create()}
			</Button>
			{/if}
		</div>
	</div>

	{#if scopeFailed.length > 0}
		<div class="shrink-0 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
			<AlertTriangle class="w-3.5 h-3.5 shrink-0" />
			{m.hostinfo_scope_load_failed({ names: scopeFailed.map((f) => f.envName).join(', ') })}
		</div>
	{/if}

	<!-- Selection bar - always reserve space to prevent layout shift -->
	<div class="h-4 shrink-0">
		{#if selectedVolumes.size > 0}
			<div class="flex items-center gap-1 text-xs text-muted-foreground h-full">
			<span>{m.containers_list_selected_count({ count: selectedInFilter.length })}</span>
			<button
				type="button"
				class="inline-flex items-center gap-1 px-1.5 py-0 rounded border border-border hover:border-foreground/30 hover:shadow transition-all"
				onclick={selectNone}
			>
				{m.containers_list_clear_selection()}
			</button>
			{#if $canAccess('volumes', 'remove')}
			<ConfirmPopover
				open={confirmBulkRemove}
				localized
				action={m.confirm_action_delete()}
				itemType={m.volumes_list_confirm_volume_count({ count: selectedInFilter.length })}
				title={m.volumes_list_bulk_delete_title({ count: selectedInFilter.length })}
				unstyled
				onConfirm={bulkRemove}
				onOpenChange={(open) => confirmBulkRemove = open}
			>
				{#snippet children({ open })}
					<span class="inline-flex items-center gap-1 px-1.5 py-0 rounded border border-border hover:text-destructive hover:border-destructive/40 hover:shadow transition-all cursor-pointer">
						<Trash2 class="w-3 h-3" />
						{m.volumes_list_delete()}
					</span>
				{/snippet}
			</ConfirmPopover>
			{/if}
			</div>
		{/if}
	</div>

	{#if !loading && ($environmentsLoaded && $environments.length === 0 || (!multi && !$currentEnvironment && $environmentsLoaded && $environmentScope.length === 0))}
		<NoEnvironment />
	{:else if !loading && volumes.length === 0}
		<EmptyState
			icon={HardDrive}
			title={m.volumes_list_empty_title()}
			description={m.volumes_list_empty_description()}
		/>
	{:else}
		<DataGrid
			data={filteredVolumes}
			keyField={multi ? 'rowKey' : 'name'}
			gridId="volumes"
			virtualizeAbove={100}
			loading={loading}
			selectable
			bind:selectedKeys={selectedVolumes}
			showColumns={multi ? ['environment'] : []}
			hideColumns={multi ? [] : ['environment']}
			sortState={{ field: sortField, direction: sortDirection }}
			onSortChange={(state) => { sortField = state.field as SortField; sortDirection = state.direction; }}
			highlightedKey={highlightedRowId}
			onRowClick={(volume) => { const k = keyOf(volume as Row); highlightedRowId = highlightedRowId === k ? null : k; }}
		>
			{#snippet cell(column, volume, rowState)}
				{@const stack = volume.labels['com.docker.compose.project']}
				{#if column.id === 'name'}
					<code class="text-xs truncate block" title={volume.name}>{volume.name}</code>
				{:else if column.id === 'driver'}
					<Badge variant="outline" class="text-xs py-0 px-1.5 shadow-sm rounded-sm">{volume.driver}</Badge>
				{:else if column.id === 'type'}
					{#if volume.options?.type}
						<Badge variant="outline" class="text-xs py-0 px-1.5 shadow-sm rounded-sm" title={Object.entries(volume.options).map(([k, v]) => `${k}=${v}`).join('\n')}>{volume.options.type}</Badge>
					{:else}
						<span class="text-muted-foreground text-xs">-</span>
					{/if}
				{:else if column.id === 'scope'}
					<span class="text-xs">{volume.scope}</span>
				{:else if column.id === 'stack'}
					{#if stack}
						<button
							type="button"
							onclick={(e) => { e.stopPropagation(); goto(appendEnvParam(`${base}/stacks?search=${encodeURIComponent(stack)}`, envOf(volume))); }}
							class="cursor-pointer"
							title={m.containers_inspect_open_stack({ stack })}
						>
							<Badge variant="secondary" class="text-xs py-0 px-1.5 shadow-sm rounded-sm hover:bg-primary/10 hover:border-primary/50 transition-colors">{stack}</Badge>
						</button>
					{:else}
						<span class="text-muted-foreground text-xs">-</span>
					{/if}
				{:else if column.id === 'usedBy'}
					{#if volume.usedBy && volume.usedBy.length > 0}
						<div class="flex flex-wrap gap-1">
							{#each volume.usedBy.slice(0, 3) as container}
								<button
									type="button"
									onclick={() => openContainerInspect(container.containerId, container.containerName, envOf(volume))}
									class="text-xs text-primary hover:underline cursor-pointer truncate max-w-[110px] inline-flex items-center gap-1"
									title={container.containerName}
								>
									<ContainerIcon image="" name={container.containerName} class="w-3 h-3" hideWhenNoMatch />
									<span class="truncate">{container.containerName}</span>
								</button>
							{/each}
							{#if volume.usedBy.length > 3}
								<span class="text-xs text-muted-foreground">+{volume.usedBy.length - 3}</span>
							{/if}
						</div>
					{:else}
						<span class="text-muted-foreground text-xs">-</span>
					{/if}
				{:else if column.id === 'created'}
					<span class="text-xs text-muted-foreground">{formatDate(volume.created)}</span>
				{:else if column.id === 'environment'}
					{@const envRow = $environments.find((e) => e.id === envOf(volume as Row))}
					<span class="flex items-center gap-1.5 text-xs truncate">
						{#if envRow}<EnvironmentIcon icon={envRow.icon || 'globe'} envId={envRow.id} class="w-3.5 h-3.5 shrink-0 text-muted-foreground" />{/if}
						<span class="truncate">{envLabel(volume as Row)}</span>
					</span>
				{:else if column.id === 'actions'}
					<div class="flex items-center justify-end gap-1">
						{#if $canAccess('volumes', 'inspect')}
						<button
							type="button"
							onclick={() => inspectVolume(volume.name, envOf(volume))}
							title={m.containers_list_view_details()}
							class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
						>
							<Eye class="grid-action-icon grid-action-info text-muted-foreground hover:text-foreground" />
						</button>
						<button
							type="button"
							onclick={() => browseVolume(volume.name, envOf(volume))}
							title={m.containers_list_browse_files()}
							class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
						>
							<FolderOpen class="grid-action-icon grid-action-info text-muted-foreground hover:text-foreground" />
						</button>
						<button
							type="button"
							onclick={() => exportVolume(volume.name, envOf(volume))}
							title={m.volumes_list_export_title({ format: $appSettings.downloadFormat || 'tar' })}
							class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer {exportingVolume === keyOf(volume as Row) ? 'animate-pulse' : ''}"
							disabled={exportingVolume === keyOf(volume as Row)}
						>
							<Download class="grid-action-icon grid-action-transfer text-muted-foreground hover:text-foreground" />
						</button>
						{/if}
						{#if $canAccess('volumes', 'create')}
						<button
							type="button"
							onclick={() => cloneVolume(volume.name, envOf(volume))}
							title={m.volumes_clone_title()}
							class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
						>
							<Stamp class="grid-action-icon grid-action-edit text-muted-foreground hover:text-foreground" />
						</button>
						{/if}
						{#if $canAccess('volumes', 'remove')}
						<div class="relative">
							<ConfirmPopover
								open={confirmDeleteName === keyOf(volume as Row)}
								localized
								action={m.confirm_action_delete()}
								itemType={m.volumes_item_volume()}
								itemName={volume.name}
								title={m.containers_list_remove()}
								onConfirm={() => removeVolume(volume.name, envOf(volume))}
								onOpenChange={(open) => confirmDeleteName = open ? keyOf(volume as Row) : null}
							>
								{#snippet children({ open })}
									<Trash2 class="grid-action-icon grid-action-delete {open ? 'text-destructive' : 'text-muted-foreground hover:text-destructive'}" />
								{/snippet}
							</ConfirmPopover>
							{#if deleteError?.key === keyOf(volume as Row)}
								<div class="absolute bottom-full right-0 mb-1 z-50 bg-destructive text-destructive-foreground rounded-md shadow-lg p-2 text-xs flex items-start gap-2 max-w-lg w-max">
									<AlertTriangle class="w-3 h-3 flex-shrink-0 mt-0.5" />
									<span class="break-words">{deleteError.message}</span>
									<button onclick={() => deleteError = null} class="flex-shrink-0 hover:bg-white/20 rounded p-0.5">
										<X class="w-3 h-3" />
									</button>
								</div>
							{/if}
						</div>
						{/if}
					</div>
				{/if}
			{/snippet}
		</DataGrid>
	{/if}
</div>

<CreateVolumeModal
	bind:open={showCreateModal}
	onClose={() => showCreateModal = false}
	onSuccess={fetchVolumes}
/>

<VolumeInspectModal
	bind:open={showInspectModal}
	volumeName={inspectVolumeName}
	envId={multi ? actionEnvId : envId}
/>

<VolumeBrowserModal
	bind:open={showBrowserModal}
	volumeName={browseVolumeName}
	envId={multi ? actionEnvId : envId}
	onclose={() => showBrowserModal = false}
/>

<CloneVolumeModal
	bind:open={showCloneModal}
	volumeName={cloneVolumeName}
	envId={multi ? actionEnvId : envId}
	onclose={() => showCloneModal = false}
	onsuccess={fetchVolumes}
/>

<ContainerInspectModal
	bind:open={showContainerInspectModal}
	containerId={inspectContainerId}
	containerName={inspectContainerName}
	envId={multi ? actionEnvId : envId}
/>

<BatchOperationModal
	bind:open={showBatchOpModal}
	title={batchOpTitle}
	operation={batchOpOperation}
	entityType="volumes"
	items={batchOpItems}
	envId={envId ?? undefined}
	onClose={() => showBatchOpModal = false}
	onComplete={handleBatchComplete}
/>
