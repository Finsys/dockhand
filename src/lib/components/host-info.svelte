<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { Cpu, MemoryStick, Box, Globe, ChevronDown, Check, Square, SquareCheck, HardDrive, Clock, Wifi, WifiOff, Route, UndoDot, Icon, AlertCircle, Loader2, Search, Server, X, GripVertical, RotateCcw, ArrowUpDown } from 'lucide-svelte';
	import { whale } from '@lucide/lab';
	import { Button } from '$lib/components/ui/button';
	import { currentEnvironment, environments, type Environment } from '$lib/stores/environment';
	import { environmentOrder } from '$lib/stores/environment-order';
	import { environmentScope } from '$lib/stores/environment-scope';
	import { page } from '$app/stores';
	import { dndzone, type DndEvent } from 'svelte-dnd-action';
	import { flip } from 'svelte/animate';
	import { cubicOut } from 'svelte/easing';
	import { liveStatus } from '$lib/stores/live-status';
	import EnvironmentIcon from '$lib/components/EnvironmentIcon.svelte';
	import EnvScopePills from '$lib/components/EnvScopePills.svelte';
	import { isScopeRoute, showsEnvPicker, showsHostStrip } from '$lib/utils/header-routes';
	import { headerCount } from '$lib/utils/header-count';
	import { pageTitle } from '$lib/stores/page-title';
	import { toast } from 'svelte-sonner';
	import { themeStore, type FontSize } from '$lib/stores/theme';
	import { formatBytes } from '$lib/utils/format';
	import { getTimeFormat, getDefaultTimezone } from '$lib/stores/settings';
	import { m } from '$lib/paraglide/messages.js';

	// Font size scaling for header
	let fontSize = $state<FontSize>('normal');
	themeStore.subscribe(prefs => fontSize = prefs.fontSize);

	// Derive text and icon size classes based on font size
	const textSizeClass = $derived(() => {
		switch (fontSize) {
			case 'small': return 'text-xs';
			case 'normal': return 'text-xs';
			case 'medium': return 'text-sm';
			case 'large': return 'text-sm';
			case 'xlarge': return 'text-base';
			default: return 'text-xs';
		}
	});

	const iconSizeClass = $derived(() => {
		switch (fontSize) {
			case 'small': return 'h-3 w-3';
			case 'normal': return 'h-3 w-3';
			case 'medium': return 'h-3.5 w-3.5';
			case 'large': return 'h-4 w-4';
			case 'xlarge': return 'h-4 w-4';
			default: return 'h-3 w-3';
		}
	});

	const iconSizeLargeClass = $derived(() => {
		switch (fontSize) {
			case 'small': return 'h-3.5 w-3.5';
			case 'normal': return 'h-3.5 w-3.5';
			case 'medium': return 'h-4 w-4';
			case 'large': return 'h-5 w-5';
			case 'xlarge': return 'h-5 w-5';
			default: return 'h-3.5 w-3.5';
		}
	});

	interface HostInfo {
		hostname: string;
		ipAddress: string;
		platform: string;
		arch: string;
		cpus: number;
		totalMemory: number;
		freeMemory: number;
		uptime: number;
		dockerVersion: string;
		dockerContainers: number;
		dockerContainersRunning: number;
		dockerImages: number;
		environment: Environment & { icon?: string; connectionType?: string; hawserVersion?: string };
	}

	interface DiskUsageInfo {
		LayersSize: number;
		Images: any[];
		Containers: any[];
		Volumes: any[];
		BuildCache: any[];
	}

	let hostInfo = $state<HostInfo | null>(null);
	let diskUsage = $state<DiskUsageInfo | null>(null);
	let diskUsageLoading = $state(false);
	let envAbortController: AbortController | null = null; // Aborts ALL requests when switching envs
	let showDropdown = $state(false);
	let searchTerm = $state('');
	let searchInputRef = $state<HTMLInputElement | null>(null);
	let currentEnvId = $state<number | null>(null);
	let lastUpdated = $state<Date>(new Date());
	// Live wall clock: ticks every second so the menubar time stays current between
	// data refreshes (lastUpdated only moves when data is fetched) (#1182).
	let now = $state<Date>(new Date());
	let initializedFromStore = false;
	let switchingEnvId = $state<number | null>(null); // Track which env is being switched to
	let offlineEnvIds = $state<Set<number>>(new Set()); // Track offline environments

	// Abort all pending requests for current environment
	function abortPendingRequests() {
		if (envAbortController) {
			envAbortController.abort();
			envAbortController = null;
		}
	}

	// Display string for the env hostname / IP in the header (#962).
	// Show both when available; drop only the field that is unknown/empty.
	// Hide the whole block when neither is meaningful (e.g. hawser-edge
	// reports 'unknown' for both).
	const hostLabel = $derived.by(() => {
		if (!hostInfo) return '';
		const isMeaningful = (v: string | undefined) => {
			const t = (v || '').trim();
			return t && t.toLowerCase() !== 'unknown';
		};
		const h = isMeaningful(hostInfo.hostname) ? hostInfo.hostname.trim() : '';
		const ip = isMeaningful(hostInfo.ipAddress) ? hostInfo.ipAddress.trim() : '';
		if (h && ip && h !== ip) return `${h} (${ip})`;
		return h || ip;
	});

	// Reactive environment list from store
	let envList = $derived($environments);
	const showSearch = $derived(envList.length > 8);
	const filteredEnvList = $derived(
		searchTerm.trim()
			? envList.filter((e: Environment) => e.name.toLowerCase().includes(searchTerm.toLowerCase()))
			: envList
	);

	// The scope routes (containers, stacks, images, volumes, networks, terminal) can show
	// several environments at once; elsewhere the selector picks one.
	const scopeRoute = $derived(isScopeRoute($page.url.pathname));
	const showScopePicker = $derived(scopeRoute && envList.length > 1 && !reorderMode);
	const scopeActive = $derived(scopeRoute && $environmentScope.length > 0);
	const allInScope = $derived($environmentScope.length === envList.length);

	// Which top-bar chrome this route shows (shared with PageHeader so they agree): the env
	// picker and the host strip on scope and env-single routes. Env-independent views
	// (templates, activity, backups, schedules, audit, settings, profile) show neither.
	const showEnvPicker = $derived(showsEnvPicker($page.url.pathname));
	const showHostStrip = $derived(showsHostStrip($page.url.pathname));

	// The ticked environments, in the env list's own order, for the pill strip (EnvScopePills)
	// shown in place of the single-host detail strip when a scope is active.
	const scopedEnvs = $derived(
		scopeActive ? envList.filter((e: Environment) => $environmentScope.includes(e.id)) : []
	);

	// The forwarded page title's count badge, formatted like PageHeader's own: a localized
	// number, and the shared "shown / total" message when a total is present and differs
	// (count may be a range string like "1-50", which always differs).
	const pageTitleCount = $derived.by(() => {
		const pt = $pageTitle;
		const countStr = pt?.count === undefined ? undefined : typeof pt.count === 'number' ? pt.count.toLocaleString() : pt.count;
		const hc = headerCount(countStr, pt?.total?.toLocaleString());
		if (hc === null) return null;
		return hc.kind === 'ratio' ? m.pageheader_count_of({ count: hc.count, total: hc.total }) : hc.text;
	});

	function selectSingle(envId: number) {
		// Leaving the multi view only on a page that shows it; /logs, /registry etc. keep the
		// ticked set for when the user returns.
		if (scopeRoute) environmentScope.clear();
		switchEnvironment(envId);
	}

	// --- Reorder ---
	// dndzone owns the gesture (pointer + touch + keyboard); we own the order.
	let reorderMode = $state(false);
	// The list dndzone is currently showing: its own during a drag, ours otherwise.
	let dragList = $state<Environment[] | null>(null);

	// Reordering a filtered subset cannot express a position in the full list,
	// so dragging is only live when every environment is on screen.
	const canReorder = $derived(reorderMode && !searchTerm.trim());

	const reorderList = $derived(dragList ?? envList);

	function handleConsider(e: CustomEvent<DndEvent<Environment>>) {
		dragList = e.detail.items;
	}

	function handleFinalize(e: CustomEvent<DndEvent<Environment>>) {
		const items = e.detail.items;
		dragList = null;
		// A gesture that began before a filter was typed would hand back only the
		// visible environments; saving that would push the hidden ones to the end.
		if (!canReorder || items.length !== envList.length) return;
		environmentOrder.save(items.map((env) => env.id));
	}

	// Clear search and focus when dropdown opens/closes
	$effect(() => {
		if (showDropdown && showSearch) {
			// Use tick to wait for DOM render
			setTimeout(() => searchInputRef?.focus(), 0);
		} else {
			searchTerm = '';
		}
	});

	// A closed menu leaves reorder mode behind it. Reopening into reorder mode would
	// swallow the click meant to switch environment, and a drag abandoned by the
	// close would leave the list dimmed and half-reordered.
	$effect(() => {
		if (!showDropdown && reorderMode) {
			reorderMode = false;
			dragList = null;
		}
	});


	// Subscribe to the store and react to changes (including from command palette)
	currentEnvironment.subscribe(env => {
		if (env) {
			// Only update if different to avoid loops and unnecessary fetches
			// Use Number() for type-safe comparison
			if (Number(env.id) !== Number(currentEnvId)) {
				currentEnvId = env.id;
				// Fetch new host info for the changed environment
				if (initializedFromStore) {
					fetchHostInfo();
					fetchDiskUsage();
				}
			}
			initializedFromStore = true;
		} else if (!env && envList.length > 0 && currentEnvId === null) {
			// Set current env to first if not restored from store
			currentEnvId = envList[0].id;
		}
	});

	// The strip comes back when the multi view ends: load what it shows.
	let wasScopeActive = false;
	$effect(() => {
		const active = scopeActive;
		if (wasScopeActive && !active) untrack(() => { fetchHostInfo(); fetchDiskUsage(); });
		wasScopeActive = active;
	});

	// Watch for when current environment is deleted, all environments removed, or no env selected
	// IMPORTANT: Don't clear state when envList is empty during initial load - wait for environments to load first
	$effect(() => {
		// Skip if environments haven't loaded yet - the store subscription will handle initial setup
		if (envList.length === 0) return;

		if (currentEnvId === null) {
			// No environment selected - select first one
			currentEnvId = envList[0].id;
			fetchHostInfo();
			fetchDiskUsage();
		} else {
			// Use Number() for type-safe comparison in case of string/number mismatch
			const stillExists = envList.find((e: Environment) => Number(e.id) === Number(currentEnvId));
			if (!stillExists) {
				// Current environment was deleted - select first one
				currentEnvId = envList[0].id;
				fetchHostInfo();
				fetchDiskUsage();
			}
		}
	});

	async function fetchHostInfo() {
		// Skip if no environment selected or no abort controller; the strip is hidden in multi.
		if (!currentEnvId || !envAbortController || scopeActive) return;
		const requested = currentEnvId;

		try {
			const url = `/api/host?env=${requested}`;
			const response = await fetch(url, { signal: envAbortController.signal });
			// The environment changed meanwhile: this answer must not switch it back.
			if (requested !== currentEnvId) return;
			if (response.ok) {
				hostInfo = await response.json();
				lastUpdated = new Date();
				if (hostInfo?.environment) {
					currentEnvId = hostInfo.environment.id;
					// Update the store
					currentEnvironment.set({
						id: hostInfo.environment.id,
						name: hostInfo.environment.name,
						highlightChanges: hostInfo.environment.highlightChanges ?? true
					});
				}
			}
		} catch (error) {
			// Ignore abort errors
			if (error instanceof Error && error.name !== 'AbortError') {
				console.error('Failed to fetch host info:', error);
			}
		}
	}

	async function fetchDiskUsage() {
		// Skip if no environment selected or no abort controller; the strip is hidden in multi.
		if (!currentEnvId || !envAbortController || scopeActive) return;

		const requested = currentEnvId;
		diskUsage = null;
		diskUsageLoading = true;

		try {
			const url = `/api/system/disk?env=${requested}`;
			const response = await fetch(url, { signal: envAbortController.signal });
			if (requested !== currentEnvId) return;
			if (response.ok) {
				const data = await response.json();
				diskUsage = data.diskUsage;
			}
		} catch (error) {
			// Ignore abort errors
			if (error instanceof Error && error.name !== 'AbortError') {
				console.error('Failed to fetch disk usage:', error);
			}
			diskUsage = null;
		} finally {
			if (requested === currentEnvId) diskUsageLoading = false;
		}
	}

	// Calculate total disk usage
	let totalDiskUsage = $derived(() => {
		if (!diskUsage) return 0;
		return (diskUsage.LayersSize || 0) +
			(diskUsage.Volumes?.reduce((sum: number, v: any) => sum + (v.UsageData?.Size || 0), 0) || 0);
	});

	async function switchEnvironment(envId: number) {
		// Don't switch if already on this environment
		if (Number(envId) === Number(currentEnvId)) {
			showDropdown = false;
			return;
		}

		// Don't switch if already switching
		if (switchingEnvId !== null) {
			return;
		}

		// IMMEDIATELY abort all pending requests for current environment
		abortPendingRequests();

		// Clear stale data immediately for instant UI feedback
		diskUsage = null;
		diskUsageLoading = false;

		const targetEnv = envList.find((e: Environment) => Number(e.id) === Number(envId));
		const envName = targetEnv?.name || m.hostinfo_environment_fallback({ id: envId });

		// Mark as switching and create new abort controller
		switchingEnvId = envId;
		showDropdown = false;
		envAbortController = new AbortController();

		try {
			// Try to connect to the new environment first
			const url = `/api/host?env=${envId}`;
			const response = await fetch(url, { signal: envAbortController.signal });

			if (!response.ok) {
				offlineEnvIds.add(envId);
				offlineEnvIds = new Set(offlineEnvIds);
				toast.error(m.hostinfo_switch_offline({ name: envName }));
				return;
			}

			const newHostInfo = await response.json();

			if (newHostInfo.error) {
				offlineEnvIds.add(envId);
				offlineEnvIds = new Set(offlineEnvIds);
				toast.error(m.hostinfo_switch_error({ name: envName, error: newHostInfo.error }));
				return;
			}

			// Environment is online, proceed with switch
			offlineEnvIds.delete(envId);
			offlineEnvIds = new Set(offlineEnvIds);
			currentEnvId = envId;
			hostInfo = newHostInfo;
			lastUpdated = new Date();

			// Fetch disk usage (non-blocking, uses shared abort controller)
			fetchDiskUsage();

			// Update the store
			if (newHostInfo.environment) {
				currentEnvironment.set({
					id: newHostInfo.environment.id,
					name: newHostInfo.environment.name,
					highlightChanges: newHostInfo.environment.highlightChanges ?? true
				});
			}
		} catch (error) {
			// Ignore abort errors
			if (error instanceof Error && error.name === 'AbortError') {
				return;
			}
			offlineEnvIds.add(envId);
			offlineEnvIds = new Set(offlineEnvIds);
			toast.error(m.hostinfo_switch_connection_failed({ name: envName }));
		} finally {
			switchingEnvId = null;
		}
	}

	function formatMemory(bytes: number): string {
		const gb = bytes / (1024 * 1024 * 1024);
		return `${gb.toFixed(1)} GB`;
	}

	function formatUptime(seconds: number): string {
		const days = Math.floor(seconds / 86400);
		const hours = Math.floor((seconds % 86400) / 3600);
		if (days > 0) {
			return `${days}d ${hours}h`;
		}
		return `${hours}h`;
	}

	let memoryPercent = $derived(
		hostInfo ? ((hostInfo.totalMemory - hostInfo.freeMemory) / hostInfo.totalMemory) * 100 : 0
	);

	// Prefer the environment's own timezone; fall back to the GLOBAL default-timezone
	// setting (not a hard-coded UTC). An env only STORES a timezone when it differs from
	// the global default (EnvironmentModal: "save if not default"), so a plain env has no
	// stored timezone and must inherit the user's chosen default here, not show UTC (#1340).
	let currentTimezone = $derived(
		(scopeActive ? undefined : $environments.find((e: Environment) => Number(e.id) === Number(currentEnvId))?.timezone)
		|| getDefaultTimezone()
	);

	function formatClock(date: Date, timezone: string): string {
		return new Intl.DateTimeFormat('en-GB', {
			timeZone: timezone,
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			hour12: getTimeFormat() === '12h'
		}).format(date);
	}

	function handleClickOutside(event: MouseEvent) {
		// dndzone lifts the dragged row onto document.body, so the pointer release
		// that ends a drag looks like a click outside the menu. Closing there would
		// unmount the list before dndzone can finalize, losing the new order.
		if (dragList) return;
		const target = event.target as HTMLElement;
		if (!target.closest('.env-dropdown')) {
			showDropdown = false;
		}
	}

	onMount(() => {
		// Create initial abort controller
		envAbortController = new AbortController();
		fetchHostInfo();
		fetchDiskUsage();
		// No polling - only fetch on mount and environment switch
		document.addEventListener('click', handleClickOutside);
		const clockTimer = setInterval(() => { now = new Date(); }, 1000);
		return () => {
			abortPendingRequests(); // Abort on destroy
			clearInterval(clockTimer);
			document.removeEventListener('click', handleClickOutside);
		};
	});

</script>

<div class="flex items-center gap-3 min-w-0 flex-1 {textSizeClass()} text-muted-foreground">
	{#if !showEnvPicker && $pageTitle}
		<!-- Env-independent view: no picker here, so the page's title fills the bar
		     instead of leaving it empty. The page drops its own title row to match. -->
		<div class="flex items-center gap-2.5 min-w-0 flex-1 text-foreground">
			{#if $pageTitle.icon}
				{@const TitleIcon = $pageTitle.icon}
				<TitleIcon class="w-5 h-5 shrink-0 {$pageTitle.iconClass ?? ''}" />
			{/if}
			<h1 class="text-xl font-bold shrink-0">{$pageTitle.title}</h1>
			{#if pageTitleCount}
				<span class="shrink-0 inline-flex items-center justify-center rounded-md bg-muted px-2 h-5 text-xs tabular-nums text-muted-foreground">
					{pageTitleCount}
				</span>
			{/if}
			{#if $pageTitle.actions}
				<!-- Page filters/actions ride here. The inner ml-auto hugs them to the right
				     of the bar (like the global controls) when they fit; when they are wider
				     than the header they instead scroll sideways from the LEFT, so the first
				     filter (usually search) stays reachable rather than scrolling off. -->
				<div class="flex items-center min-w-0 flex-1 overflow-x-auto text-muted-foreground">
					<div class="flex items-center gap-2 ml-auto">
						{@render $pageTitle.actions()}
					</div>
				</div>
			{/if}
		</div>
	{/if}
	<!-- Environment selector. Hidden on env-independent views (templates, activity,
	     backups, schedules, audit, settings, profile), which depend on no selected env. -->
	{#if showEnvPicker}
	<div class="relative env-dropdown">
		<button
			onclick={() => (showDropdown = !showDropdown)}
			class="flex items-center gap-1.5 -ml-1 px-1 py-1 rounded-md hover:bg-muted transition-colors cursor-pointer"
		>
			{#if scopeActive}
				<Server class="{iconSizeLargeClass()} text-primary" />
				<span class="font-medium text-foreground whitespace-nowrap inline-flex items-center gap-1.5">
					{m.hostinfo_environments_label()}
					<!-- Always a pill with the count; "all" prefix when every environment is selected. -->
					<span class="inline-flex items-center gap-1 rounded-full bg-primary/15 text-primary px-1.5 h-4 text-2xs font-semibold uppercase tracking-wide">
						{#if allInScope}{m.hostinfo_scope_all()}{/if}
						<span class="tabular-nums">{$environmentScope.length}</span>
					</span>
				</span>
			{:else if hostInfo?.environment && Number(hostInfo.environment.id) === Number(currentEnvId)}
				<EnvironmentIcon icon={hostInfo.environment.icon || 'globe'} envId={hostInfo.environment.id} class="{iconSizeLargeClass()} text-primary" />
				<span class="font-medium text-foreground">{hostInfo.environment.name}</span>
			{:else if currentEnvId && envList.length > 0}
				{@const currentEnv = envList.find(e => Number(e.id) === Number(currentEnvId))}
				{#if currentEnv}
					<EnvironmentIcon icon={currentEnv.icon || 'globe'} envId={currentEnv.id} class="{iconSizeLargeClass()} text-primary" />
					<span class="font-medium text-foreground">{currentEnv.name}</span>
				{:else}
					<Globe class="{iconSizeLargeClass()} text-muted-foreground" />
					<span class="font-medium text-foreground">{m.hostinfo_select_environment()}</span>
				{/if}
			{:else}
				<Globe class="{iconSizeLargeClass()} text-muted-foreground" />
				<span class="font-medium text-foreground">{m.hostinfo_no_environments()}</span>
			{/if}
			<ChevronDown class="{iconSizeClass()}" />
		</button>

		{#if showDropdown && envList.length > 0}
			<div class="absolute top-full left-0 mt-1 min-w-56 w-max max-w-80 bg-popover border rounded-md shadow-lg z-50">
				{#if showSearch}
					<div class="sticky top-0 bg-popover border-b px-2 py-1.5">
						<div class="relative">
							<Search class="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
							<input
								bind:this={searchInputRef}
								bind:value={searchTerm}
								type="text"
								placeholder={m.hostinfo_search_placeholder()}
								class="w-full pl-7 pr-7 py-1 text-sm bg-transparent border rounded focus:outline-none focus:ring-1 focus:ring-ring"
								onclick={(e) => e.stopPropagation()}
								onkeydown={(e) => {
									if (e.key === 'Escape') {
										if (searchTerm) {
											searchTerm = '';
										} else {
											showDropdown = false;
										}
									}
								}}
							/>
							{#if searchTerm}
								<button
									class="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded hover:bg-muted"
									onclick={(e) => { e.stopPropagation(); searchTerm = ''; searchInputRef?.focus(); }}
								>
									<X class="w-3 h-3 text-muted-foreground" />
								</button>
							{/if}
						</div>
					</div>
				{/if}
				{#if showScopePicker && !searchTerm.trim()}
					<button
						type="button"
						class="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-muted transition-colors text-left cursor-pointer border-b"
						onclick={(e) => { e.stopPropagation(); if (allInScope) { environmentScope.clear(); } else { environmentScope.selectAll(); showDropdown = false; } }}
					>
						{#if allInScope}
							<SquareCheck class="{iconSizeLargeClass()} text-primary shrink-0" />
						{:else}
							<Square class="{iconSizeLargeClass()} text-muted-foreground shrink-0" />
						{/if}
						<span class="flex-1 whitespace-nowrap">{m.hostinfo_all_environments()}</span>
					</button>
				{/if}
				<div
					class="py-1 max-h-[calc(100vh-8rem)] overflow-y-auto"
					use:dndzone={{
						items: canReorder ? reorderList : filteredEnvList,
						dragDisabled: !canReorder,
						flipDurationMs: 180,
						dropTargetStyle: {}
					}}
					onconsider={handleConsider}
					onfinalize={handleFinalize}
				>
					{#each canReorder ? reorderList : filteredEnvList as env (env.id)}
						{@const isOffline = offlineEnvIds.has(env.id)}
						{@const isSwitching = switchingEnvId === env.id}
						<div
							animate:flip={{ duration: 180, easing: cubicOut }}
							class="w-full flex items-center gap-2 px-3 text-sm hover:bg-muted transition-colors {canReorder
								? 'cursor-grab active:cursor-grabbing'
								: ''}"
							class:opacity-60={isOffline && !isSwitching}
						>
							{#if canReorder}
								<GripVertical class="{iconSizeLargeClass()} text-muted-foreground shrink-0 py-2" />
							{:else if showScopePicker}
								{@const inScope = $environmentScope.includes(env.id) || ($environmentScope.length === 0 && Number(env.id) === Number(currentEnvId))}
								<button
									type="button"
									role="checkbox"
									aria-checked={inScope}
									title={m.hostinfo_show_together_title()}
									class="shrink-0 py-2 cursor-pointer"
									onclick={(e) => { e.stopPropagation(); environmentScope.toggle(env.id); }}
								>
									{#if inScope}
										<SquareCheck class="{iconSizeLargeClass()} text-primary" />
									{:else}
										<Square class="{iconSizeLargeClass()} text-muted-foreground" />
									{/if}
								</button>
							{/if}
							<button
								type="button"
								onclick={() => { if (!canReorder) selectSingle(env.id); }}
								disabled={isSwitching}
								class="flex-1 min-w-0 flex items-center gap-2 py-2 text-left cursor-pointer disabled:cursor-wait disabled:opacity-70"
							>
								{#if isSwitching}
									<Loader2 class="{iconSizeLargeClass()} text-muted-foreground shrink-0 animate-spin" />
								{:else if isOffline}
									<WifiOff class="{iconSizeLargeClass()} text-destructive shrink-0" />
								{:else}
									<EnvironmentIcon icon={env.icon || 'globe'} envId={env.id} class="{iconSizeLargeClass()} text-muted-foreground shrink-0" />
								{/if}
								<span class="flex-1 whitespace-nowrap" class:text-muted-foreground={isOffline}>{env.name}</span>
								{#if isOffline && !isSwitching}
									<span class="text-xs text-destructive">{m.hostinfo_offline()}</span>
								{:else if Number(env.id) === Number(currentEnvId) && !scopeActive}
									<Check class="{iconSizeLargeClass()} text-primary shrink-0" />
								{/if}
							</button>
						</div>
					{:else}
						<div class="px-3 py-2 text-sm text-muted-foreground">
							{m.hostinfo_no_matching_environments()}
						</div>
					{/each}
				</div>
				{#if envList.length > 1 && (!searchTerm.trim() || reorderMode)}
					<!-- Toggling reorder mode swaps these buttons, so the clicked one is
					     gone by the time the document listener tests it and the menu
					     reads the click as landing outside itself. -->
					<div
						class="border-t px-3 py-1.5 flex items-center gap-3 text-xs leading-none"
						onclick={(e) => e.stopPropagation()}
					>
						{#if reorderMode}
							<button
								type="button"
								class="flex items-center gap-1 font-medium text-muted-foreground hover:text-foreground transition-colors"
								title={m.hostinfo_reset_order_title()}
								onclick={() => {
									environmentOrder.reset();
									dragList = null;
									reorderMode = false;
								}}
							>
								<RotateCcw class="w-3 h-3 shrink-0 text-red-400" />
								{m.sidebar_reset()}
							</button>
							<button
								type="button"
								class="flex items-center gap-1 font-medium text-muted-foreground hover:text-foreground transition-colors"
								onclick={() => (reorderMode = false)}
							>
								<Check class="w-3 h-3 shrink-0 text-emerald-500" />
								{m.sidebar_apply()}
							</button>
						{:else}
							<button
								type="button"
								class="flex items-center gap-1 font-medium text-muted-foreground hover:text-foreground transition-colors"
								title={m.hostinfo_reorder_title()}
								onclick={() => (reorderMode = true)}
							>
								<ArrowUpDown class="w-3 h-3 shrink-0" />
								{m.hostinfo_reorder()}
							</button>
						{/if}
					</div>
				{/if}
			</div>
		{/if}
	</div>
	{/if}

	{#if showHostStrip}
	{#if scopeActive}
		<!-- Multi-env scope: the single host's details do not apply, so show which
		     environments are selected as pills instead. -->
		<span class="text-border">|</span>
		<EnvScopePills envs={scopedEnvs} onopen={() => (showDropdown = true)} />
	{:else if hostInfo}
		<span class="text-border">|</span>

		<!-- Hostname / IP (#962) — first info segment after the env dropdown.
		     Hidden on narrow viewports to keep the strip readable. -->
		{#if hostLabel}
			<div class="hidden xl:flex items-center gap-1" title={m.hostinfo_hostname_ip_title()}>
				<Server class="{iconSizeClass()}" />
				<span>{hostLabel}</span>
			</div>
			<span class="hidden xl:inline text-border">|</span>
		{/if}

		<!-- Platform/OS -->
		<span class="hidden md:inline">{hostInfo.platform} {hostInfo.arch}</span>

		<span class="hidden md:inline text-border">|</span>

		<!-- Docker version -->
		<span class="hidden md:inline">Docker {hostInfo.dockerVersion}</span>

		<span class="hidden md:inline text-border">|</span>

		<!-- Connection type -->
		<div class="hidden md:flex items-center gap-1">
			{#if hostInfo.environment?.connectionType === 'hawser-standard'}
				<Route class="{iconSizeClass()}" />
				<span>Hawser (standard){hostInfo.environment.hawserVersion ? ` ${hostInfo.environment.hawserVersion}` : ''}</span>
			{:else if hostInfo.environment?.connectionType === 'hawser-edge'}
				<UndoDot class="{iconSizeClass()}" />
				<span>Hawser (edge){hostInfo.environment.hawserVersion ? ` ${hostInfo.environment.hawserVersion}` : ''}</span>
			{:else}
				<Icon iconNode={whale} class="{iconSizeClass()}" />
				<span>Socket</span>
			{/if}
		</div>

		<span class="hidden md:inline text-border">|</span>

		<!-- CPU cores -->
		{#if hostInfo.cpus > 0}
			<span class="hidden lg:inline">{m.hostinfo_cpu_cores({ count: hostInfo.cpus })}</span>
			<span class="hidden lg:inline text-border">|</span>
		{/if}

		<!-- Memory -->
		{#if hostInfo.totalMemory > 0}
			<span class="hidden lg:inline">{formatBytes(hostInfo.totalMemory)} RAM</span>
			<span class="hidden lg:inline text-border">|</span>
		{/if}

		<!-- Disk usage - only show when data is available (hide on timeout/error) -->
		{#if diskUsage && !diskUsageLoading}
			<div class="hidden xl:flex items-center gap-1">
				<HardDrive class="{iconSizeClass()}" />
				<span>{formatBytes(totalDiskUsage())}</span>
			</div>
			<span class="hidden xl:inline text-border">|</span>
		{/if}

		<!-- Uptime - hidden for direct remote connections without Hawser -->
		{#if hostInfo.uptime > 0}
			<div class="hidden xl:flex items-center gap-1">
				<Clock class="{iconSizeClass()}" />
				<span>{formatUptime(hostInfo.uptime)}</span>
			</div>
			<span class="hidden xl:inline text-border">|</span>
		{/if}
	{/if}

	<!-- Clock, plus the Live indicator while the page relies on a live stream: green when
	     every stream it uses is connected, hidden on pages that use none. -->
	{#if hostInfo || scopeActive}
		<span class="text-border">|</span>
		<div
			class="flex items-center gap-2 shrink-0 {$liveStatus === 'live' ? 'text-emerald-500' : 'text-muted-foreground'}"
			title={$liveStatus === 'idle' ? undefined : $liveStatus === 'live' ? m.hostinfo_live_connected() : m.hostinfo_live_disconnected()}
		>
			<span
				class="text-muted-foreground tabular-nums"
				title={m.hostinfo_clock_title({ timezone: currentTimezone, time: formatClock(lastUpdated, currentTimezone) })}
			>{formatClock(now, currentTimezone)}</span>
			{#if $liveStatus === 'live'}
				<Wifi class="{iconSizeLargeClass()}" />
				<span class="font-medium">{m.hostinfo_live()}</span>
			{:else if $liveStatus === 'connecting'}
				<WifiOff class="{iconSizeLargeClass()}" />
			{/if}
		</div>
	{/if}
	{/if}
</div>
