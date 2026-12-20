<svelte:head>
	<title>{m.nav_registry()} - Dockhand</title>
</svelte:head>

<script lang="ts">
	import { base } from '$app/paths';
	import { parseRegistryUrl } from '$lib/utils/registry-url';
	import { onMount } from 'svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { SearchInput } from '$lib/components/ui/search-input';
	import * as Select from '$lib/components/ui/select';
	import { Search, Download, Star, RefreshCw, Settings2, List, Play, Copy, Clipboard, Check, Server, Icon, ChevronRight, ChevronDown, Loader2, Tag, Calendar, HardDrive, Trash2, HelpCircle, ShieldCheck, BadgeCheck } from 'lucide-svelte';
	import MultiSelectFilter from '$lib/components/MultiSelectFilter.svelte';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import ConfirmPopover from '$lib/components/ConfirmPopover.svelte';
	import { toast } from 'svelte-sonner';
	import { whale } from '@lucide/lab';
	import { formatBytes } from '$lib/utils/format';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Label } from '$lib/components/ui/label';
	import { Badge } from '$lib/components/ui/badge';
	import CreateContainerModal from '../containers/CreateContainerModal.svelte';
	import ImagePullModal from '$lib/components/ImagePullModal.svelte';
	import CopyToRegistryModal from './CopyToRegistryModal.svelte';
	import DhiCatalogBrowser from './DhiCatalogBrowser.svelte';
	import { isDhiRegistry } from '$lib/utils/dhi-registry';
	import { categoryIcon } from './dhi-category-icons';
	import { canAccess } from '$lib/stores/auth';
	import { currentEnvironment, appendEnvParam } from '$lib/stores/environment';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import { m } from '$lib/paraglide/messages.js';

	interface Registry {
		id: number;
		name: string;
		url: string;
		username?: string;
		hasCredentials: boolean;
		isDefault: boolean;
	}

	interface SearchResult {
		name: string;
		description: string;
		star_count: number;
		is_official: boolean;
		is_automated: boolean;
	}

	interface TagInfo {
		name: string;
		size?: number;
		lastUpdated?: string;
		digest?: string;
		// Lazy per-tag enrichment (#876). V2 tags/list gives only names; size/date are
		// fetched per visible tag from the manifest on expand.
		//   'idle'    - not a self-hosted V2 tag (Docker Hub) or not yet queued
		//   'loading' - manifest fetch in flight (show a mini spinner)
		//   'done'    - size/date resolved (or legitimately absent)
		//   'unavailable' - manifest gave nothing usable; show '?' + reason tooltip
		enrichState?: 'idle' | 'loading' | 'done' | 'unavailable';
		enrichReason?: string;
	}

	interface ExpandedImageState {
		loading: boolean;
		loadingMore: boolean;
		error: string;
		tags: TagInfo[];
		total: number;
		page: number;
		pageSize: number;
		hasNext: boolean;
	}

	let registries = $state<Registry[]>([]);
	let expandedImages = $state<Record<string, ExpandedImageState>>({});
	let selectedRegistryId = $state<number | null>(null);

	let searchTerm = $state('');
	let browseFilter = $state('');
	let results = $state<SearchResult[]>([]);
	let loading = $state(false);
	let browsing = $state(false);
	let loadingMore = $state(false);
	let searched = $state(false);
	let browseMode = $state(false);
	let errorMessage = $state('');

	// Pagination state for browse mode
	let hasMoreResults = $state(false);
	let nextPageCursor = $state<string | null>(null);

	// Filtered results for browse mode
	let filteredResults = $derived(
		browseMode && browseFilter.trim()
			? results.filter(r => r.name.toLowerCase().includes(browseFilter.toLowerCase()))
			: results
	);

	// Copy to registry modal state
	let showCopyModal = $state(false);
	let copyImageName = $state('');
	let copyImageTag = $state('latest');

	// Run modal state
	let showRunModal = $state(false);
	let runImageName = $state('');

	// Pull modal state
	let showPullModal = $state(false);
	let pullImageName = $state('');

	// Scanner settings - scanning enabled if scanner is configured
	let envHasScanning = $state(false);

	// Delete confirmation state
	let confirmDeleteKey = $state<string | null>(null);
	let deleting = $state(false);


	let scrollContainer: HTMLDivElement | undefined;

	let selectedRegistry = $derived(registries.find(r => r.id === selectedRegistryId));

	// Check if a registry is Docker Hub
	function isDockerHub(registry: Registry): boolean {
		const url = registry.url.toLowerCase();
		return url.includes('docker.io') ||
			   url.includes('hub.docker.com') ||
			   url.includes('registry.hub.docker.com');
	}

	// A dhi.io registry (however it was added) gets the dedicated DHI catalog browser.
	let isDhiSelected = $derived(!!selectedRegistry && isDhiRegistry(selectedRegistry.url));
	// DHI browser filter state, lifted here so the filter bar sits on the dropdown row.
	let dhiFilter = $state('');
	// Compliance/tier facets as a multi-select (fips / stig / els).
	let dhiFacets = $state<string[]>([]);
	let dhiCategory = $state('');
	let dhiTotal = $state(0);
	let dhiLoading = $state(false);
	// The DHI catalog categories, fetched from Docker Hub so the filter stays in sync.
	let dhiCategories = $state<Array<{ name: string; slug: string }>>([]);
	async function loadDhiCategories() {
		if (dhiCategories.length) return;
		try {
			const res = await fetch('/api/registry/dhi/categories');
			if (res.ok) dhiCategories = (await res.json()).categories ?? [];
		} catch { /* non-fatal: the filter just has no options */ }
	}
	$effect(() => {
		if (isDhiSelected) loadDhiCategories();
	});

	// Check if registry supports browsing (not Docker Hub, not DHI - which has its own UI)
	let supportsBrowsing = $derived(() => {
		if (!selectedRegistry) return false;
		return !isDockerHub(selectedRegistry) && !isDhiRegistry(selectedRegistry.url);
	});

	// Get registries that can be pushed to (exclude Docker Hub, pull-only dhi.io and the source registry)
	let pushableRegistries = $derived(registries.filter(r => {
		return !isDockerHub(r) && !isDhiRegistry(r.url) && r.id !== selectedRegistryId;
	}));

	async function fetchRegistries() {
		try {
			const response = await fetch('/api/registries');
			registries = await response.json();
			if (!selectedRegistryId && registries.length > 0) {
				const defaultRegistry = registries.find(r => r.isDefault);
				selectedRegistryId = defaultRegistry?.id ?? registries[0].id;
			}
		} catch (error) {
			console.error('Failed to fetch registries:', error);
		}
	}

	async function fetchScannerSettings(envId?: number | null) {
		try {
			const url = envId ? `/api/settings/scanner?env=${envId}&settingsOnly=true` : '/api/settings/scanner?settingsOnly=true';
			const response = await fetch(url);
			if (response.ok) {
				const data = await response.json();
				const scanner = data.settings?.scanner ?? 'none';
				// Scanning is enabled if a scanner is configured
				envHasScanning = scanner !== 'none';
			}
		} catch (error) {
			console.error('Failed to fetch scanner settings:', error);
		}
	}

	// Re-fetch scanner settings when environment changes
	$effect(() => {
		const envId = $currentEnvironment?.id;
		fetchScannerSettings(envId);
	});

	async function search() {
		if (!searchTerm.trim()) return;

		loading = true;
		searched = true;
		browseMode = false;
		errorMessage = '';
		try {
			let url = `/api/registry/search?term=${encodeURIComponent(searchTerm)}`;
			if (selectedRegistryId) {
				url += `&registry=${selectedRegistryId}`;
			}
			if ($currentEnvironment?.id) {
				url += `&env=${$currentEnvironment.id}`;
			}
			const response = await fetch(url);
			if (response.ok) {
				const data = await response.json();
				// Search returns a bare array normally, or { results, notSupported, message }
				// when the registry won't allow catalog listing (GitLab/Harbor, #873).
				if (Array.isArray(data)) {
					results = data;
				} else {
					results = data.results || [];
					if (data.notSupported && results.length === 0) {
						errorMessage = data.message || m.registry_error_search_not_supported();
					}
				}
			} else {
				const data = await response.json();
				errorMessage = data.error || m.registry_error_search_failed();
				results = [];
			}
		} catch (error) {
			console.error('Failed to search images:', error);
			errorMessage = m.registry_error_search_images();
			results = [];
		} finally {
			loading = false;
		}
	}

	async function browse(loadMore = false) {
		if (!selectedRegistryId) return;

		if (loadMore) {
			loadingMore = true;
		} else {
			browsing = true;
			searched = true;
			browseMode = true;
			results = [];
			hasMoreResults = false;
			nextPageCursor = null;
		}
		errorMessage = '';

		try {
			let url = `/api/registry/catalog?registry=${selectedRegistryId}`;
			if (loadMore && nextPageCursor) {
				url += `&last=${encodeURIComponent(nextPageCursor)}`;
			}

			const response = await fetch(url);
			if (response.ok) {
				const data = await response.json();

				// Handle both old array format and new paginated format
				if (Array.isArray(data)) {
					// Old format (backwards compat)
					results = loadMore ? [...results, ...data] : data;
					hasMoreResults = false;
					nextPageCursor = null;
				} else {
					// New paginated format
					const newResults = data.repositories || [];
					results = loadMore ? [...results, ...newResults] : newResults;
					hasMoreResults = data.pagination?.hasMore || false;
					nextPageCursor = data.pagination?.nextLast || null;
				}
			} else {
				const data = await response.json();
				errorMessage = data.error || m.registry_error_browse_failed();
				if (!loadMore) {
					results = [];
				}
			}
		} catch (error) {
			console.error('Failed to browse registry:', error);
			errorMessage = m.registry_error_browse_failed();
			if (!loadMore) {
				results = [];
			}
		} finally {
			browsing = false;
			loadingMore = false;
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			search();
		}
	}


	function buildFullImageName(name: string): string {
		// Build full image name with registry prefix if applicable
		if (selectedRegistry && supportsBrowsing()) {
			// Extract host from URL (e.g., "https://registry.example.com" -> "registry.example.com")
			return `${parseRegistryUrl(selectedRegistry.url).host}/${name}`;
		}
		return name;
	}

	function handleRegistryChange() {
		// Clear results when registry changes
		results = [];
		searched = false;
		browseMode = false;
		browseFilter = '';
		errorMessage = '';
		expandedImages = {};
		hasMoreResults = false;
		nextPageCursor = null;
	}

	async function toggleImageExpansion(imageName: string) {
		if (expandedImages[imageName]) {
			// Collapse
			const { [imageName]: _, ...rest } = expandedImages;
			expandedImages = rest;
		} else {
			// Expand and fetch first page
			await fetchTagsPage(imageName, 1, true);
		}
	}

	async function loadMoreTags(imageName: string) {
		const state = expandedImages[imageName];
		if (!state || state.loading || state.loadingMore || !state.hasNext) return;
		await fetchTagsPage(imageName, state.page + 1, false);
	}

	async function fetchTagsPage(imageName: string, page: number, isFirstLoad: boolean) {
		const currentState = expandedImages[imageName];

		expandedImages = {
			...expandedImages,
			[imageName]: {
				loading: isFirstLoad,
				loadingMore: !isFirstLoad,
				error: '',
				tags: currentState?.tags || [],
				total: currentState?.total || 0,
				page: currentState?.page || 0,
				pageSize: 20,
				hasNext: currentState?.hasNext || false
			}
		};

		try {
			let url = `/api/registry/tags?image=${encodeURIComponent(imageName)}&page=${page}&pageSize=20`;
			if (selectedRegistryId) {
				url += `&registry=${selectedRegistryId}`;
			}

			const response = await fetch(url);
			if (response.ok) {
				const data = await response.json();
				const prevState = expandedImages[imageName];
				const existingTags = isFirstLoad ? [] : (prevState?.tags || []);
				expandedImages = {
					...expandedImages,
					[imageName]: {
						loading: false,
						loadingMore: false,
						error: '',
						tags: [...existingTags, ...data.tags],
						total: data.total,
						page: data.page,
						pageSize: data.pageSize,
						hasNext: data.hasNext
					}
				};
				// Lazily enrich the newly-loaded tags with size/date (#876). Docker Hub
				// tags already carry both, so only enrich self-hosted V2 registries.
				if (selectedRegistryId) {
					enrichTags(imageName, data.tags);
				}
			} else {
				const data = await response.json();
				expandedImages = {
					...expandedImages,
					[imageName]: {
						...expandedImages[imageName],
						loading: false,
						loadingMore: false,
						error: data.error || m.registry_error_fetch_tags()
					}
				};
			}
		} catch (error: any) {
			expandedImages = {
				...expandedImages,
				[imageName]: {
					...expandedImages[imageName],
					loading: false,
					loadingMore: false,
					error: error.message || m.registry_error_fetch_tags()
				}
			};
		}
	}

	// Fetch size/date for a batch of tags, a few at a time, updating each row as it
	// resolves (#876). Fully best-effort: any failure leaves the row's enrichState
	// 'unavailable' with a reason; it never throws or blocks the tag list.
	async function enrichTags(imageName: string, tags: TagInfo[]) {
		const CONCURRENCY = 4;
		const queue = tags.filter((t) => !t.enrichState || t.enrichState === 'idle');

		// Mark queued tags as loading so the spinner shows immediately.
		for (const t of queue) setTagEnrich(imageName, t.name, { enrichState: 'loading' });

		let idx = 0;
		const worker = async () => {
			while (idx < queue.length) {
				const tag = queue[idx++];
				try {
					const params = new URLSearchParams({
						image: imageName,
						tag: tag.name,
						registry: String(selectedRegistryId)
					});
					const res = await fetch(`/api/registry/tag-info?${params}`);
					const info = res.ok ? await res.json() : {};
					const hasData = info?.size != null || info?.lastUpdated != null;
					setTagEnrich(imageName, tag.name, {
						size: info?.size ?? undefined,
						lastUpdated: info?.lastUpdated ?? undefined,
						enrichState: hasData ? 'done' : 'unavailable',
						enrichReason: hasData ? undefined : (info?.reason || m.registry_tag_info_unavailable())
					});
				} catch {
					setTagEnrich(imageName, tag.name, { enrichState: 'unavailable', enrichReason: m.registry_tag_info_request_failed() });
				}
			}
		};

		await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
	}

	// Merge enrichment fields into a single tag row (matched by name) immutably.
	function setTagEnrich(imageName: string, tagName: string, patch: Partial<TagInfo>) {
		const state = expandedImages[imageName];
		if (!state) return;
		expandedImages = {
			...expandedImages,
			[imageName]: {
				...state,
				tags: state.tags.map((t) => (t.name === tagName ? { ...t, ...patch } : t))
			}
		};
	}

	function handleTagsWheel(event: WheelEvent, imageName: string) {
		const target = event.currentTarget as HTMLElement;

		// Prevent page scroll when at top/bottom of tags list
		const atTop = target.scrollTop === 0;
		const atBottom = target.scrollHeight - target.scrollTop - target.clientHeight < 1;

		if ((atTop && event.deltaY < 0) || (atBottom && event.deltaY > 0)) {
			event.preventDefault();
		}

		// Load more when near bottom
		const state = expandedImages[imageName];
		if (!state || !state.hasNext || state.loading || state.loadingMore) return;

		if (target.scrollHeight - target.scrollTop - target.clientHeight < 50) {
			loadMoreTags(imageName);
		}
	}

	function formatRegistryBytes(bytes?: number): string {
		if (!bytes) return '-';
		return formatBytes(bytes);
	}

	function formatDate(dateStr?: string): string {
		if (!dateStr) return '-';
		const date = new Date(dateStr);
		const now = new Date();
		const diffMs = now.getTime() - date.getTime();
		const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

		if (diffDays === 0) return m.registry_date_today();
		if (diffDays === 1) return m.registry_date_yesterday();
		if (diffDays < 7) return m.registry_date_days_ago({ count: diffDays });
		if (diffDays < 30) return m.registry_date_weeks_ago({ count: Math.floor(diffDays / 7) });
		if (diffDays < 365) return m.registry_date_months_ago({ count: Math.floor(diffDays / 30) });
		return m.registry_date_years_ago({ count: Math.floor(diffDays / 365) });
	}

	function openCopyModal(imageName: string, tag?: string) {
		// Build full image name with registry prefix (no tag - modal handles that)
		copyImageName = buildFullImageName(imageName);
		copyImageTag = tag || 'latest';
		showCopyModal = true;
	}

	function openRunModal(imageName: string, tag?: string) {
		// Build full image name with registry prefix if applicable
		const imageWithTag = tag ? `${imageName}:${tag}` : imageName;
		if (selectedRegistry && supportsBrowsing()) {
			runImageName = `${parseRegistryUrl(selectedRegistry.url).host}/${imageWithTag}`;
		} else {
			runImageName = imageWithTag;
		}
		showRunModal = true;
	}

	function openPullModal(imageName: string, tag?: string) {
		// Build full image name with registry prefix if applicable
		const imageWithTag = tag ? `${imageName}:${tag}` : imageName;
		pullImageName = buildFullImageName(imageWithTag);
		showPullModal = true;
	}

	async function deleteTag(imageName: string, tag: string) {
		if (!selectedRegistryId) return;

		deleting = true;
		try {
			const response = await fetch(`/api/registry/image?registry=${selectedRegistryId}&image=${encodeURIComponent(imageName)}&tag=${encodeURIComponent(tag)}`, {
				method: 'DELETE'
			});

			if (response.ok) {
				toast.success(m.registry_toast_deleted({ name: `${imageName}:${tag}` }));
				// Refresh tags for this image
				const state = expandedImages[imageName];
				if (state) {
					expandedImages = {
						...expandedImages,
						[imageName]: {
							...state,
							tags: state.tags.filter(t => t.name !== tag),
							total: Math.max(0, state.total - 1)
						}
					};
				}
			} else {
				const data = await response.json();
				toast.error(data.error || m.registry_toast_delete_failed());
			}
		} catch (error: any) {
			toast.error(error.message || m.registry_toast_delete_failed());
		} finally {
			deleting = false;
			confirmDeleteKey = null;
		}
	}

	function getTypeClasses(type: string): string {
		const base = 'text-xs px-1.5 py-0.5 rounded-sm font-medium inline-block w-14 text-center';
		switch (type) {
			case 'official':
				return `${base} bg-emerald-200 dark:bg-emerald-800 text-emerald-900 dark:text-emerald-100`;
			case 'automated':
				return `${base} bg-sky-200 dark:bg-sky-800 text-sky-900 dark:text-sky-100`;
			default:
				return `${base} bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300`;
		}
	}

	onMount(() => {
		// Only fetch registries if user has permission
		if ($canAccess('registries', 'view')) {
			fetchRegistries();
		}
	});
</script>

<!--
	Size/Modified cell for a registry tag (#876). Shows a mini spinner while the
	per-tag manifest is being fetched, the formatted value once resolved, or a '?'
	with a tooltip explaining why it's unavailable (multi-arch, no date, auth, etc.).
-->
{#snippet enrichCell(tag: TagInfo, formatted: string, hasValue: boolean)}
	{#if tag.enrichState === 'loading'}
		<Loader2 class="w-3 h-3 animate-spin text-muted-foreground/60" />
	{:else if hasValue}
		{formatted}
	{:else if tag.enrichState === 'unavailable'}
		<Tooltip.Provider delayDuration={150}>
			<Tooltip.Root>
				<Tooltip.Trigger class="cursor-help">
					<HelpCircle class="w-3 h-3 text-muted-foreground/50" />
				</Tooltip.Trigger>
				<Tooltip.Portal>
					<Tooltip.Content side="top" sideOffset={6}>
						{tag.enrichReason || m.registry_tag_info_unavailable()}
					</Tooltip.Content>
				</Tooltip.Portal>
			</Tooltip.Root>
		</Tooltip.Provider>
	{:else}
		-
	{/if}
{/snippet}

<div class="h-full flex flex-col gap-3 overflow-hidden">
	<div class="shrink-0 flex flex-wrap justify-between items-center gap-3 min-h-8">
		<PageHeader icon={Download} title={m.nav_registry()} showConnection={false} />
		{#if $canAccess('registries', 'edit')}
		<a href="{base}/settings?tab=registries" class="inline-flex items-center justify-center gap-2 whitespace-nowrap font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 border border-input bg-background shadow-sm hover:bg-accent hover:text-accent-foreground h-8 rounded-md px-3 text-xs">
			<Settings2 class="w-4 h-4" />
			{m.registry_manage()}
		</a>
		{/if}
	</div>

	<!-- Registry Selector + Search Bar -->
	<div class="shrink-0 flex items-center gap-2">
		<Select.Root type="single" value={selectedRegistryId ? String(selectedRegistryId) : undefined} onValueChange={(v) => { selectedRegistryId = Number(v); handleRegistryChange(); }}>
			<Select.Trigger class="h-9 min-w-64 max-w-80 shrink-0">
				{@const selected = registries.find(r => r.id === selectedRegistryId)}
				{#if selected && isDockerHub(selected)}
					<Icon iconNode={whale} class="w-4 h-4 mr-2 text-muted-foreground shrink-0" />
				{:else if selected && isDhiRegistry(selected.url)}
					<ShieldCheck class="w-4 h-4 mr-2 text-emerald-500 shrink-0" />
				{:else}
					<Server class="w-4 h-4 mr-2 text-muted-foreground shrink-0" />
				{/if}
				<span class="truncate">{selected ? selected.name : m.images_push_select_registry()}</span>
				{#if selected?.hasCredentials}
					<Badge variant="outline" class="ml-1.5 text-xs shrink-0">auth</Badge>
				{/if}
			</Select.Trigger>
			<Select.Content>
				{#each registries as registry}
					<Select.Item value={String(registry.id)} label={registry.name}>
						{#if isDockerHub(registry)}
							<Icon iconNode={whale} class="w-4 h-4 mr-2 text-muted-foreground" />
						{:else if isDhiRegistry(registry.url)}
							<ShieldCheck class="w-4 h-4 mr-2 text-emerald-500" />
						{:else}
							<Server class="w-4 h-4 mr-2 text-muted-foreground" />
						{/if}
						{registry.name}
						{#if registry.hasCredentials}
							<Badge variant="outline" class="ml-2 text-xs">auth</Badge>
						{/if}
					</Select.Item>
				{/each}
			</Select.Content>
		</Select.Root>
		{#if !isDhiSelected}
			<div class="relative flex-1">
				<Search class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
				<Input
					type="text"
					placeholder={selectedRegistry ? m.registry_search_placeholder_named({ name: selectedRegistry.name }) : m.registry_search_placeholder()}
					bind:value={searchTerm}
					onkeydown={handleKeydown}
					class="pl-10"
				/>
			</div>
			<Button onclick={search} disabled={loading || browsing || !searchTerm.trim()}>
				{#if loading}
					<RefreshCw class="w-4 h-4 mr-1 animate-spin" />
				{:else}
					<Search class="w-4 h-4" />
				{/if}
				{m.registry_search()}
			</Button>
			{#if supportsBrowsing()}
				<Button variant="outline" onclick={() => browse()} disabled={loading || browsing}>
					{#if browsing}
						<RefreshCw class="w-4 h-4 mr-1 animate-spin" />
					{:else}
						<List class="w-4 h-4" />
					{/if}
					{m.registry_browse()}
				</Button>
			{/if}
		{/if}
		{#if isDhiSelected}
			<div class="relative w-64 shrink-0">
				<Search class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
				<Input type="text" placeholder={m.dhi_catalog_search_placeholder()} bind:value={dhiFilter} class="pl-10 h-8 text-sm" />
			</div>
			<MultiSelectFilter
				bind:value={dhiFacets}
				placeholder={m.dhi_facet_compliance_tier()}
				pluralLabel={m.dhi_facet_compliance_tier()}
				width="w-48"
				options={[
					{ value: 'fips', label: m.dhi_facet_fips(), icon: ShieldCheck, color: 'text-emerald-500' },
					{ value: 'stig', label: m.dhi_facet_stig(), icon: ShieldCheck, color: 'text-emerald-500' },
					{ value: 'els', label: m.dhi_facet_enterprise(), icon: BadgeCheck, color: 'text-indigo-500' }
				]}
			/>
			<Select.Root type="single" value={dhiCategory} onValueChange={(v) => (dhiCategory = v ?? '')}>
				<Select.Trigger size="sm" class="w-48 shrink-0 text-sm">
					<span class="truncate">{dhiCategory || m.dhi_facet_category()}</span>
				</Select.Trigger>
				<Select.Content align="start" class="max-h-96">
					<Select.Item value="" label={m.dhi_facet_category_all()}>{m.dhi_facet_category_all()}</Select.Item>
					{#each dhiCategories as cat (cat.slug)}
						{@const CatIcon = categoryIcon(cat.slug)}
						<Select.Item value={cat.name} label={cat.name}>
							<CatIcon class="w-4 h-4 mr-2 text-muted-foreground" />
							{cat.name}
						</Select.Item>
					{/each}
				</Select.Content>
			</Select.Root>
			<Badge variant="secondary" class="ml-auto shrink-0 text-xs tabular-nums whitespace-nowrap">{m.dhi_catalog_count({ count: dhiTotal })}</Badge>
			{#if dhiLoading}<RefreshCw class="w-4 h-4 animate-spin text-muted-foreground shrink-0" />{/if}
		{/if}
	</div>

	{#if isDhiSelected && selectedRegistry}
		<DhiCatalogBrowser
			registryId={selectedRegistry.id}
			hasCredentials={!!selectedRegistry.hasCredentials}
			onPull={openPullModal}
			onRun={openRunModal}
			onCopy={openCopyModal}
			canCopy={pushableRegistries.length > 0}
			bind:filter={dhiFilter}
			facets={dhiFacets}
			bind:category={dhiCategory}
			bind:total={dhiTotal}
			bind:loading={dhiLoading}
		/>
	{:else}

	<!-- Results -->
	{#if loading || browsing}
		<p class="text-muted-foreground text-sm">{browsing ? m.registry_loading_catalog() : m.registry_searching()}</p>
	{:else if errorMessage}
		<p class="text-red-600 dark:text-red-400 text-sm">{errorMessage}</p>
	{:else if searched && results.length === 0}
		<div class="text-sm">
			<p class="text-muted-foreground">
				{browseMode ? m.registry_no_images_in_registry() : m.registry_no_images_for_term({ term: searchTerm })}
			</p>
			{#if !browseMode && supportsBrowsing()}
				<p class="text-muted-foreground mt-2">
					{m.registry_search_tip_before()} <button class="text-primary underline" onclick={() => browse()}>{m.registry_search_tip_link()}</button> {m.registry_search_tip_after()}
				</p>
			{/if}
		</div>
	{:else if results.length > 0}
		<!-- Browse mode filter -->
		{#if browseMode}
			<div class="shrink-0 flex items-center gap-2 text-sm">
				<SearchInput bind:value={browseFilter} placeholder={m.registry_filter_placeholder()} class="h-8 text-xs" containerClass="flex-1 max-w-xs" />
				<span class="text-muted-foreground text-xs">
					{filteredResults.length === results.length
						? m.registry_images_count({ count: results.length })
						: m.registry_images_filtered_count({ filtered: filteredResults.length, count: results.length })}
				</span>
			</div>
		{/if}
		<div
			bind:this={scrollContainer}
			class="flex-1 min-h-0 rounded-lg overflow-auto"
		>
			<table class="w-full text-sm">
				<thead class="bg-muted sticky top-0 z-10">
					<tr class="border-b">
						<th class="text-left py-1.5 px-2 font-medium">{m.registry_col_name()}</th>
						{#if !browseMode}
							<th class="text-left py-1.5 px-2 font-medium">{m.registry_col_description()}</th>
							<th class="text-center py-1.5 px-2 font-medium w-16">{m.registry_col_stars()}</th>
							<th class="text-center py-1.5 px-2 font-medium w-20">{m.registry_col_type()}</th>
						{/if}
					</tr>
				</thead>
				<tbody>
					{#each filteredResults as result (result.name)}
						{@const isExpanded = !!expandedImages[result.name]}
						{@const expandState = expandedImages[result.name]}
						<!-- Main row -->
						<tr
							class="border-b border-muted hover:bg-muted/30 transition-colors cursor-pointer"
							onclick={() => toggleImageExpansion(result.name)}
						>
							<td class="py-1.5 px-2">
								<div class="flex items-center gap-1.5">
									{#if isExpanded}
										<ChevronDown class="w-3.5 h-3.5 text-muted-foreground shrink-0" />
									{:else}
										<ChevronRight class="w-3.5 h-3.5 text-muted-foreground shrink-0" />
									{/if}
									<code class="text-xs">{result.name}</code>
								</div>
							</td>
							{#if !browseMode}
								<td class="py-1.5 px-2">
									<span class="text-xs text-muted-foreground line-clamp-1" title={result.description}>
										{result.description || '-'}
									</span>
								</td>
								<td class="py-1.5 px-2 text-center">
									<div class="flex items-center justify-center gap-1">
										<Star class="w-3 h-3 text-yellow-500" />
										<span class="text-xs">{result.star_count.toLocaleString()}</span>
									</div>
								</td>
								<td class="py-1.5 px-2 text-center">
									{#if result.is_official}
										<span class={getTypeClasses('official')}>{m.registry_type_official()}</span>
									{:else if result.is_automated}
										<span class={getTypeClasses('automated')}>{m.registry_type_automated()}</span>
									{:else}
										<span class="text-muted-foreground text-xs">-</span>
									{/if}
								</td>
							{/if}
						</tr>
						<!-- Expanded tags row -->
						{#if isExpanded}
							<tr class="border-b border-muted bg-muted/20">
								<td colspan={browseMode ? 1 : 4} class="py-2 px-2 pl-8">
									{#if expandState?.loading}
										<div class="flex items-center gap-2 text-xs text-muted-foreground py-2">
											<Loader2 class="w-3.5 h-3.5 animate-spin" />
											<span>{m.registry_loading_tags()}</span>
										</div>
									{:else if expandState?.error}
										<div class="text-xs text-red-500 py-2">
											{expandState.error}
										</div>
									{:else if expandState?.tags && expandState.tags.length > 0}
										<div class="max-h-64 overflow-y-auto overscroll-contain" onwheel={(e) => handleTagsWheel(e, result.name)}>
											<table class="text-xs">
												<thead class="text-muted-foreground sticky top-0 bg-background z-10">
													<tr>
														<th class="text-left py-1 px-2 pr-4 font-medium">{m.registry_col_tag()}</th>
														<th class="text-left py-1 px-2 pr-4 font-medium">{m.registry_col_size()}</th>
														<th class="text-left py-1 px-2 pr-4 font-medium">{m.registry_col_modified()}</th>
														<th class="text-left py-1 px-2 font-medium">{m.registry_col_actions()}</th>
													</tr>
												</thead>
												<tbody>
													{#each expandState.tags as tag}
														<tr class="hover:bg-muted/30 transition-colors">
															<td class="py-1 px-2 pr-4">
																<div class="flex items-center gap-1.5">
																	<Tag class="w-3 h-3 text-muted-foreground shrink-0" />
																	<code class="font-medium">{tag.name}</code>
																</div>
															</td>
															<td class="py-1 px-2 pr-4 text-muted-foreground whitespace-nowrap">
																{@render enrichCell(tag, formatRegistryBytes(tag.size), tag.size != null)}
															</td>
															<td class="py-1 px-2 pr-4 text-muted-foreground whitespace-nowrap">
																{@render enrichCell(tag, formatDate(tag.lastUpdated), tag.lastUpdated != null)}
															</td>
															<td class="py-1 px-2">
																<div class="flex items-center gap-1">
																	<button
																		onclick={() => openPullModal(result.name, tag.name)}
																		title={envHasScanning ? m.registry_pull_scan_tag_title() : m.registry_pull_tag_title()}
																		class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-muted transition-colors whitespace-nowrap"
																	>
																		<Download class="w-3 h-3 text-muted-foreground" />
																		<span class="text-muted-foreground">{envHasScanning ? m.registry_pull_scan() : m.registry_pull()}</span>
																	</button>
																	<button
																		onclick={() => openRunModal(result.name, tag.name)}
																		title={m.registry_run_container_title()}
																		class="p-1 rounded hover:bg-muted transition-colors"
																	>
																		<Play class="w-3 h-3 text-muted-foreground hover:text-foreground" />
																	</button>
																	{#if pushableRegistries.length > 0}
																		<button
																			onclick={() => openCopyModal(result.name, tag.name)}
																			title={m.registry_copy_to_other_title()}
																			class="p-1 rounded hover:bg-muted transition-colors"
																		>
																			<Copy class="w-3 h-3 text-muted-foreground hover:text-foreground" />
																		</button>
																	{/if}
																	{#if supportsBrowsing()}
																		{@const deleteKey = `${result.name}:${tag.name}`}
																		<ConfirmPopover
																			localized
																			action={m.confirm_action_delete()}
																			itemType={m.registry_item_tag()}
																			itemName={tag.name}
																			title={m.registry_delete_tag_title()}
																			confirmText={m.registry_delete_confirm()}
																			open={confirmDeleteKey === deleteKey}
																			onConfirm={() => deleteTag(result.name, tag.name)}
																			onOpenChange={(open) => confirmDeleteKey = open ? deleteKey : null}
																		>
																			<button
																				title={m.registry_delete_tag_button_title()}
																				class="p-1 rounded hover:bg-red-100 dark:hover:bg-red-900/30 transition-colors"
																				disabled={deleting}
																			>
																				<Trash2 class="w-3 h-3 text-muted-foreground hover:text-red-600 dark:hover:text-red-400" />
																			</button>
																		</ConfirmPopover>
																	{/if}
																</div>
															</td>
														</tr>
													{/each}
												</tbody>
											</table>
											<!-- Loading more indicator -->
											{#if expandState.loadingMore}
												<div class="flex items-center justify-center py-2 text-xs text-muted-foreground">
													<Loader2 class="w-3 h-3 animate-spin mr-2" />
													{m.registry_loading_more()}
												</div>
											{/if}
										</div>
										<!-- Tags count -->
										{#if expandState.total > 0}
											<div class="text-xs text-muted-foreground pt-1">
												{m.registry_tags_loaded({ loaded: expandState.tags.length, count: expandState.total })}
											</div>
										{/if}
									{:else}
										<div class="text-xs text-muted-foreground py-2">
											{m.registry_no_tags()}
										</div>
									{/if}
								</td>
							</tr>
						{/if}
					{/each}
				</tbody>
			</table>
		</div>
		<!-- Load More button for pagination (outside scroll container so always visible) -->
		{#if browseMode && hasMoreResults}
			<div class="shrink-0 flex justify-center py-3 border-t border-muted">
				<Button
					variant="outline"
					size="sm"
					onclick={() => browse(true)}
					disabled={loadingMore}
				>
					{#if loadingMore}
						<Loader2 class="w-4 h-4 mr-2 animate-spin" />
						{m.registry_loading()}
					{:else}
						{m.registry_load_more_images()}
					{/if}
				</Button>
			</div>
		{/if}
	{:else}
		<div class="text-center py-12 text-muted-foreground">
			<Download class="w-12 h-12 mx-auto mb-4 opacity-50" />
			<p class="text-sm">
				{#if supportsBrowsing()}
					{selectedRegistry?.name ? m.registry_empty_search_browse_named({ name: selectedRegistry.name }) : m.registry_empty_search_browse()}
				{:else}
					{selectedRegistry?.name ? m.registry_empty_search_named({ name: selectedRegistry.name }) : m.registry_empty_search()}
				{/if}
			</p>
		</div>
	{/if}
	{/if}
</div>

<!-- Copy to Registry Modal -->
<CopyToRegistryModal
	bind:open={showCopyModal}
	imageName={copyImageName}
	initialTag={copyImageTag}
	registries={registries}
	sourceRegistryId={selectedRegistryId}
/>

<!-- Create Container Modal -->
<CreateContainerModal bind:open={showRunModal} prefilledImage={runImageName} autoPull={true} />

<!-- Pull/Scan Modal -->
<ImagePullModal
	bind:open={showPullModal}
	imageName={pullImageName}
	envId={$currentEnvironment?.id}
	envHasScanning={envHasScanning}
	showDeleteButton={true}
/>
