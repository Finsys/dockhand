<svelte:head>
	<title>{m.nav_networks()} - Dockhand</title>
</svelte:head>

<script module lang="ts">
	import { createViewCache } from '$lib/utils/view-cache';
	// Last rows shown, kept across visits so the list renders at once (see view-cache.ts).
	const viewCache = createViewCache<{ rows: unknown[]; failed: { envId: number; envName: string; error: string }[] }>();
</script>

<script lang="ts">
	import type { BatchItem } from '$lib/utils/batch-groups-core';
	import { onMount, onDestroy } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { SearchInput } from '$lib/components/ui/search-input';
	import MultiSelectFilter from '$lib/components/MultiSelectFilter.svelte';
	import EnvironmentIcon from '$lib/components/EnvironmentIcon.svelte';
	import { Trash2, Plus, Eye, Check, XCircle, RefreshCw, Icon, AlertTriangle, X, Network, Link, Copy, CopyPlus, Share2, Server, Globe, MonitorSmartphone, Cpu, CircleOff, GitGraph } from 'lucide-svelte';
	import { broom } from '@lucide/lab';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import ConfirmPopover from '$lib/components/ConfirmPopover.svelte';
	import BatchOperationModal from '$lib/components/BatchOperationModal.svelte';
	import NetworkInspectModal from './NetworkInspectModal.svelte';
	import ConnectContainerModal from './ConnectContainerModal.svelte';
	import type { NetworkInfo } from '$lib/types';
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
	import { onDockerEvent, onScopedDockerEvents, isNetworkListChange } from '$lib/stores/events';
	import CreateNetworkModal from './CreateNetworkModal.svelte';
	import { canAccess } from '$lib/stores/auth';
	import { EmptyState, NoEnvironment } from '$lib/components/ui/empty-state';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import { DataGrid } from '$lib/components/data-grid';
	import { compareIps } from '$lib/utils/ip';
	import NetworkGraphModal from './NetworkGraphModal.svelte';
	import { m } from '$lib/paraglide/messages.js';

	type SortField = 'name' | 'driver' | 'containers' | 'subnet' | 'gateway' | 'environment';
	type SortDirection = 'asc' | 'desc';

	// Several environments ticked in the selector show together. Every row then carries
	// its own envId, and per-row actions go to that environment (envOf).
	const multi = $derived($environmentScope.length >= 2);
	type Row = NetworkInfo & { envId?: number; envName?: string; rowKey?: string };

	const cachedView = viewCache.get(viewScopeKey($environmentScope, $currentEnvironment?.id));
	let networks = $state<Row[]>((cachedView?.rows as Row[]) ?? []);
	let loading = $state(!cachedView);
	let envId = $state<number | null>(null);
	let scopeFailed = $state<{ envId: number; envName: string; error: string }[]>(cachedView?.failed ?? []);
	// The environment the open modal acts in (the row's env in the multi view).
	let actionEnvId = $state<number | null>(null);

	/** The environment a row belongs to: its own in the multi view (never a fallback), the page's otherwise. */
	function envOf(n: { envId?: number } | null | undefined): number | null {
		return envOfRow(n, multi ? null : envId);
	}
	/** The grid/selection key for a network: env-qualified in the multi view. */
	function keyOf(n: Row): string {
		return multi ? (n.rowKey ?? rowKeyOf(true, n.envId, n.id)) : n.id;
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
					if (!isNetworkListChange(event)) return;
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
					if (envId && isNetworkListChange(event)) fetchNetworks();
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
	let selectedDrivers = $state<string[]>([]);
	let selectedScopes = $state<string[]>([]);

	// Icon and color mappings for drivers
	const driverIconMap: Record<string, { icon: any; color: string }> = {
		bridge: { icon: Share2, color: 'text-emerald-500' },
		host: { icon: Server, color: 'text-sky-500' },
		overlay: { icon: Globe, color: 'text-violet-500' },
		macvlan: { icon: MonitorSmartphone, color: 'text-amber-500' },
		ipvlan: { icon: Cpu, color: 'text-orange-500' },
		none: { icon: CircleOff, color: 'text-muted-foreground' },
		null: { icon: CircleOff, color: 'text-muted-foreground' }
	};

	// Icon and color mappings for scopes
	const scopeIconMap: Record<string, { icon: any; color: string }> = {
		local: { icon: Server, color: 'text-sky-500' },
		swarm: { icon: Globe, color: 'text-violet-500' },
		global: { icon: Globe, color: 'text-violet-500' }
	};

	// Available filter options (derived from current networks) - with icons
	const driverOptions = $derived(
		[...new Set(networks.map(n => n.driver))].sort().map(d => {
			const mapping = driverIconMap[d] || { icon: Network, color: 'text-muted-foreground' };
			return { value: d, label: d, icon: mapping.icon, color: mapping.color };
		})
	);
	const scopeOptions = $derived(
		[...new Set(networks.map(n => n.scope))].sort().map(s => {
			const mapping = scopeIconMap[s] || { icon: Network, color: 'text-muted-foreground' };
			return { value: s, label: s, icon: mapping.icon, color: mapping.color };
		})
	);

	// Modal state
	let showCreateModal = $state(false);
	let showInspectModal = $state(false);
	let showConnectModal = $state(false);
	let showGraphModal = $state(false);
	let inspectNetworkId = $state('');
	let inspectNetworkName = $state('');
	let connectNetwork = $state<NetworkInfo | null>(null);

	// Disconnect confirmation state
	let confirmDisconnectId = $state<string | null>(null);
	let disconnectingContainerId = $state<string | null>(null);

	// Confirmation popover state
	let confirmDeleteId = $state<string | null>(null);

	// Operation error state
	let deleteError = $state<{ id: string; message: string } | null>(null);

	// Timeout tracking for cleanup
	let pendingTimeouts: ReturnType<typeof setTimeout>[] = [];

	function clearErrorAfterDelay(id: string) {
		const timeoutId = setTimeout(() => {
			if (deleteError?.id === id) deleteError = null;
		}, 5000);
		pendingTimeouts.push(timeoutId);
	}

	// Prune state
	let confirmPrune = $state(false);
	let pruneStatus = $state<'idle' | 'pruning' | 'success' | 'error'>('idle');

	// Multi-select state
	let selectedNetworks = $state<Set<string>>(new Set());
	// A selection belongs to the environments it was made in: the same names and ids
	// exist on other hosts, so a switch must not carry it over.
	const selectionEnvKey = $derived(multi ? $environmentScope.join(',') : String($currentEnvironment?.id ?? ''));
	let selectionEnvKeySeen = '';
	$effect(() => {
		if (selectionEnvKey !== selectionEnvKeySeen) {
			selectionEnvKeySeen = selectionEnvKey;
			selectedNetworks = new Set();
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

	function bulkRemove() {
		batchOpTitle = m.networks_list_batch_removing({ count: selectedInFilter.length });
		batchOpOperation = 'remove';
		batchOpItems = selectedInFilter.map((n: Row) => (multi ? { id: n.id, name: n.name, envId: n.envId, envName: n.envName } : { id: n.id, name: n.name }));
		showBatchOpModal = true;
	}

	function handleBatchComplete() {
		selectedNetworks = new Set();
		fetchNetworks();
	}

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
			fetchNetworks();
		} else if (!env) {
			// No environment - clear data and stop loading
			networksGuard.abort();
			envId = null;
			networks = [];
			loading = false;
		}
	});

	// The multi view follows the ticked environments: refetch on scope change. The env effect
	// records the mounted scope first, so the first run here is a no-op on mount.
	let lastScopeKey = $state<string | null>(null);
	$effect(() => {
		const key = $environmentScope.join(',');
		if (!initialFetchDone || key === lastScopeKey) return;
		lastScopeKey = key;
		scopeFailed = [];
		// A run for the previous scope must not hold the new one back on a slow host.
		fetchScopedNetworksOnce.abort();
		fetchNetworks();
	});

	// Built-in Docker networks that shouldn't be removed
	const protectedNetworks = ['bridge', 'host', 'none'];

	// Get subnet from network
	function getNetworkSubnet(net: NetworkInfo): string | undefined {
		return net.ipam?.config?.[0]?.subnet;
	}

	// Get gateway from network
	function getNetworkGateway(net: NetworkInfo): string | undefined {
		return net.ipam?.config?.[0]?.gateway;
	}

	// Filtered and sorted networks - use $derived.by for complex logic
	const filteredNetworks = $derived.by(() => {
		let result = networks;

		// Filter by driver
		if (selectedDrivers.length > 0) {
			result = result.filter(net => selectedDrivers.includes(net.driver));
		}

		// Filter by scope
		if (selectedScopes.length > 0) {
			result = result.filter(net => selectedScopes.includes(net.scope));
		}

		// Filter by search query (includes name, driver, and container names)
		if (searchQuery.trim()) {
			const query = searchQuery.toLowerCase();
			result = result.filter(net => {
				// Search in network name
				if (net.name.toLowerCase().includes(query)) return true;
				// Search in driver
				if (net.driver.toLowerCase().includes(query)) return true;
				// Search in container names
				const containerNames = Object.values(net.containers || {}).map(c => c.Name?.toLowerCase() || '');
				if (containerNames.some(name => name.includes(query))) return true;
				return false;
			});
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
				case 'containers':
					cmp = Object.keys(a.containers || {}).length - Object.keys(b.containers || {}).length;
					break;
				case 'subnet':
					cmp = compareIps(getNetworkSubnet(a), getNetworkSubnet(b));
					break;
				case 'gateway':
					cmp = compareIps(getNetworkGateway(a), getNetworkGateway(b));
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

	// Selection helpers for the selection bar (must be after filteredNetworks)
	const selectableNetworks = $derived(filteredNetworks.filter(n => !protectedNetworks.includes(n.name)));
	// Selection keys by keyOf, so a network on two environments stays two selections.
	const selectedInFilter = $derived(
		selectableNetworks.filter(n => selectedNetworks.has(keyOf(n as Row)))
	);

	function selectNone() {
		selectedNetworks = new Set();
	}

	const networksGuard = createEnvFetchGuard();

	async function fetchNetworks() {
		const cacheKey = viewScopeKey([], envId);
		if (multi) return fetchScopedNetworksOnce();
		// A slow load for env A must not repaint the list after a switch to env B.
		const token = networksGuard.begin(envId);
		// The same env already loading: it finishes, then loads once more (see the guard).
		if (!token) return;
		loading = true;
		try {
			const response = await fetch(appendEnvParam('/api/networks', envId), { signal: token.signal });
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
			if (multi || networksGuard.isStale(token)) return;
			networks = data;
			scopeFailed = [];
			viewCache.set(cacheKey, { rows: data, failed: [] });
		} catch (error) {
			if (error instanceof DOMException && error.name === 'AbortError') return;
			console.error('Failed to fetch networks:', error);
			toast.error(m.networks_list_toast_load_failed());
		} finally {
			if (!networksGuard.isStale(token)) loading = false;
			if (networksGuard.end(token)) void fetchNetworks();
		}
	}

	// Fetch networks for every environment in scope and show them together.
	// Docker events and scope changes can fire faster than a whole scope loads: one load
	// at a time, the rest coalesce into one more, so an older load never lands last.
	const fetchScopedNetworksOnce = singleFlight(fetchScopedNetworks);
	async function networksOf(id: number, signal?: AbortSignal): Promise<NetworkInfo[]> {
		const res = await fetch(appendEnvParam('/api/networks', id), { signal });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return (await res.json()) as NetworkInfo[];
	}

	// A list event from one host refetches that host only and swaps its rows in.
	async function refetchScopedEnvs(ids: number[]) {
		const wanted = ids.filter((id) => $environmentScope.includes(id));
		if (!multi || wanted.length === 0) return;
		const merged = await fetchScopedResource<NetworkInfo>(wanted, (id) => networksOf(id), (n) => n.id);
		if (!multi) return;
		const next = replaceEnvRows({ rows: networks as Row[], failed: scopeFailed }, { envIds: wanted, rows: merged.rows, failed: merged.failed }, $environmentScope);
		networks = next.rows as ScopedResourceRow<NetworkInfo>[];
		scopeFailed = next.failed;
	}

	async function fetchScopedNetworks(signal?: AbortSignal) {
		const cacheKey = viewScopeKey($environmentScope, envId);
		loading = true;
		try {
			const merged = await fetchScopedResource<NetworkInfo>(
				$environmentScope,
				(id) => networksOf(id, signal),
				(n) => n.id,
				signal,
				(partial, pending) => {
					if (!multi || signal?.aborted) return;
					networks = progressiveRows(partial.rows, networks as Row[], pending) as ScopedResourceRow<NetworkInfo>[];
					scopeFailed = partial.failed;
					loading = false;
				}
			);
			if (!multi || signal?.aborted) return;
			networks = merged.rows as ScopedResourceRow<NetworkInfo>[];
			scopeFailed = merged.failed;
			viewCache.set(cacheKey, { rows: merged.rows, failed: merged.failed });
		} catch (error) {
			console.error('Failed to fetch networks across environments:', error);
			toast.error(m.networks_list_toast_load_failed());
		} finally {
			loading = false;
		}
	}

	async function removeNetwork(id: string, name: string, env: number | null = multi ? null : envId) {
		const key = rowKeyOf(multi, env, id);
		deleteError = null;
		if (protectedNetworks.includes(name)) {
			deleteError = { id: key, message: m.networks_list_error_builtin({ name }) };
			toast.error(m.networks_list_error_builtin({ name }));
			clearErrorAfterDelay(key);
			return;
		}
		try {
			const response = await fetch(appendEnvParam(`/api/networks/${id}`, env), { method: 'DELETE' });
			if (!response.ok) {
				const data = await response.json();
				deleteError = { id: key, message: data.details || m.networks_list_error_remove() };
				toast.error(m.networks_list_toast_remove_failed({ name }));
				clearErrorAfterDelay(key);
				return;
			}
			toast.success(m.networks_list_toast_removed({ name }));
			await fetchNetworks();
		} catch (error) {
			console.error('Failed to remove network:', error);
			deleteError = { id: key, message: m.networks_list_error_remove() };
			toast.error(m.networks_list_toast_remove_failed({ name }));
			clearErrorAfterDelay(key);
		}
	}

	function getSubnet(network: NetworkInfo): string {
		const config = network.ipam?.config?.[0];
		return config?.subnet || '-';
	}

	function getGateway(network: NetworkInfo): string {
		const config = network.ipam?.config?.[0];
		return config?.gateway || '-';
	}

	function getContainerCount(network: NetworkInfo): number {
		return Object.keys(network.containers || {}).length;
	}

	function getDriverClasses(driver: string): string {
		const base = 'text-xs px-1.5 py-0.5 rounded-sm text-black dark:text-white inline-block w-14 text-center shadow-sm';
		switch (driver.toLowerCase()) {
			case 'bridge':
				return `${base} bg-emerald-200 dark:bg-emerald-800`;
			case 'host':
				return `${base} bg-sky-200 dark:bg-sky-800`;
			case 'null':
				return `${base} bg-slate-200 dark:bg-slate-700`;
			case 'overlay':
				return `${base} bg-violet-200 dark:bg-violet-800`;
			case 'macvlan':
				return `${base} bg-amber-200 dark:bg-amber-800`;
			default:
				return `${base} bg-slate-200 dark:bg-slate-700`;
		}
	}

	function toggleSort(field: SortField) {
		if (sortField === field) {
			sortDirection = sortDirection === 'asc' ? 'desc' : 'asc';
		} else {
			sortField = field;
			sortDirection = field === 'containers' ? 'desc' : 'asc';
		}
	}

	function inspectNetwork(network: Row) {
		inspectNetworkId = network.id;
		inspectNetworkName = network.name;
		actionEnvId = envOf(network);
		showInspectModal = true;
	}

	function openConnectModal(network: Row) {
		connectNetwork = network;
		actionEnvId = envOf(network);
		showConnectModal = true;
	}

	function openGraphModal() {
		showGraphModal = true;
	}

	async function disconnectContainer(networkId: string, networkName: string, containerId: string, containerName: string, env: number | null = multi ? null : envId) {
		disconnectingContainerId = containerId;
		try {
			const response = await fetch(appendEnvParam(`/api/networks/${networkId}/disconnect`, env), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ containerId, containerName })
			});
			if (response.ok) {
				toast.success(m.networks_list_toast_disconnected({ container: containerName, network: networkName }));
				await fetchNetworks();
			} else {
				const data = await response.json();
				toast.error(data.details || m.networks_list_toast_disconnect_failed());
			}
		} catch (error) {
			console.error('Failed to disconnect container:', error);
			toast.error(m.networks_list_toast_disconnect_failed());
		} finally {
			disconnectingContainerId = null;
			confirmDisconnectId = null;
		}
	}

	async function copyNetworkId(id: string) {
		const ok = await copyToClipboard(id);
		if (ok) {
			toast.success(m.networks_list_toast_id_copied());
		} else {
			toast.error(m.networks_list_toast_copy_failed());
		}
	}

	async function duplicateNetwork(network: Row) {
		try {
			const newName = `${network.name}-copy`;
			const body: any = {
				name: newName,
				driver: network.driver,
				internal: network.internal,
				attachable: true,
				options: network.options || {}
			};

			// Copy IPAM config if available (but not subnet/gateway to avoid conflicts)
			if (network.ipam?.driver && network.ipam.driver !== 'default') {
				body.ipam = {
					driver: network.ipam.driver,
					options: network.ipam.options || {}
				};
			}

			const response = await fetch(appendEnvParam('/api/networks', envOf(network)), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body)
			});

			if (response.ok) {
				toast.success(m.networks_list_toast_created({ name: newName }));
				await fetchNetworks();
			} else {
				const data = await response.json();
				toast.error(data.details || m.networks_list_toast_duplicate_failed());
			}
		} catch (error) {
			console.error('Failed to duplicate network:', error);
			toast.error(m.networks_list_toast_duplicate_failed());
		}
	}

	async function pruneNetworks() {
		pruneStatus = 'pruning';
		confirmPrune = false;
		try {
			const response = await fetch(appendEnvParam('/api/prune/networks', envId), {
				method: 'POST'
			});
			if (response.ok) {
				pruneStatus = 'success';
				toast.success(m.networks_list_toast_pruned());
				await fetchNetworks();
			} else {
				pruneStatus = 'error';
				toast.error(m.networks_list_toast_prune_failed());
			}
		} catch (error) {
			pruneStatus = 'error';
			toast.error(m.networks_list_toast_prune_failed());
		}
		pendingTimeouts.push(setTimeout(() => {
			pruneStatus = 'idle';
		}, 3000));
	}

	// Handle tab visibility changes (e.g., user switches back from another tab)
	function handleVisibilityChange() {
		if (document.visibilityState === 'visible' && (multi || envId)) {
			fetchNetworks();
		}
	}

	onMount(() => {
		// Initial fetch is handled by $effect - no need to duplicate here

		// Listen for tab visibility changes to refresh when user returns
		document.addEventListener('visibilitychange', handleVisibilityChange);
		document.addEventListener('resume', handleVisibilityChange);

		refreshInterval = setInterval(() => {
			if (multi || envId) fetchNetworks();
		}, 30000);

		// Note: In Svelte 5, cleanup must be in onDestroy, not returned from onMount
	});

	// Cleanup on component destroy
	onDestroy(() => {
		// A load in flight must not finish, or run once more, after the page is gone.
		networksGuard.abort();
		fetchScopedNetworksOnce.abort();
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
		<PageHeader icon={Network} title={m.nav_networks()} count={filteredNetworks.length} total={networks.length} countClass="min-w-20" class="shrink-0" />
		<div class="flex flex-wrap items-center gap-2">
			<SearchInput bind:value={searchInput} placeholder={m.networks_list_search_placeholder()} class="h-8 w-48 text-sm" />
			<!-- Driver filter -->
			<MultiSelectFilter
				bind:value={selectedDrivers}
				options={driverOptions}
				placeholder={m.networks_list_filter_driver()}
				pluralLabel={m.networks_list_filter_driver_plural()}
				defaultIcon={Network}
			/>
			<!-- Scope filter -->
			<MultiSelectFilter
				bind:value={selectedScopes}
				options={scopeOptions}
				placeholder={m.networks_list_filter_scope()}
				pluralLabel={m.networks_list_filter_scope_plural()}
				defaultIcon={Globe}
			/>
			{#if $canAccess('networks', 'remove') && !multi}
			<ConfirmPopover
				localized
				open={confirmPrune}
				action={m.confirm_action_prune()}
				itemType={m.networks_list_confirm_unused_networks()}
				title={m.networks_list_prune_title()}
				position="left"
				onConfirm={pruneNetworks}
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
						{m.networks_list_prune()}
					</span>
				{/snippet}
			</ConfirmPopover>
			{/if}
			<Button size="icon-sm" variant="outline" onclick={fetchNetworks} title={m.networks_list_refresh()} aria-label={m.networks_list_refresh()}>
				<RefreshCw class="w-3.5 h-3.5" />
			</Button>
			{#if !multi}
			<Button size="sm" variant="outline" onclick={openGraphModal}>
				<GitGraph class="w-3.5 h-3.5" />
				{m.networks_list_view_graph()}
			</Button>
			{/if}
			{#if $canAccess('networks', 'create')}
			<Button size="sm" variant="outline" onclick={() => showCreateModal = true}>
				<Plus class="w-3.5 h-3.5" />
				{m.networks_list_create()}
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
		{#if selectedNetworks.size > 0}
			<div class="flex items-center gap-1 text-xs text-muted-foreground h-full">
			<span>{m.networks_list_selected_count({ count: selectedInFilter.length })}</span>
			<button
				type="button"
				class="inline-flex items-center gap-1 px-1.5 py-0 rounded border border-border hover:border-foreground/30 hover:shadow transition-all"
				onclick={selectNone}
			>
				{m.networks_list_clear_selection()}
			</button>
			{#if $canAccess('networks', 'remove')}
			<ConfirmPopover
				localized
				open={confirmBulkRemove}
				action={m.confirm_action_delete()}
				itemType={m.networks_list_confirm_network_count({ count: selectedInFilter.length })}
				title={m.networks_list_bulk_delete_title({ count: selectedInFilter.length })}
				unstyled
				onConfirm={bulkRemove}
				onOpenChange={(open) => confirmBulkRemove = open}
			>
				{#snippet children({ open })}
					<span class="inline-flex items-center gap-1 px-1.5 py-0 rounded border border-border hover:text-destructive hover:border-destructive/40 hover:shadow transition-all cursor-pointer">
						<Trash2 class="w-3 h-3" />
						{m.networks_list_delete()}
					</span>
				{/snippet}
			</ConfirmPopover>
			{/if}
			</div>
		{/if}
	</div>

	{#if !loading && ($environmentsLoaded && $environments.length === 0 || (!multi && !$currentEnvironment && $environmentsLoaded && $environmentScope.length === 0))}
		<NoEnvironment />
	{:else if !loading && networks.length === 0}
		<EmptyState
			icon={Network}
			title={m.networks_list_empty_title()}
			description={m.networks_list_empty_description()}
		/>
	{:else}
		<DataGrid
			data={filteredNetworks}
			keyField={multi ? 'rowKey' : 'id'}
			gridId="networks"
			loading={loading}
			selectable
			bind:selectedKeys={selectedNetworks}
			selectableFilter={(n) => !protectedNetworks.includes(n.name)}
			showColumns={multi ? ['environment'] : []}
			hideColumns={multi ? [] : ['environment']}
			sortState={{ field: sortField, direction: sortDirection }}
			onSortChange={(state) => { sortField = state.field as SortField; sortDirection = state.direction; }}
			highlightedKey={highlightedRowId}
			onRowClick={(network) => { const k = keyOf(network as Row); highlightedRowId = highlightedRowId === k ? null : k; }}
		>
			{#snippet cell(column, network, rowState)}
				{@const containerCount = Object.keys(network.containers || {}).length}
				{@const isProtected = protectedNetworks.includes(network.name)}
				{#if column.id === 'name'}
					<div class="flex items-center gap-2 min-w-0">
						<span class="text-xs truncate" title={network.name}>{network.name}</span>
						{#if isProtected}
							<span class="text-2xs py-0 px-1.5 rounded-sm bg-muted text-muted-foreground shadow-sm shrink-0">{m.networks_list_badge_builtin()}</span>
						{/if}
						{#if network.internal}
							<Badge variant="outline" class="text-xs py-0 px-1.5 shrink-0">{m.networks_list_badge_internal()}</Badge>
						{/if}
					</div>
				{:else if column.id === 'driver'}
					<span class={getDriverClasses(network.driver)}>{network.driver}</span>
				{:else if column.id === 'scope'}
					<span class="text-xs">{network.scope}</span>
				{:else if column.id === 'subnet'}
					<code class="text-xs">{getSubnet(network)}</code>
				{:else if column.id === 'gateway'}
					<code class="text-xs">{getGateway(network)}</code>
				{:else if column.id === 'containers'}
					<span class="text-xs {containerCount > 0 ? '' : 'text-muted-foreground'}">{containerCount}</span>
				{:else if column.id === 'environment'}
					{@const envRow = $environments.find((e) => e.id === envOf(network as Row))}
					<span class="flex items-center gap-1.5 text-xs truncate">
						{#if envRow}<EnvironmentIcon icon={envRow.icon || 'globe'} envId={envRow.id} class="w-3.5 h-3.5 shrink-0 text-muted-foreground" />{/if}
						<span class="truncate">{envLabel(network as Row)}</span>
					</span>
				{:else if column.id === 'actions'}
					<div class="flex items-center justify-end gap-1">
						{#if deleteError?.id === keyOf(network as Row)}
							<div class="absolute bottom-full right-0 mb-1 z-50 bg-destructive text-destructive-foreground rounded-md shadow-lg p-2 text-xs flex items-start gap-2 max-w-lg w-max">
								<AlertTriangle class="w-3 h-3 flex-shrink-0 mt-0.5" />
								<span class="break-words">{deleteError.message}</span>
								<button onclick={() => deleteError = null} class="flex-shrink-0 hover:bg-white/20 rounded p-0.5">
									<X class="w-3 h-3" />
								</button>
							</div>
						{/if}
						{#if $canAccess('networks', 'inspect')}
						<button
							type="button"
							onclick={() => inspectNetwork(network)}
							title={m.networks_list_view_details()}
							class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
						>
							<Eye class="grid-action-icon grid-action-info text-muted-foreground hover:text-foreground" />
						</button>
						{/if}
						{#if !isProtected && $canAccess('networks', 'connect')}
						<button
							type="button"
							onclick={() => openConnectModal(network)}
							title={m.networks_list_connect_container()}
							class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
						>
							<Link class="grid-action-icon grid-action-start text-muted-foreground hover:text-green-600" />
						</button>
						{/if}
						<button
							type="button"
							onclick={() => copyNetworkId(network.id)}
							title={m.networks_list_copy_id()}
							class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
						>
							<Copy class="grid-action-icon grid-action-info text-muted-foreground hover:text-foreground" />
						</button>
						{#if !isProtected && $canAccess('networks', 'create')}
						<button
							type="button"
							onclick={() => duplicateNetwork(network)}
							title={m.networks_list_duplicate()}
							class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
						>
							<CopyPlus class="grid-action-icon grid-action-edit text-muted-foreground hover:text-foreground" />
						</button>
						{/if}
						{#if !isProtected && $canAccess('networks', 'remove')}
						<ConfirmPopover
							localized
							open={confirmDeleteId === keyOf(network as Row)}
							action={m.confirm_action_delete()}
							itemType={m.networks_item_network()}
							itemName={network.name}
							title={m.networks_list_remove()}
							onConfirm={() => removeNetwork(network.id, network.name, envOf(network))}
							onOpenChange={(open) => confirmDeleteId = open ? keyOf(network as Row) : null}
						>
							{#snippet children({ open })}
								<Trash2 class="grid-action-icon grid-action-delete {open ? 'text-destructive' : 'text-muted-foreground hover:text-destructive'}" />
							{/snippet}
						</ConfirmPopover>
						{/if}
					</div>
				{/if}
			{/snippet}
		</DataGrid>
	{/if}
</div>

<CreateNetworkModal
	bind:open={showCreateModal}
	onClose={() => showCreateModal = false}
	onSuccess={fetchNetworks}
/>

<NetworkInspectModal
	bind:open={showInspectModal}
	networkId={inspectNetworkId}
	networkName={inspectNetworkName}
	envId={multi ? actionEnvId : envId}
/>

<ConnectContainerModal
	bind:open={showConnectModal}
	network={connectNetwork}
	envId={multi ? actionEnvId : envId}
	onSuccess={fetchNetworks}
/>

<BatchOperationModal
	bind:open={showBatchOpModal}
	title={batchOpTitle}
	operation={batchOpOperation}
	entityType="networks"
	items={batchOpItems}
	envId={envId ?? undefined}
	onClose={() => showBatchOpModal = false}
	onComplete={handleBatchComplete}
/>

<!-- Edit Stack Modal -->
<NetworkGraphModal
	bind:open={showGraphModal}
	networks={networks}
	onClose={() => {
		showGraphModal = false;
	}}
/>
