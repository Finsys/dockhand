<svelte:head>
	<title>{m.nav_images()} - Dockhand</title>
</svelte:head>

<script module lang="ts">
	import { createViewCache } from '$lib/utils/view-cache';
	// Last rows shown, kept across visits so the list renders at once (see view-cache.ts).
	const viewCache = createViewCache<{ rows: unknown[]; failed: { envId: number; envName: string; error: string }[] }>();
</script>

<script lang="ts">
	import { base } from '$app/paths';
	import { onMount, onDestroy } from 'svelte';
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import * as Tabs from '$lib/components/ui/tabs';
	import VulnerabilitiesTab from './VulnerabilitiesTab.svelte';
	import VulnerabilityScanModal from './VulnerabilityScanModal.svelte';
	import type { Finding as VulnFinding, VulnerabilitySummary as VulnSummary, SortField as VulnSortField } from '$lib/utils/vulnerability';
	import { EMPTY_SUMMARY } from '$lib/utils/vulnerability';
	import { createWindowedList } from '$lib/utils/windowed-list.svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { SearchInput } from '$lib/components/ui/search-input';
	import { Label } from '$lib/components/ui/label';
	import * as Dialog from '$lib/components/ui/dialog';
	import * as Select from '$lib/components/ui/select';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import { Trash2, Upload, RefreshCw, Play, Layers, Server, ShieldCheck, ShieldAlert, ShieldX, Shield, ShieldQuestion, CheckSquare, SquareMinus, Square, Tag, Check, XCircle, Icon, AlertTriangle, X, Images, Copy, Download, ChevronRight, ChevronDown, Loader2, ArrowUp, ArrowDown, ArrowUpDown, CircleDashed, CircleDot, Circle, Filter, FileJson, FileSpreadsheet, ShieldPlus } from 'lucide-svelte';
	import { broom, whale } from '@lucide/lab';
	import { formatBytes } from '$lib/utils/format';
	import { prunedImageCount } from '$lib/utils/pruned-image-count';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { buildPinnedRef, shortDigest } from '$lib/utils/pinned-ref';
	import ConfirmPopover from '$lib/components/ConfirmPopover.svelte';
	import BatchOperationModal from '$lib/components/BatchOperationModal.svelte';
	import ImageHistoryModal from './ImageHistoryModal.svelte';
	import ImageScanModal from './ImageScanModal.svelte';
	import PushToRegistryModal from './PushToRegistryModal.svelte';
	import PruneBuildCachePopover from './PruneBuildCachePopover.svelte';
	import ImagePullModal from '$lib/components/ImagePullModal.svelte';
	import EnvironmentIcon from '$lib/components/EnvironmentIcon.svelte';
	import DhiStatusBadge from '$lib/components/DhiStatusBadge.svelte';
	import { dhiInfo as readDhiInfo, worstDhiStatus, pickDhiInfoForStatus, matchesDhiFilter, type DhiInfo, type DhiStatus, type DhiFilter } from '$lib/utils/dhi-core';
	import type { ImageInfo } from '$lib/types';
	import { batchItemKey, type BatchItem } from '$lib/utils/batch-groups-core';
	import { currentEnvironment, environments, appendEnvParam, clearStaleEnvironment } from '$lib/stores/environment';
	import { environmentScope, environmentsInScope } from '$lib/stores/environment-scope';
	// The environments store's first-fetch flag, so the no-environment empty state
	// never flashes before the environment list has loaded.
	const environmentsLoaded = environments.loaded;
	import { fetchScopedResource } from '$lib/stores/scoped-fetch';
	import { singleFlight, progressiveRows, replaceEnvRows, createEnvFetchGuard } from '$lib/utils/scoped-fetch-core';
	import { viewScopeKey } from '$lib/utils/view-cache';
	import { rowKeyOf, envOfRow } from '$lib/utils/scoped-row-core';
	import CreateContainerModal from '../containers/CreateContainerModal.svelte';
	import { onDockerEvent, onScopedDockerEvents, isImageListChange } from '$lib/stores/events';
	import { canAccess } from '$lib/stores/auth';
	import { formatDate, formatCalendarDate, appSettings } from '$lib/stores/settings';
	import { readJobResponse } from '$lib/utils/sse-fetch';
	import { EmptyState, NoEnvironment } from '$lib/components/ui/empty-state';
	import TabbedPageHeader from '$lib/components/TabbedPageHeader.svelte';
	import MultiSelectFilter from '$lib/components/MultiSelectFilter.svelte';
	import { DataGrid } from '$lib/components/data-grid';
	import type { DataGridSortState } from '$lib/components/data-grid/types';
	import { m } from '$lib/paraglide/messages.js';
	import { splitAtName } from '$lib/i18n/split';

	let { data } = $props();

	type SortField = 'name' | 'size' | 'created' | 'tags' | 'environment';
	type SortDirection = 'asc' | 'desc';

	interface Registry {
		id: number;
		name: string;
		url: string;
		hasCredentials: boolean;
		is_default: boolean;
	}

	interface GroupedImage {
		repoName: string;
		/** Set in the multi-environment view: the environment this group's images live in. */
		envId?: number;
		envName?: string;
		/** The grid/selection key: repoName in the single view, env-qualified in the multi view. */
		rowKey?: string;
		tags: Array<{
			tag: string;
			fullRef: string;
			imageId: string;
			/** `repo:tag@sha256:...` for the "copy pinned reference" action, or null if the image has no digest. */
			pinnedRef: string | null;
			/** Shortened `sha256:...` shown next to the tag, or null. */
			digestShort: string | null;
			size: number;
			created: number;
			containers: number;
			/** Docker Hardened Image status for this tag's image, and the info behind it. */
			dhiStatus: DhiStatus;
			dhiInfo: DhiInfo | null;
		}>;
		totalSize: number;
		latestCreated: number;
		/** Selection keys of the group's images: the image id, env-qualified in the multi view. */
		imageIds: Set<string>;
		containers: number;
		/** Docker Hardened Image info per contributing image (null when not hardened), used to
		 * derive the row's worst status + the badge tooltip. */
		dhiInfos: Array<DhiInfo | null>;
		/** The worst DHI status across the group's tags (finalized after the group is built). */
		dhiStatus: DhiStatus;
		/** The DHI info backing dhiStatus (the most serious tag), for the badge tooltip. */
		dhiInfo: DhiInfo | null;
	}

	// Check if a registry is Docker Hub
	function isDockerHub(registry: Registry): boolean {
		const url = registry.url.toLowerCase();
		return url.includes('docker.io') ||
			   url.includes('hub.docker.com') ||
			   url.includes('registry.hub.docker.com');
	}

	// Several environments ticked in the selector show together. Every image row then
	// carries its own envId; groups and per-row actions go to that environment.
	const multi = $derived($environmentScope.length >= 2);
	type ImageRow = ImageInfo & { envId?: number; envName?: string };
	/** Selection key: the same image id on two environments must stay two selections. */
	const imgKey = (img: ImageRow) => batchItemKey({ id: img.id, envId: multi ? img.envId : undefined });

	const cachedView = viewCache.get(viewScopeKey($environmentScope, $currentEnvironment?.id));
	let images = $state<ImageRow[]>((cachedView?.rows as ImageRow[]) ?? []);
	let loading = $state(!cachedView);
	let envId = $state<number | null>(null);
	// The `env` query value for the vulnerability endpoints: the scoped list in the multi
	// view (so counts/findings/scan-all span every ticked env), the single env otherwise.
	const vulnEnvParam = $derived(multi ? $environmentScope.join(',') : (envId !== null ? String(envId) : null));
	const vulnHasEnv = $derived(vulnEnvParam !== null && vulnEnvParam !== '');
	let scopeFailed = $state<{ envId: number; envName: string; error: string }[]>(cachedView?.failed ?? []);
	// The environment the open modal / running action acts in (the group's env in multi).
	let actionEnvId = $state<number | null>(null);

	/** The group's key: repoName in the single view, env-qualified in the multi view. */
	function groupKey(g: GroupedImage): string {
		return multi ? (g.rowKey ?? rowKeyOf(true, g.envId, g.repoName)) : g.repoName;
	}
	/** The environment a group's images live in: its own in the multi view (never a fallback), the page's otherwise. */
	function envOfGroup(g: GroupedImage): number | null {
		return envOfRow(g, multi ? null : envId);
	}
	/** The group's environment NAME, resolved live so it is never a bare id mid-load. */
	function envLabelGroup(g: GroupedImage): string {
		const id = g.envId;
		return (id != null ? $environments.find((e) => e.id === id)?.name : undefined) ?? g.envName ?? '';
	}
	/** The export-spinner marker for a tag, env-qualified in the multi view. */
	function exportMarkerFor(g: GroupedImage, fullRef: string): string {
		return rowKeyOf(multi, envOfGroup(g), fullRef);
	}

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
					if (!isImageListChange(event)) return;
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
					if (envId && isImageListChange(event)) fetchImages();
				});
		return () => {
			stop();
			if (eventRefreshTimer) clearTimeout(eventRefreshTimer);
		};
	});

	// Registry state
	let registries = $state<Registry[]>([]);

	// Push modal state
	let showPushModal = $state(false);
	let pushingImage = $state<{ id: string; tag: string } | null>(null);

	// Pull modal state
	let showPullModal = $state(false);

	// Load-from-tar state
	let loadFileInput = $state<HTMLInputElement | null>(null);
	let loadingImage = $state(false);

	async function handleLoadTar(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = ''; // reset so re-selecting the same file fires change again
		if (!file) return;

		loadingImage = true;
		const t = toast.loading(m.images_list_toast_loading_file({ name: file.name }));
		try {
			// Stream the file body straight to the endpoint (no in-memory copy).
			const response = await fetch(appendEnvParam('/api/images/load', envId), {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-tar' },
				body: file
			});
			const data = await response.json();
			if (data?.success) {
				toast.success(data.loaded || m.images_list_toast_loaded_from_file({ name: file.name }), { id: t });
				await fetchImages();
			} else {
				toast.error(data?.error || m.images_list_toast_load_failed(), { id: t });
			}
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.images_list_toast_load_failed(), { id: t });
		} finally {
			loadingImage = false;
		}
	}

	// Run modal state
	let showRunModal = $state(false);
	let prefilledImage = $state('');

	// History modal state
	let showHistoryModal = $state(false);
	let historyImageId = $state('');
	let historyImageName = $state('');
	let historyDhi = $state<DhiInfo | null>(null);

	// Scan modal state
	let showScanModal = $state(false);
	let scanImageName = $state('');

	// Scanner settings (loaded per-environment)
	let scannerEnabled = $state(false);

	// Vulnerability findings use a server-fetched sliding window (createWindowedList)
	// so the browser only ever holds ~windowSize rows regardless of env size.
	let vulnSummary = $state<VulnSummary>({ ...EMPTY_SUMMARY });
	let vulnFetched = $state(false); // has the tab been opened + first window fetched
	let showVulnScanModal = $state(false);

	const vulnList = createWindowedList<VulnFinding>({
		windowSize: 400,
		onError: (e) => console.error('Failed to load vulnerabilities:', e),
		fetchPage: async (offset, limit, signal) => {
			// Mark the tab as "opened" up front so a failed load doesn't leave the
			// lazy-load effect re-firing in a tight retry loop (it gates on !vulnFetched).
			vulnFetched = true;
			const res = await fetch(`/api/vulnerabilities?${vulnQueryParams(offset, limit)}`, { signal });
			if (!res.ok) throw new Error(`Failed to load vulnerabilities (${res.status})`);
			const data = await res.json();
			// The paged response carries a filtered summary — update the header pills so
			// the severity counts + total reflect the active filters, not the env total.
			if (data.summary) vulnSummary = data.summary;
			return { items: data.findings ?? [], total: data.total ?? 0 };
		}
	});

	// Vulnerabilities toolbar state (owned here so it renders in the header row).
	let vulnSearch = $state('');
	let vulnSeverityFilter = $state<string[]>([]);
	let vulnImageFilter = $state<string[]>([]);
	let vulnContainerFilter = $state<string[]>([]);
	let vulnStackFilter = $state<string[]>([]);
	// Server-driven sort (grid header clicks bubble up and refetch from offset 0).
	let vulnSort = $state<VulnSortField>('severity');
	let vulnDir = $state<'asc' | 'desc'>('asc');

	// Header badge total (from the meta endpoint), shown even from the Images tab.
	let vulnBadgeTotal = $state<number | null>(null);

	// Filter-dropdown options come from the meta endpoint (distinct across the full set).
	let vulnImageOptions = $state<{ value: string; label: string }[]>([]);
	let vulnContainerOptions = $state<{ value: string; label: string }[]>([]);
	let vulnStackOptions = $state<{ value: string; label: string }[]>([]);

	// Header counter: visible row range (from the grid) over the filtered total.
	let vulnVisibleStart = $state(1);
	let vulnVisibleEnd = $state(0);
	function handleVulnRange(start: number, end: number) {
		vulnVisibleStart = start;
		vulnVisibleEnd = end;
	}

	const toOpts = (vals: string[]) => vals.map((v) => ({ value: v, label: v }));

	// Meta (total + filter options) — fetched on env change without pulling findings,
	// so the Images page stays light for users who never open the Vulnerabilities tab.
	async function fetchVulnMeta() {
		if (!vulnHasEnv) {
			vulnBadgeTotal = null;
			return;
		}
		try {
			const res = await fetch(`/api/vulnerabilities/count?env=${encodeURIComponent(vulnEnvParam!)}`);
			if (res.ok) {
				const data = await res.json();
				vulnBadgeTotal = data.total ?? 0;
				vulnSummary = data.summary ?? vulnSummary;
				vulnImageOptions = toOpts(data.options?.images ?? []);
				vulnContainerOptions = toOpts(data.options?.containers ?? []);
				vulnStackOptions = toOpts(data.options?.stacks ?? []);
			}
		} catch (e) {
			console.error('Failed to load vulnerability meta:', e);
		}
	}

	// Single source of the env + filter + sort params. Both the paged grid fetch
	// and the export URL build on this, so a new filter can't be added to one and
	// silently dropped from the other (export would export a different set).
	function vulnFilterParams(): URLSearchParams {
		const p = new URLSearchParams();
		if (vulnEnvParam) p.set('env', vulnEnvParam);
		p.set('sort', vulnSort);
		p.set('dir', vulnDir);
		if (vulnSearch.trim()) p.set('q', vulnSearch.trim());
		if (vulnSeverityFilter.length) p.set('severity', vulnSeverityFilter.join(','));
		if (vulnImageFilter.length) p.set('image', vulnImageFilter.join(','));
		if (vulnContainerFilter.length) p.set('container', vulnContainerFilter.join(','));
		if (vulnStackFilter.length) p.set('stack', vulnStackFilter.join(','));
		return p;
	}

	function vulnQueryParams(offset: number, limit: number): URLSearchParams {
		const p = vulnFilterParams();
		p.set('limit', String(limit));
		p.set('offset', String(offset));
		return p;
	}

	// Reset to the first window (env/filter/sort change). The windowed list owns
	// the window offset, abort/generation guarding, and centering on scroll.
	function fetchVulnerabilities() {
		// Drop the old visible range so a filter/env change that yields fewer (or
		// zero) rows doesn't briefly show a stale "380-400 of 0" until the grid
		// re-emits. The grid only re-emits when it has rows, so an empty result
		// would otherwise keep the last non-zero range.
		vulnVisibleStart = 1;
		vulnVisibleEnd = 0;
		if (!vulnHasEnv) { vulnList.clear(); vulnFetched = false; return; }
		vulnList.reset();
	}

	// Refresh meta + findings — used by the Refresh button and after a scan completes.
	function refreshVulnerabilities() {
		fetchVulnMeta();
		fetchVulnerabilities();
	}

	// Build an export URL that mirrors the active view (same filters/sort as the
	// grid), then trigger a download. Shares vulnFilterParams() with the grid fetch.
	function exportVulnerabilities(format: 'json' | 'csv' | 'sarif') {
		const params = vulnFilterParams();
		params.set('format', format);
		window.location.href = `${base}/api/vulnerabilities/export?${params.toString()}`;
	}

	const vulnSeverityOptions = [
		{ value: 'critical', label: m.scanner_severity_critical(), color: 'text-red-500', icon: ShieldAlert },
		{ value: 'high', label: m.scanner_severity_high(), color: 'text-orange-500', icon: ShieldAlert },
		{ value: 'medium', label: m.scanner_severity_medium(), color: 'text-yellow-600', icon: Shield },
		{ value: 'low', label: m.scanner_severity_low(), color: 'text-blue-500', icon: Shield },
		{ value: 'negligible', label: m.images_list_severity_negligible(), color: 'text-gray-500', icon: ShieldCheck },
		{ value: 'unknown', label: m.images_list_severity_unknown(), color: 'text-gray-500', icon: ShieldQuestion }
	];

	// Tab state (persisted in the URL: /images?tab=vulnerabilities)
	let activeTab = $derived($page.url.searchParams.get('tab') || 'images');
	function handleTabChange(tab: string) {
		goto(`${base}/images?tab=${tab}`, { replaceState: true, noScroll: true });
	}

	// Vulnerabilities header count: on the vuln tab with rows visible → "X-Y of N";
	// otherwise the plain badge total (from the cheap count endpoint).
	const showVulnRange = $derived(activeTab === 'vulnerabilities' && vulnFetched && vulnVisibleEnd > 0);
	const vulnCount = $derived(
		showVulnRange ? `${vulnVisibleStart}-${vulnVisibleEnd}` : (vulnBadgeTotal ?? undefined)
	);
	const vulnCountTotal = $derived(showVulnRange ? vulnList.total : undefined);

	// Search and sort state
	let searchQuery = $state('');
	let sortField = $state<SortField>('created');
	let sortDirection = $state<SortDirection>('desc');

	// Filter state
	type UsageFilter = 'all' | 'in-use' | 'unused' | 'some-unused';
	let usageFilter = $state<UsageFilter>('all');

	// Docker Hardened Image filter: 'all' plus the four DHI states (a row matches by its
	// worst-across-tags status).
	let dhiFilter = $state<DhiFilter>('all');

	// Expanded rows state
	let expandedRepos = $state<Set<string>>(new Set());

	// Confirmation popover state
	let confirmDeleteId = $state<string | null>(null);

	// Delete error state
	let deleteError = $state<{ id: string; message: string } | null>(null);

	// Timeout tracking for cleanup
	let pendingTimeouts: ReturnType<typeof setTimeout>[] = [];

	// Tag modal state
	let showTagModal = $state(false);
	let tagImageId = $state('');
	let tagImageCurrentName = $state('');
	let tagNewRepo = $state('');
	let tagNewTag = $state('latest');
	let tagging = $state(false);

	// Prune state
	let confirmPrune = $state(false);
	let pruneStatus = $state<'idle' | 'pruning' | 'success' | 'error'>('idle');
	let confirmPruneUnused = $state(false);
	let pruneUnusedStatus = $state<'idle' | 'pruning' | 'success' | 'error'>('idle');

	// Multi-select state
	let selectedImages = $state<Set<string>>(new Set());
	// A selection belongs to the environments it was made in: the same names and ids
	// exist on other hosts, so a switch must not carry it over.
	const selectionEnvKey = $derived(multi ? $environmentScope.join(',') : String($currentEnvironment?.id ?? ''));
	let selectionEnvKeySeen = '';
	$effect(() => {
		if (selectionEnvKey !== selectionEnvKeySeen) {
			selectionEnvKeySeen = selectionEnvKey;
			selectedImages = new Set();
		}
	});

	// Batch operation modal state
	let showBatchOpModal = $state(false);
	let batchOpTitle = $state('');
	let batchOpOperation = $state('');
	let batchOpItems = $state<BatchItem[]>([]);
	let batchOpTotalSize = $state<number | undefined>(undefined);

	// Copy ID state
	let copiedId = $state<string | null>(null);
	let copyIdFailed = $state(false);

	// The feedback is keyed by the row (env + value): the same image shows on two hosts.
	async function copyImageId(imageId: string, rowKey: string) {
		const ok = await copyToClipboard(imageId);
		if (ok) {
			copiedId = rowKey;
			pendingTimeouts.push(setTimeout(() => copiedId = null, 2000));
		} else {
			copyIdFailed = true;
			pendingTimeouts.push(setTimeout(() => copyIdFailed = false, 2000));
		}
	}

	// Copy digest-pinned reference (repo:tag@sha256:...).
	let copiedPinned = $state<string | null>(null);
	async function copyPinnedRef(pinnedRef: string, rowKey: string) {
		const ok = await copyToClipboard(pinnedRef);
		if (ok) {
			copiedPinned = rowKey;
			pendingTimeouts.push(setTimeout(() => copiedPinned = null, 2000));
		}
	}

	// Export state
	let exportingId = $state<string | null>(null);

	// Addressed by image id, not by name: an encoded slash in "repo/image" is decoded
	// before the route is matched, so a name splits into two path segments and nothing
	// matches. The id has no slash, and the endpoint names the download from its inspect.
	async function exportImage(imageRef: string, imageId: string, imageName: string, env: number | null = multi ? null : envId) {
		const marker = rowKeyOf(multi, env, imageRef);
		exportingId = marker;
		try {
			const compress = $appSettings.downloadFormat === 'tar.gz';
			const url = appendEnvParam(
				`/api/images/${encodeURIComponent(imageId)}/export?compress=${compress}&tag=${encodeURIComponent(imageName)}`,
				env
			);

			const link = document.createElement('a');
			link.href = url;
			link.download = '';
			document.body.appendChild(link);
			link.click();
			document.body.removeChild(link);

			toast.success(m.images_list_toast_exporting({ name: imageName }));
		} catch (err) {
			console.error('Failed to export image:', err);
			toast.error(m.images_list_toast_export_failed({ name: imageName }));
		} finally {
			pendingTimeouts.push(setTimeout(() => {
				if (exportingId === marker) exportingId = null;
			}, 2000));
		}
	}

	// Group images by repository name
	const groupedImages = $derived.by(() => {
		const groups = new Map<string, GroupedImage>();
		// In the multi view, the same repo name on two hosts must stay two rows, so the
		// group key (and each group's identity) is qualified by the image's environment.
		const keyFor = (image: ImageRow, repoName: string) =>
			multi ? `${image.envId}\u001f${repoName}` : repoName;
		const newGroup = (image: ImageRow, repoName: string, key: string): GroupedImage => ({
			repoName,
			envId: image.envId,
			envName: image.envName,
			rowKey: multi ? key : undefined,
			tags: [],
			totalSize: 0,
			latestCreated: 0,
			imageIds: new Set(),
			containers: 0,
			dhiInfos: [],
			dhiStatus: 'not_hardened',
			dhiInfo: null
		});

		for (const image of images) {
			// DHI status for this image, computed once and shared by the group + every tag it owns.
			const imgDhi = readDhiInfo(image.labels, new Date());
			const imgDhiStatus = worstDhiStatus([imgDhi]);
			if (image.tags.length === 0) {
				// Handle untagged images - try to extract repo name from RepoDigests
				let repoName = '<none>';
				if (image.repoDigests && image.repoDigests.length > 0) {
					// RepoDigests format: "nginx@sha256:abc123" or "registry.example.com/myapp@sha256:abc123"
					const digest = image.repoDigests[0];
					const atIndex = digest.indexOf('@');
					if (atIndex > 0) {
						repoName = digest.slice(0, atIndex);
					}
				}

				const key = keyFor(image, repoName);
				if (!groups.has(key)) {
					groups.set(key, newGroup(image, repoName, key));
				}
				const group = groups.get(key)!;
				group.tags.push({
					tag: repoName === '<none>' ? image.id.slice(7, 19) : '<none>',
					fullRef: image.id,
					imageId: image.id,
					pinnedRef: buildPinnedRef(repoName, image.repoDigests),
					digestShort: shortDigest(repoName, image.repoDigests),
					size: image.size,
					created: image.created,
					containers: image.containers,
					dhiStatus: imgDhiStatus,
					dhiInfo: imgDhi
				});
				group.totalSize = Math.max(group.totalSize, image.size);
				group.latestCreated = Math.max(group.latestCreated, image.created);
				group.dhiInfos.push(imgDhi);
				group.imageIds.add(imgKey(image));
				group.containers += image.containers;
			} else {
				for (const fullTag of image.tags) {
					const colonIndex = fullTag.lastIndexOf(':');
					const repoName = colonIndex > 0 ? fullTag.slice(0, colonIndex) : fullTag;
					const tagPart = colonIndex > 0 ? fullTag.slice(colonIndex + 1) : 'latest';

					const key = keyFor(image, repoName);
					if (!groups.has(key)) {
						groups.set(key, newGroup(image, repoName, key));
					}

					const group = groups.get(key)!;
					// Avoid duplicate tags
					if (!group.tags.some(t => t.fullRef === fullTag)) {
						group.tags.push({
							tag: tagPart,
							fullRef: fullTag,
							imageId: image.id,
							pinnedRef: buildPinnedRef(fullTag, image.repoDigests),
							digestShort: shortDigest(fullTag, image.repoDigests),
							size: image.size,
							created: image.created,
							containers: image.containers,
							dhiStatus: imgDhiStatus,
							dhiInfo: imgDhi
						});
					}
					group.totalSize = Math.max(group.totalSize, image.size);
					group.latestCreated = Math.max(group.latestCreated, image.created);
					// Only add containers count + DHI info once per unique image ID
					if (!group.imageIds.has(imgKey(image))) {
						group.containers += image.containers;
						group.dhiInfos.push(imgDhi);
					}
					group.imageIds.add(imgKey(image));
				}
			}
		}

		// Sort tags within each group by created date (newest first), with tag name as tiebreaker
		for (const group of groups.values()) {
			group.tags.sort((a, b) => {
				const cmp = b.created - a.created;
				return cmp !== 0 ? cmp : a.tag.localeCompare(b.tag);
			});
			// Finalize the row's DHI status: the worst across its tags, and the info backing it.
			group.dhiStatus = worstDhiStatus(group.dhiInfos);
			group.dhiInfo = pickDhiInfoForStatus(group.dhiInfos, group.dhiStatus);
		}

		return Array.from(groups.values());
	});

	// Filtered and sorted groups
	const sortedGroups = $derived.by(() => {
		const query = searchQuery.toLowerCase().trim();

		let filtered = groupedImages;

		// Apply usage filter
		if (usageFilter !== 'all') {
			filtered = filtered.filter(group => {
				if (usageFilter === 'in-use') {
					return group.containers > 0;
				}
				if (usageFilter === 'some-unused') {
					// Only images that have BOTH used and unused tags
					return group.containers > 0 && group.tags.some(t => t.containers === 0);
				}
				// 'unused' includes fully unused AND images with some unused tags
				const fullyUnused = group.containers === 0;
				const someUnused = group.tags.length > 1 && group.tags.some(t => t.containers === 0);
				return fullyUnused || someUnused;
			});
		}

		// Apply Docker Hardened Image filter (by the row's worst-across-tags status).
		if (dhiFilter !== 'all') {
			filtered = filtered.filter(group => matchesDhiFilter(group.dhiStatus, dhiFilter));
		}

		// Apply search filter
		if (query) {
			filtered = filtered.filter(group => {
				if (group.repoName.toLowerCase().includes(query)) return true;
				if (group.tags.some(t => t.tag.toLowerCase().includes(query))) return true;
				if (group.tags.some(t => t.imageId.toLowerCase().includes(query))) return true;
				return false;
			});
		}

		return [...filtered].sort((a, b) => {
			let cmp = 0;
			switch (sortField) {
				case 'name':
					cmp = a.repoName.localeCompare(b.repoName);
					break;
				case 'size':
					cmp = a.totalSize - b.totalSize;
					break;
				case 'created':
					cmp = a.latestCreated - b.latestCreated;
					break;
				case 'tags':
					cmp = a.tags.length - b.tags.length;
					break;
				case 'environment':
					cmp = (a.envName ?? '').localeCompare(b.envName ?? '');
					break;
			}
			// Secondary sort by name for stability when primary values are equal
			if (cmp === 0 && sortField !== 'name') {
				cmp = a.repoName.localeCompare(b.repoName);
			}
			return sortDirection === 'asc' ? cmp : -cmp;
		});
	});

	// Get all unique image IDs in current filter
	const allFilteredImageIds = $derived(
		new Set(sortedGroups.flatMap(g => Array.from(g.imageIds)))
	);

	// Check if all filtered images are selected
	const allFilteredSelected = $derived(
		allFilteredImageIds.size > 0 && Array.from(allFilteredImageIds).every(id => selectedImages.has(id))
	);

	const someFilteredSelected = $derived(
		Array.from(allFilteredImageIds).some(id => selectedImages.has(id)) && !allFilteredSelected
	);

	const selectedInFilter = $derived(
		images.filter(img => selectedImages.has(imgKey(img)) && allFilteredImageIds.has(imgKey(img)))
	);

	function toggleSelectAll() {
		if (allFilteredSelected) {
			allFilteredImageIds.forEach(id => selectedImages.delete(id));
		} else {
			allFilteredImageIds.forEach(id => selectedImages.add(id));
		}
		selectedImages = new Set(selectedImages);
	}

	function selectNone() {
		selectedImages = new Set();
	}

	function toggleImageSelection(imageId: string) {
		if (selectedImages.has(imageId)) {
			selectedImages.delete(imageId);
		} else {
			selectedImages.add(imageId);
		}
		selectedImages = new Set(selectedImages);
	}

	function toggleRepo(repoName: string) {
		if (expandedRepos.has(repoName)) {
			expandedRepos.delete(repoName);
		} else {
			expandedRepos.add(repoName);
		}
		expandedRepos = new Set(expandedRepos);
	}

	// Filter registries to exclude Docker Hub
	const pushableRegistries = $derived(registries.filter(r => {
		const url = r.url.toLowerCase();
		return !url.includes('docker.io') &&
			   !url.includes('hub.docker.com') &&
			   !url.includes('registry.hub.docker.com');
	}));

	const imagesGuard = createEnvFetchGuard();

	async function fetchImages() {
		if (multi) return fetchScopedImagesOnce();
		const cacheKey = viewScopeKey([], envId);
		// A slow load for env A must not repaint the list after a switch to env B.
		const token = imagesGuard.begin(envId);
		// The same env already loading: it finishes, then loads once more (see the guard).
		if (!token) return;
		// Only show loading skeleton on initial load
		const isInitialLoad = images.length === 0;
		if (isInitialLoad) loading = true;
		try {
			const url = appendEnvParam('/api/images', envId);
			const response = await fetch(url, { signal: token.signal });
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
			if (multi || imagesGuard.isStale(token)) return;
			images = data;
			scopeFailed = [];
			viewCache.set(cacheKey, { rows: data, failed: [] });
		} catch (error) {
			if (error instanceof DOMException && error.name === 'AbortError') return;
			console.error('Failed to fetch images:', error);
			toast.error(m.images_list_toast_load_images_failed());
		} finally {
			if (isInitialLoad && !imagesGuard.isStale(token)) loading = false;
			if (imagesGuard.end(token)) void fetchImages();
		}
	}

	// Fetch images for every environment in scope and show them together. Each raw image
	// row is tagged with its environment (the grouping then keys by env + repo name).
	// Docker events and scope changes can fire faster than a whole scope loads: one load
	// at a time, the rest coalesce into one more, so an older load never lands last.
	const fetchScopedImagesOnce = singleFlight(fetchScopedImages);
	async function imagesOf(id: number, signal?: AbortSignal): Promise<ImageInfo[]> {
		const res = await fetch(appendEnvParam('/api/images', id), { signal });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		// An unreachable daemon answers 200 with an empty body and this header;
		// throw so the env lands in `failed` instead of looking empty.
		if (res.headers.get('X-Dockhand-Env-Error') === 'unreachable') throw new Error('unreachable');
		return (await res.json()) as ImageInfo[];
	}

	// A list event from one host refetches that host only and swaps its rows in.
	async function refetchScopedEnvs(ids: number[]) {
		const wanted = ids.filter((id) => $environmentScope.includes(id));
		if (!multi || wanted.length === 0) return;
		const merged = await fetchScopedResource<ImageInfo>(wanted, (id) => imagesOf(id), (img) => img.id);
		if (!multi) return;
		const next = replaceEnvRows({ rows: images, failed: scopeFailed }, { envIds: wanted, rows: merged.rows.map(({ rowKey, ...img }) => img) as ImageRow[], failed: merged.failed }, $environmentScope);
		images = next.rows;
		scopeFailed = next.failed;
	}

	async function fetchScopedImages(signal?: AbortSignal) {
		const cacheKey = viewScopeKey($environmentScope, envId);
		const isInitialLoad = images.length === 0;
		if (isInitialLoad) loading = true;
		try {
			const merged = await fetchScopedResource<ImageInfo>(
				$environmentScope,
				(id) => imagesOf(id, signal),
				(img) => img.id,
				signal,
				(partial, pending) => {
					if (!multi || signal?.aborted) return;
					const done = partial.rows.map(({ rowKey, ...img }) => img) as ImageRow[];
					images = progressiveRows(done, images, pending);
					scopeFailed = partial.failed;
					if (isInitialLoad) loading = false;
				}
			);
			// The image grouping keys by env + repo name, so the rowKey from the merge is
			// not needed on the raw rows; keep only the env tagging.
			if (!multi || signal?.aborted) return;
			const rows = merged.rows.map(({ rowKey, ...img }) => img) as ImageRow[];
			images = rows;
			scopeFailed = merged.failed;
			viewCache.set(cacheKey, { rows, failed: merged.failed });
		} catch (error) {
			console.error('Failed to fetch images across environments:', error);
			toast.error(m.images_list_toast_load_images_failed());
		} finally {
			if (isInitialLoad) loading = false;
		}
	}

	async function fetchRegistries() {
		try {
			const response = await fetch('/api/registries');
			if (!response.ok) {
				throw new Error(`HTTP ${response.status}: ${response.statusText}`);
			}
			registries = await response.json();
		} catch (error) {
			console.error('Failed to fetch registries:', error);
		}
	}

	async function fetchScannerSettings() {
		if (multi) {
			const ids = $environmentScope;
			const entries = await Promise.all(ids.map(async (id) => {
				try {
					const res = await fetch(`/api/settings/scanner?settingsOnly=true&env=${id}`);
					return [id, res.ok && (await res.json()).settings.scanner !== 'none'] as const;
				} catch {
					return [id, false] as const;
				}
			}));
			scannerByEnv = Object.fromEntries(entries);
			return;
		}
		if (envId === null) {
			scannerEnabled = false;
			return;
		}
		try {
			const response = await fetch(`/api/settings/scanner?settingsOnly=true&env=${envId}`);
			if (response.ok) {
				const data = await response.json();
				scannerEnabled = data.settings.scanner !== 'none';
			}
		} catch (error) {
			console.error('Failed to fetch scanner settings:', error);
			scannerEnabled = false;
		}
	}
	// Multi view: each environment's own scanner decides for its rows.
	let scannerByEnv = $state<Record<number, boolean>>({});
	const scanOn = (g: GroupedImage) => (multi ? !!scannerByEnv[envOfGroup(g) ?? -1] : scannerEnabled);
	const anyScanner = $derived(multi ? Object.values(scannerByEnv).some(Boolean) : scannerEnabled);

	// Track if initial fetch has been done
	let initialFetchDone = $state(false);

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
			fetchImages();
			fetchScannerSettings();
			fetchVulnMeta(); // badge total + filter options; findings load lazily on tab open
			vulnFetched = false; // env changed → the lazy-load effect below re-fetches if the vuln tab is active
		} else if (!env) {
			// No environment - clear data and stop loading
			imagesGuard.abort();
			envId = null;
			images = [];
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
		fetchScopedImagesOnce.abort();
		fetchImages();
		fetchScannerSettings();
		// The vulnerability tab's env set follows the scope too: refresh its badge/options,
		// and its findings when the tab is open, so it merges the newly scoped environments.
		fetchVulnMeta();
		vulnFetched = false;
		if (activeTab === 'vulnerabilities') fetchVulnerabilities();
	});

	// Lazy-load the first page the first time the Vulnerabilities tab is opened
	// (or re-opened after an env change), so the Images page stays light otherwise.
	$effect(() => {
		if (activeTab === 'vulnerabilities' && vulnHasEnv && !vulnFetched && !vulnList.loading) {
			fetchVulnerabilities();
		}
	});

	// When filters/search/sort change (while the vuln tab is active), refetch from
	// offset 0 — the server applies them and returns the new first page + total.
	// Debounced so typing in the search box fires one request when the user pauses,
	// not one per keystroke (reset() forces through the in-flight dedupe, so an
	// un-debounced burst would abort+refetch on every character).
	let vulnFilterReady = false;
	let vulnFilterTimer: ReturnType<typeof setTimeout> | null = null;
	$effect(() => {
		// Track all filter/sort inputs.
		vulnSearch; vulnSeverityFilter; vulnImageFilter; vulnContainerFilter; vulnStackFilter; vulnSort; vulnDir;
		if (!vulnFilterReady) { vulnFilterReady = true; return; }
		if (activeTab === 'vulnerabilities' && vulnHasEnv && vulnFetched) {
			if (vulnFilterTimer) clearTimeout(vulnFilterTimer);
			vulnFilterTimer = setTimeout(() => { vulnFilterTimer = null; fetchVulnerabilities(); }, 200);
		}
	});

	function bulkRemove() {
		batchOpTitle = m.images_list_batch_removing({ count: selectedInFilter.length });
		batchOpOperation = 'remove';
		batchOpItems = selectedInFilter.map(img => {
			const displayName = img.tags.length > 0
				? img.tags[0]
				: img.id.slice(7, 19);
			return multi
				? { id: img.id, name: displayName, envId: img.envId, envName: img.envName }
				: { id: img.id, name: displayName };
		});
		batchOpTotalSize = selectedInFilter.reduce((sum, img) => sum + img.size, 0);
		showBatchOpModal = true;
	}

	function handleBatchComplete() {
		selectedImages = new Set();
		fetchImages();
	}

	async function pruneImages() {
		pruneStatus = 'pruning';
		confirmPrune = false;
		try {
			const response = await fetch(appendEnvParam('/api/prune/images', envId), { method: 'POST' });
			const data = await readJobResponse(response);
			if (data.success) {
				pruneStatus = 'success';
				const spaceReclaimed = data.result?.SpaceReclaimed ?? 0;
				const count = prunedImageCount(data.result?.ImagesDeleted);
				if (count > 0) {
					toast.success(m.images_list_toast_pruned({ count, size: formatBytes(spaceReclaimed) }));
				} else {
					toast.success(m.images_list_toast_no_dangling());
				}
				await fetchImages();
			} else {
				pruneStatus = 'error';
				toast.error(data.error || m.images_list_toast_prune_failed());
			}
		} catch (error) {
			pruneStatus = 'error';
			toast.error(m.images_list_toast_prune_failed());
		}
		pendingTimeouts.push(setTimeout(() => { pruneStatus = 'idle'; }, 3000));
	}

	async function pruneUnusedImages() {
		pruneUnusedStatus = 'pruning';
		confirmPruneUnused = false;
		try {
			const response = await fetch(appendEnvParam('/api/prune/images?dangling=false', envId), { method: 'POST' });
			const data = await readJobResponse(response);
			if (data.success) {
				pruneUnusedStatus = 'success';
				const spaceReclaimed: number | undefined = data.result?.SpaceReclaimed;
				const count = prunedImageCount(data.result?.ImagesDeleted);
				if (count > 0) {
					toast.success(spaceReclaimed === undefined
						? m.images_list_toast_pruned_count({ count })
						: m.images_list_toast_pruned({ count, size: formatBytes(spaceReclaimed) }));
				} else {
					toast.success(m.images_list_toast_no_unused());
				}
				await fetchImages();
			} else {
				pruneUnusedStatus = 'error';
				toast.error(data.error || m.images_list_toast_prune_unused_failed());
			}
		} catch (error) {
			pruneUnusedStatus = 'error';
			toast.error(m.images_list_toast_prune_unused_failed());
		}
		pendingTimeouts.push(setTimeout(() => { pruneUnusedStatus = 'idle'; }, 3000));
	}

	async function removeImage(id: string, tagName: string, env: number | null = multi ? null : envId) {
		const key = rowKeyOf(multi, env, id);
		deleteError = null;
		const imageSize = images.find(img => img.id === id && (!multi || img.envId === env))?.size;
		try {
			const response = await fetch(appendEnvParam(`/api/images/${encodeURIComponent(id)}?force=true`, env), { method: 'DELETE' });
			if (!response.ok) {
				const data = await response.json();
				deleteError = { id: key, message: data.error || 'Failed to delete image' };
				toast.error(m.images_list_toast_delete_failed({ name: tagName }));
				pendingTimeouts.push(setTimeout(() => {
					if (deleteError?.id === key) deleteError = null;
				}, 5000));
				return;
			}
			toast.success(imageSize ? m.images_list_toast_deleted_size({ name: tagName, size: formatBytes(imageSize) }) : m.images_list_toast_deleted({ name: tagName }));
			await fetchImages();
		} catch (error) {
			console.error('Failed to remove image:', error);
			deleteError = { id: key, message: 'Failed to delete image' };
			toast.error(m.images_list_toast_delete_failed({ name: tagName }));
			pendingTimeouts.push(setTimeout(() => {
				if (deleteError?.id === key) deleteError = null;
			}, 5000));
		}
	}

	function openTagModal(imageId: string, currentName: string, env: number | null = multi ? null : envId) {
		tagImageId = imageId;
		tagImageCurrentName = currentName;
		actionEnvId = env;
		if (currentName.includes(':')) {
			const parts = currentName.split(':');
			tagNewRepo = parts.slice(0, -1).join(':');
			tagNewTag = parts[parts.length - 1];
		} else {
			tagNewRepo = currentName;
			tagNewTag = 'latest';
		}
		showTagModal = true;
	}

	async function tagImage() {
		if (!tagNewRepo.trim() || !tagNewTag.trim()) return;
		tagging = true;
		const newTag = `${tagNewRepo.trim()}:${tagNewTag.trim()}`;
		try {
			const response = await fetch(appendEnvParam(`/api/images/${encodeURIComponent(tagImageId)}/tag`, multi ? actionEnvId : envId), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ repo: tagNewRepo.trim(), tag: tagNewTag.trim() })
			});
			if (response.ok) {
				toast.success(m.images_list_toast_tagged({ tag: newTag }));
				showTagModal = false;
				await fetchImages();
			} else {
				const data = await response.json();
				toast.error(data.error || m.images_list_toast_tag_failed());
			}
		} catch (error) {
			toast.error(m.images_list_toast_tag_failed());
		} finally {
			tagging = false;
		}
	}

	function openPushModal(imageId: string, tagName: string, env: number | null = multi ? null : envId) {
		pushingImage = { id: imageId, tag: tagName };
		actionEnvId = env;
		showPushModal = true;
	}

	function openRunModal(tagName: string, env: number | null = multi ? null : envId) {
		prefilledImage = tagName;
		actionEnvId = env;
		showRunModal = true;
	}

	function openHistoryModal(imageId: string, imageName: string, env: number | null = multi ? null : envId, dhi: DhiInfo | null = null) {
		historyImageId = imageId;
		historyImageName = imageName;
		historyDhi = dhi;
		actionEnvId = env;
		showHistoryModal = true;
	}

	function openScanModal(tagName: string, env: number | null = multi ? null : envId) {
		scanImageName = tagName;
		actionEnvId = env;
		showScanModal = true;
	}


	function formatSize(bytes: number): string {
		const mb = bytes / (1024 * 1024);
		if (mb < 1024) {
			return `${mb.toFixed(1)} MB`;
		}
		return `${(mb / 1024).toFixed(2)} GB`;
	}

	function formatImageDate(timestamp: number): string {
		return formatDate(new Date(timestamp * 1000));
	}

	function toggleSort(field: SortField) {
		if (sortField === field) {
			sortDirection = sortDirection === 'asc' ? 'desc' : 'asc';
		} else {
			sortField = field;
			sortDirection = field === 'created' ? 'desc' : 'asc';
		}
	}

	// Handle tab visibility changes (e.g., user switches back from another tab)
	function handleVisibilityChange() {
		if (document.visibilityState === 'visible' && (multi || envId)) {
			fetchImages();
		}
	}

	onMount(() => {
		// Initial fetch is handled by $effect - no need to duplicate here

		// Only fetch registries if user has permission
		if ($canAccess('registries', 'view')) {
			fetchRegistries();
		}

		// Listen for tab visibility changes to refresh when user returns
		document.addEventListener('visibilitychange', handleVisibilityChange);
		document.addEventListener('resume', handleVisibilityChange);

		refreshInterval = setInterval(() => {
			if (multi || envId) fetchImages();
		}, 30000);

		// Note: In Svelte 5, cleanup must be in onDestroy, not returned from onMount
	});

	// Cleanup on component destroy
	onDestroy(() => {
		// A load in flight must not finish, or run once more, after the page is gone.
		imagesGuard.abort();
		fetchScopedImagesOnce.abort();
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

		// Abort any in-flight vuln window fetch and drop its ~400-row buffer, and
		// cancel a pending debounced refetch, so nothing lingers after unmount.
		if (vulnFilterTimer) { clearTimeout(vulnFilterTimer); vulnFilterTimer = null; }
		vulnList.clear();
	});
</script>

<div class="flex-1 min-h-0 flex flex-col gap-3 overflow-hidden">
	<div class="shrink-0 flex flex-wrap justify-between items-start gap-3 min-h-8">
		<TabbedPageHeader
			class="shrink-0"
			tabs={[
				{
					id: 'images',
					label: m.nav_images(),
					icon: Images,
					count: activeTab === 'images' ? sortedGroups.length : groupedImages.length,
					total: activeTab === 'images' && (searchQuery || usageFilter !== 'all' || dhiFilter !== 'all') && sortedGroups.length !== groupedImages.length ? groupedImages.length : undefined,
					showConnection: true
				},
				{
					id: 'vulnerabilities',
					label: m.images_list_tab_vulnerabilities(),
					icon: ShieldCheck,
					count: vulnCount,
					total: vulnCountTotal
				}
			]}
			{activeTab}
			onTabChange={handleTabChange}
		/>

		{#if activeTab === 'images'}
		<div class="flex flex-wrap items-center gap-2">
			<SearchInput bind:value={searchQuery} placeholder={m.images_list_search_placeholder()} class="h-8 w-48 text-sm" />
			<Select.Root type="single" bind:value={usageFilter}>
				<Select.Trigger size="sm" class="w-36 text-sm">
					{#if usageFilter === 'all'}
						<Filter class="w-3.5 h-3.5 mr-1.5 text-muted-foreground shrink-0" />
						<span class="text-muted-foreground">{m.images_list_filter_all()}</span>
					{:else if usageFilter === 'in-use'}
						<CircleDot class="w-3.5 h-3.5 mr-1.5 text-emerald-500 shrink-0" />
						<span>{m.images_list_filter_in_use()}</span>
					{:else if usageFilter === 'some-unused'}
						<CircleDot class="w-3.5 h-3.5 mr-1.5 text-amber-500 shrink-0" />
						<span>{m.images_list_some_unused()}</span>
					{:else}
						<Circle class="w-3.5 h-3.5 mr-1.5 text-muted-foreground shrink-0" />
						<span>{m.images_list_unused()}</span>
					{/if}
				</Select.Trigger>
				<Select.Content>
					<Select.Item value="all">
						<Filter class="w-4 h-4 mr-2 text-muted-foreground" />
						{m.images_list_filter_all()}
					</Select.Item>
					<Select.Item value="in-use">
						<CircleDot class="w-4 h-4 mr-2 text-emerald-500" />
						{m.images_list_filter_in_use()}
					</Select.Item>
					<Select.Item value="some-unused">
						<CircleDot class="w-4 h-4 mr-2 text-amber-500" />
						{m.images_list_some_unused()}
					</Select.Item>
					<Select.Item value="unused">
						<Circle class="w-4 h-4 mr-2 text-muted-foreground" />
						{m.images_list_unused()}
					</Select.Item>
				</Select.Content>
			</Select.Root>
			<Select.Root type="single" bind:value={dhiFilter}>
				<Select.Trigger size="sm" class="w-44 text-sm whitespace-nowrap">
					{#if dhiFilter === 'hardened'}
						<ShieldCheck class="w-3.5 h-3.5 mr-1.5 text-emerald-500 shrink-0" />
						<span class="truncate">{m.dhi_hardened()}</span>
					{:else if dhiFilter === 'ending_soon'}
						<ShieldAlert class="w-3.5 h-3.5 mr-1.5 text-amber-500 shrink-0" />
						<span class="truncate">{m.dhi_ending_soon()}</span>
					{:else if dhiFilter === 'end_of_life'}
						<ShieldX class="w-3.5 h-3.5 mr-1.5 text-red-500 shrink-0" />
						<span class="truncate">{m.dhi_end_of_life()}</span>
					{:else if dhiFilter === 'not_hardened'}
						<Shield class="w-3.5 h-3.5 mr-1.5 text-muted-foreground shrink-0" />
						<span class="truncate">{m.dhi_not_hardened()}</span>
					{:else}
						<Shield class="w-3.5 h-3.5 mr-1.5 text-muted-foreground shrink-0" />
						<span class="truncate text-muted-foreground">{m.dhi_filter_trigger()}</span>
					{/if}
				</Select.Trigger>
				<Select.Content>
					<Select.Item value="all">
						<Shield class="w-4 h-4 mr-2 text-muted-foreground" />
						{m.dhi_filter_all()}
					</Select.Item>
					<Select.Item value="hardened">
						<ShieldCheck class="w-4 h-4 mr-2 text-emerald-500" />
						{m.dhi_hardened()}
					</Select.Item>
					<Select.Item value="ending_soon">
						<ShieldAlert class="w-4 h-4 mr-2 text-amber-500" />
						{m.dhi_ending_soon()}
					</Select.Item>
					<Select.Item value="end_of_life">
						<ShieldX class="w-4 h-4 mr-2 text-red-500" />
						{m.dhi_end_of_life()}
					</Select.Item>
					<Select.Item value="not_hardened">
						<Shield class="w-4 h-4 mr-2 text-muted-foreground" />
						{m.dhi_not_hardened()}
					</Select.Item>
				</Select.Content>
			</Select.Root>
			{#if $canAccess('images', 'remove') && !multi}
			<ConfirmPopover
				localized
				open={confirmPrune}
				action={m.confirm_action_prune()}
				itemType={m.images_list_confirm_dangling_images()}
				title={m.images_list_prune_dangling_title()}
				position="left"
				onConfirm={pruneImages}
				onOpenChange={(open) => confirmPrune = open}
				unstyled
			>
				{#snippet children({ open })}
					<span
						class="inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-sm bg-background shadow-xs border hover:bg-accent hover:text-accent-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/50 {pruneStatus === 'pruning' ? 'opacity-50 pointer-events-none' : ''}"
						title={m.images_list_prune_dangling_hint()}
					>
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
			<ConfirmPopover
				localized
				open={confirmPruneUnused}
				action={m.confirm_action_prune()}
				itemType={m.images_list_confirm_all_unused_images()}
				title={m.images_list_prune_unused_title()}
				position="left"
				onConfirm={pruneUnusedImages}
				onOpenChange={(open) => confirmPruneUnused = open}
				unstyled
			>
				{#snippet children({ open })}
					<span
						class="inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-sm bg-background shadow-xs border hover:bg-accent hover:text-accent-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/50 {pruneUnusedStatus === 'pruning' ? 'opacity-50 pointer-events-none' : ''}"
						title={m.images_list_prune_unused_hint()}
					>
						{#if pruneUnusedStatus === 'pruning'}
							<RefreshCw class="w-3.5 h-3.5 animate-spin" />
						{:else if pruneUnusedStatus === 'success'}
							<Check class="w-3.5 h-3.5 text-green-600" />
						{:else if pruneUnusedStatus === 'error'}
							<XCircle class="w-3.5 h-3.5 text-destructive" />
						{:else}
							<Icon iconNode={broom} class="w-3.5 h-3.5 text-amber-600" />
						{/if}
						{m.images_list_prune_unused()}
					</span>
				{/snippet}
			</ConfirmPopover>
			<PruneBuildCachePopover {envId} onComplete={fetchImages} />
			{/if}
			{#if $canAccess('images', 'pull')}
			<Button size="sm" variant="default" onclick={() => showPullModal = true}>
				<Download class="w-3.5 h-3.5 mr-1.5" />
				{m.images_list_pull()}
			</Button>
			{/if}
			<!-- No target picker for a tar load, so it is single-env like prune -->
			{#if !multi && $canAccess('images', 'load')}
			<Button size="sm" variant="outline" onclick={() => loadFileInput?.click()} disabled={loadingImage}>
				<Upload class="w-3.5 h-3.5 mr-1.5" />
				{loadingImage ? m.images_list_loading() : m.images_list_load_from_tar()}
			</Button>
			<input
				bind:this={loadFileInput}
				type="file"
				accept=".tar,application/x-tar"
				class="hidden"
				onchange={handleLoadTar}
			/>
			{/if}
			<Button size="icon-sm" variant="outline" onclick={fetchImages} title={m.containers_list_refresh()} aria-label={m.containers_list_refresh()}><RefreshCw class="w-3.5 h-3.5" /></Button>
		</div>
		{/if}

		{#if activeTab === 'vulnerabilities'}
		<div class="flex flex-wrap items-center gap-2 w-full">
			<SearchInput bind:value={vulnSearch} placeholder={m.images_list_vuln_search_placeholder()} class="h-8 w-80 text-sm" />
			<MultiSelectFilter
				bind:value={vulnSeverityFilter}
				options={vulnSeverityOptions}
				placeholder={m.images_list_vuln_filter_all_severities()}
				pluralLabel={m.images_list_vuln_filter_severities_plural()}
				defaultIcon={ShieldCheck}
			/>
			<MultiSelectFilter
				bind:value={vulnImageFilter}
				options={vulnImageOptions}
				placeholder={m.images_list_vuln_filter_all_images()}
				pluralLabel={m.images_list_vuln_filter_images_plural()}
			/>
			<MultiSelectFilter
				bind:value={vulnContainerFilter}
				options={vulnContainerOptions}
				placeholder={m.images_list_vuln_filter_all_containers()}
				pluralLabel={m.images_list_vuln_filter_containers_plural()}
			/>
			<MultiSelectFilter
				bind:value={vulnStackFilter}
				options={vulnStackOptions}
				placeholder={m.images_list_vuln_filter_all_stacks()}
				pluralLabel={m.images_list_vuln_filter_stacks_plural()}
			/>
			<div class="flex items-center gap-2 ml-auto">
				<DropdownMenu.Root>
					<DropdownMenu.Trigger>
						{#snippet child({ props })}
							<Button size="sm" variant="outline" title={m.images_list_vuln_export_title()} {...props}>
								<Download class="w-3.5 h-3.5" />
								{m.images_list_vuln_export()}
							</Button>
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Content align="start">
						<DropdownMenu.Item onclick={() => exportVulnerabilities('json')}>
							<FileJson class="w-4 h-4 mr-2 text-amber-500" />
							JSON
						</DropdownMenu.Item>
						<DropdownMenu.Item onclick={() => exportVulnerabilities('csv')}>
							<FileSpreadsheet class="w-4 h-4 mr-2 text-green-500" />
							CSV
						</DropdownMenu.Item>
						<DropdownMenu.Item onclick={() => exportVulnerabilities('sarif')}>
							<ShieldPlus class="w-4 h-4 mr-2 text-blue-500" />
							SARIF
						</DropdownMenu.Item>
					</DropdownMenu.Content>
				</DropdownMenu.Root>
				<Button size="icon-sm" variant="outline" onclick={refreshVulnerabilities} disabled={vulnList.loading} title={m.containers_list_refresh()} aria-label={m.containers_list_refresh()}>
					<RefreshCw class="w-3.5 h-3.5 {vulnList.loading ? 'animate-spin' : ''}" />
				</Button>
				{#if anyScanner}
					<Button size="sm" variant="secondary" onclick={() => showVulnScanModal = true}>
						<ShieldCheck class="w-3.5 h-3.5" />
						{m.images_list_vuln_scan_all()}
					</Button>
				{/if}
			</div>
		</div>
		{/if}
	</div>

	<Tabs.Root value={activeTab} onValueChange={handleTabChange} class="w-full flex-1 min-h-0 flex flex-col gap-2">
		<Tabs.Content value="images" class="flex-1 min-h-0 flex flex-col gap-2">
		{#if activeTab === 'images'}

	{#if scopeFailed.length > 0}
		<div class="shrink-0 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
			<AlertTriangle class="w-3.5 h-3.5 shrink-0" />
			{m.hostinfo_scope_load_failed({ names: scopeFailed.map((f) => f.envName).join(', ') })}
		</div>
	{/if}

	<!-- Selection bar - only occupies space when something is selected -->
	{#if selectedImages.size > 0}
	<div class="shrink-0">
		{#if selectedImages.size > 0}
			<div class="flex items-center gap-1 text-xs text-muted-foreground h-full">
			<span>{m.containers_list_selected_count({ count: selectedInFilter.length })}</span>
			<button
				type="button"
				class="inline-flex items-center gap-1 px-1.5 py-0 rounded border border-border hover:border-foreground/30 hover:shadow transition-all"
				onclick={selectNone}
			>
				{m.containers_list_clear_selection()}
			</button>
			{#if $canAccess('images', 'remove')}
			<button
				type="button"
				class="inline-flex items-center gap-1 px-1.5 py-0 rounded border border-border hover:text-destructive hover:border-destructive/40 hover:shadow transition-all disabled:opacity-50 cursor-pointer"
				onclick={bulkRemove}
				disabled={selectedInFilter.length === 0}
			>
				<Trash2 class="w-3 h-3" />
				{m.images_list_delete()}
			</button>
			{/if}
			</div>
		{/if}
	</div>
	{/if}

	{#if !loading && ($environmentsLoaded && $environments.length === 0 || (!multi && !$currentEnvironment && $environmentsLoaded && $environmentScope.length === 0))}
		<NoEnvironment />
	{:else if !loading && images.length === 0}
		<EmptyState
			icon={Images}
			title={m.images_list_empty_title()}
			description={m.images_list_empty_description()}
		/>
	{:else}
		<DataGrid
			data={sortedGroups}
			keyField={multi ? 'rowKey' : 'repoName'}
			gridId="images"
			virtualizeAbove={200}
			loading={loading}
			expandable
			bind:expandedKeys={expandedRepos}
			showColumns={multi ? ['environment'] : []}
			hideColumns={multi ? [] : ['environment']}
			sortState={{ field: sortField, direction: sortDirection }}
			onSortChange={(state) => {
				sortField = state.field as SortField;
				sortDirection = state.direction;
			}}
			onRowClick={(group) => toggleRepo(groupKey(group as GroupedImage))}
			rowClass={(group) => {
				const isExp = expandedRepos.has(groupKey(group as GroupedImage));
				return isExp ? 'bg-muted/40' : '';
			}}
		>
			{#snippet headerCell(column, sortState)}
				{#if column.id === 'select'}
					{@const allImageIds = sortedGroups.flatMap(g => Array.from(g.imageIds))}
					{@const allSelected = allImageIds.length > 0 && allImageIds.every(id => selectedImages.has(id))}
					{@const someSelected = allImageIds.some(id => selectedImages.has(id)) && !allSelected}
					<button
						type="button"
						onclick={() => {
							if (allSelected) {
								selectedImages = new Set();
							} else {
								selectedImages = new Set(allImageIds);
							}
						}}
						class="flex items-center justify-center transition-colors opacity-40 hover:opacity-100 cursor-pointer"
						title={allSelected ? m.grid_deselect_all() : m.grid_select_all()}
					>
						{#if allSelected}
							<CheckSquare class="w-3.5 h-3.5 text-muted-foreground" />
						{:else if someSelected}
							<SquareMinus class="w-3.5 h-3.5 text-muted-foreground" />
						{:else}
							<Square class="w-3.5 h-3.5 text-muted-foreground" />
						{/if}
					</button>
				{:else if column.sortable}
					<button
						type="button"
						onclick={() => toggleSort(column.sortField ?? column.id)}
						class="flex items-center gap-1 hover:text-foreground transition-colors w-full"
					>
						{column.label}
						{#if sortState?.field === (column.sortField ?? column.id)}
							{#if sortState.direction === 'asc'}
								<ArrowUp class="w-3 h-3" />
							{:else}
								<ArrowDown class="w-3 h-3" />
							{/if}
						{:else}
							<ArrowUpDown class="w-3 h-3 opacity-30" />
						{/if}
					</button>
				{:else if column.id !== 'expand' && column.id !== 'actions'}
					{column.label}
				{/if}
			{/snippet}
			{#snippet cell(column, group, rowState)}
				{#if column.id === 'select'}
					<!-- Custom selection on the group's image keys -->
					<button
						type="button"
						onclick={(e) => {
							e.stopPropagation();
							const allSelected = Array.from(group.imageIds).every(id => selectedImages.has(id));
							if (allSelected) {
								group.imageIds.forEach(id => selectedImages.delete(id));
							} else {
								group.imageIds.forEach(id => selectedImages.add(id));
							}
							selectedImages = new Set(selectedImages);
						}}
						class="flex items-center justify-center transition-colors cursor-pointer {Array.from(group.imageIds).some(id => selectedImages.has(id)) ? 'opacity-100' : 'opacity-0 group-hover:opacity-40 hover:!opacity-100'}"
					>
						{#if Array.from(group.imageIds).every(id => selectedImages.has(id))}
							<CheckSquare class="w-3.5 h-3.5 text-muted-foreground" />
						{:else if Array.from(group.imageIds).some(id => selectedImages.has(id))}
							<CheckSquare class="w-3.5 h-3.5 text-muted-foreground opacity-50" />
						{:else}
							<Square class="w-3.5 h-3.5 text-muted-foreground" />
						{/if}
					</button>
				{:else if column.id === 'expand'}
					{@const hasMultipleTags = group.tags.length > 1}
					{#if hasMultipleTags}
						{#if rowState.isExpanded}
							<ChevronDown class="w-3.5 h-3.5 text-muted-foreground shrink-0" />
						{:else}
							<ChevronRight class="w-3.5 h-3.5 text-muted-foreground shrink-0" />
						{/if}
					{/if}
				{:else if column.id === 'image'}
					<div class="flex items-center gap-1.5">
						<span class="text-xs truncate" title={group.repoName}>
							{group.repoName === '<none>' ? m.images_list_untagged_repo() : group.repoName}
						</span>
						<DhiStatusBadge status={group.dhiStatus} info={group.dhiInfo} />
						{#if group.tags.length === 1}
							<span class="text-2xs px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground font-medium">
								{group.tags[0].tag}
							</span>
						{/if}
						{#if group.containers === 0}
							<Badge variant="outline" class="text-2xs px-1.5 py-0 border-amber-500/50 text-amber-600 dark:text-amber-400 shadow-[0_0_4px_rgba(245,158,11,0.4)]">
								{m.images_list_unused()}
							</Badge>
						{:else if group.tags.length > 1 && group.tags.some(t => t.containers === 0)}
							<Badge variant="outline" class="text-2xs px-1.5 py-0 border-amber-500/30 text-amber-600/70 dark:text-amber-400/70 shadow-[0_0_3px_rgba(245,158,11,0.25)]" title={m.images_list_some_tags_unused()}>
								<CircleDashed class="w-2.5 h-2.5 mr-0.5" />
								{m.images_list_some_unused()}
							</Badge>
						{/if}
					</div>
				{:else if column.id === 'tags'}
					<Badge variant="secondary" class="text-xs">
						{group.tags.length}
					</Badge>
				{:else if column.id === 'size'}
					<span class="text-xs">{formatSize(group.totalSize)}</span>
				{:else if column.id === 'updated'}
					<span class="text-xs text-muted-foreground">{formatImageDate(group.latestCreated)}</span>
				{:else if column.id === 'environment'}
					{@const envRow = $environments.find((e) => e.id === envOfGroup(group))}
					<span class="flex items-center gap-1.5 text-xs truncate">
						{#if envRow}<EnvironmentIcon icon={envRow.icon || 'globe'} envId={envRow.id} class="w-3.5 h-3.5 shrink-0 text-muted-foreground" />{/if}
						<span class="truncate">{envLabelGroup(group)}</span>
					</span>
				{:else if column.id === 'actions'}
					<!-- Quick actions for first tag only when collapsed -->
					{#if !rowState.isExpanded && group.tags.length > 0}
						{@const firstTag = group.tags[0]}
						<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
						<div class="flex items-center justify-end gap-0.5" onclick={(e) => e.stopPropagation()}>
							{#if $canAccess('containers', 'create')}
							<button
								type="button"
								onclick={() => openRunModal(firstTag.fullRef, envOfGroup(group))}
								title={m.images_list_run_container()}
								class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
							>
								<Play class="grid-action-icon grid-action-start text-muted-foreground hover:text-green-600" />
							</button>
							{/if}
							{#if scanOn(group) && $canAccess('images', 'inspect')}
							<button
								type="button"
								onclick={() => openScanModal(firstTag.fullRef, envOfGroup(group))}
								title={m.images_list_scan_vulnerabilities()}
								class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
							>
								<ShieldCheck class="grid-action-icon grid-action-info text-muted-foreground hover:text-blue-500" />
							</button>
							{/if}
							{#if $canAccess('images', 'push')}
							<button
								type="button"
								onclick={() => openPushModal(firstTag.imageId, firstTag.fullRef, envOfGroup(group))}
								title={m.images_list_push_to_registry()}
								class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
							>
								<Upload class="grid-action-icon grid-action-transfer text-muted-foreground hover:text-foreground" />
							</button>
							{/if}
						</div>
					{/if}
				{/if}
			{/snippet}
			{#snippet expandedRow(group, rowState)}
				<div class="p-4 pl-12 shadow-inner bg-muted/30">
					<DataGrid
						gridId="imageTags"
						data={group.tags}
						keyField="fullRef"
						selectable={false}
						expandable={false}
						loading={false}
						class="nested-grid"
					>
						{#snippet cell(column, tagInfo, rowState)}
							{#if column.id === 'tag'}
								<div class="flex items-center gap-1.5">
									<Tag class="w-3 h-3 text-muted-foreground shrink-0" />
									<span class="{tagInfo.tag === 'latest' ? 'text-blue-600 dark:text-blue-400' : ''}">{tagInfo.tag}</span>
									{#if tagInfo.digestShort && tagInfo.pinnedRef}
										<button
											type="button"
											onclick={() => copyPinnedRef(tagInfo.pinnedRef!, `${groupKey(group)}|${tagInfo.pinnedRef}`)}
											class="inline-flex items-center gap-1 hover:bg-muted px-1 py-0.5 rounded transition-colors cursor-pointer text-muted-foreground hover:text-foreground"
											title={copiedPinned === `${groupKey(group)}|${tagInfo.pinnedRef}` ? m.images_list_copied() : m.images_list_copy_pinned_ref()}
										>
											<ShieldCheck class="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
											<code class="text-2xs">{tagInfo.digestShort}</code>
											{#if copiedPinned === `${groupKey(group)}|${tagInfo.pinnedRef}`}
												<Check class="w-3 h-3 text-green-500" />
											{:else}
												<Copy class="w-3 h-3" />
											{/if}
										</button>
									{/if}
								</div>
							{:else if column.id === 'id'}
								<button
									type="button"
									onclick={() => copyImageId(tagInfo.imageId, `${groupKey(group)}|${tagInfo.imageId}`)}
									class="inline-flex items-center gap-1 hover:bg-muted px-1 py-0.5 rounded transition-colors cursor-pointer"
									title={copiedId === `${groupKey(group)}|${tagInfo.imageId}` ? m.images_list_copied() : m.images_list_copy_full_id()}
								>
									<code class="text-2xs text-muted-foreground">{tagInfo.imageId.slice(7, 19)}</code>
									{#if copiedId === `${groupKey(group)}|${tagInfo.imageId}`}
										<Check class="w-3 h-3 text-green-500" />
									{/if}
								</button>
							{:else if column.id === 'size'}
								<span class="text-muted-foreground">{formatSize(tagInfo.size)}</span>
							{:else if column.id === 'created'}
								<span class="text-muted-foreground">{formatImageDate(tagInfo.created)}</span>
							{:else if column.id === 'dhi'}
								{#if tagInfo.dhiStatus === 'not_hardened'}
									<span class="text-muted-foreground/50">—</span>
								{:else}
									<div class="flex items-center gap-1.5">
										<DhiStatusBadge status={tagInfo.dhiStatus} info={tagInfo.dhiInfo} />
										<span class="text-2xs text-muted-foreground">
											{tagInfo.dhiStatus === 'end_of_life' ? m.dhi_end_of_life() : tagInfo.dhiStatus === 'ending_soon' ? m.dhi_ending_soon() : m.dhi_hardened()}
										</span>
									</div>
								{/if}
							{:else if column.id === 'dhiEol'}
								{@const eolText = formatCalendarDate(tagInfo.dhiInfo?.endOfLifeDate)}
								{#if eolText}
									<span class="text-2xs {tagInfo.dhiStatus === 'end_of_life' ? 'text-red-500' : 'text-muted-foreground'}">{eolText}</span>
								{:else}
									<span class="text-muted-foreground/50">—</span>
								{/if}
							{:else if column.id === 'used'}
								{#if tagInfo.containers > 0}
									<a
										href="{base}/containers?search={encodeURIComponent(tagInfo.fullRef)}"
										class="text-muted-foreground hover:text-foreground hover:underline"
										title={m.images_list_view_containers_using()}
									>
										{m.images_list_container_count({ count: tagInfo.containers })}
									</a>
								{:else if tagInfo.containers === 0}
									<Badge variant="outline" class="text-2xs px-1.5 py-0 border-amber-500/50 text-amber-600 dark:text-amber-400 shadow-[0_0_4px_rgba(245,158,11,0.4)]">
										{m.images_list_unused()}
									</Badge>
								{:else}
									<span class="text-muted-foreground/50">—</span>
								{/if}
							{:else if column.id === 'actions'}
								<div class="flex items-center gap-1">
									{#if $canAccess('images', 'inspect')}
									<button
										type="button"
										onclick={() => openHistoryModal(tagInfo.imageId, tagInfo.fullRef, envOfGroup(group), tagInfo.dhiInfo)}
										title={m.images_list_view_layers()}
										class="p-1 rounded hover:bg-muted transition-colors cursor-pointer"
									>
										<Layers class="grid-action-icon grid-action-info text-muted-foreground hover:text-foreground" />
									</button>
									{/if}
									{#if $canAccess('containers', 'create')}
									<button
										type="button"
										onclick={() => openRunModal(tagInfo.fullRef, envOfGroup(group))}
										title={m.images_list_run_container()}
										class="p-1 rounded hover:bg-muted transition-colors cursor-pointer"
									>
										<Play class="grid-action-icon grid-action-start text-muted-foreground hover:text-green-600" />
									</button>
									{/if}
									{#if scanOn(group) && $canAccess('images', 'inspect')}
									<button
										type="button"
										onclick={() => openScanModal(tagInfo.fullRef, envOfGroup(group))}
										title={m.images_list_scan_vulnerabilities()}
										class="p-1 rounded hover:bg-muted transition-colors cursor-pointer"
									>
										<ShieldCheck class="grid-action-icon grid-action-info text-muted-foreground hover:text-blue-500" />
									</button>
									{/if}
									{#if $canAccess('images', 'push')}
									<button
										type="button"
										onclick={() => openPushModal(tagInfo.imageId, tagInfo.fullRef, envOfGroup(group))}
										title={m.images_list_push_to_registry()}
										class="p-1 rounded hover:bg-muted transition-colors cursor-pointer"
									>
										<Upload class="grid-action-icon grid-action-transfer text-muted-foreground hover:text-foreground" />
									</button>
									{/if}
									{#if $canAccess('images', 'inspect')}
									<button
										type="button"
										onclick={() => exportImage(tagInfo.fullRef, tagInfo.imageId, tagInfo.fullRef, envOfGroup(group))}
										title={m.images_list_export_as({ format: $appSettings.downloadFormat })}
										class="p-1 rounded hover:bg-muted transition-colors cursor-pointer {exportingId === exportMarkerFor(group, tagInfo.fullRef) ? 'animate-pulse' : ''}"
										disabled={exportingId === exportMarkerFor(group, tagInfo.fullRef)}
									>
										<Download class="grid-action-icon grid-action-transfer text-muted-foreground hover:text-foreground" />
									</button>
									{/if}
									{#if $canAccess('images', 'build')}
									<button
										type="button"
										onclick={() => openTagModal(tagInfo.imageId, tagInfo.fullRef, envOfGroup(group))}
										title={m.images_list_tag_image()}
										class="p-1 rounded hover:bg-muted transition-colors cursor-pointer"
									>
										<Tag class="grid-action-icon grid-action-edit text-muted-foreground hover:text-foreground" />
									</button>
									{/if}
									{#if $canAccess('images', 'remove') && tagInfo.containers === 0}
									<div class="relative">
										<ConfirmPopover
											localized
											open={confirmDeleteId === groupKey(group) + '\u001f' + tagInfo.fullRef}
											action={m.confirm_action_delete()}
											itemType={m.images_item_image()}
											itemName={tagInfo.fullRef}
											title={m.containers_list_remove()}
											onConfirm={() => removeImage(tagInfo.imageId, tagInfo.fullRef, envOfGroup(group))}
											onOpenChange={(open) => confirmDeleteId = open ? groupKey(group) + '\u001f' + tagInfo.fullRef : null}
										>
											{#snippet children({ open })}
												<Trash2 class="grid-action-icon grid-action-delete {open ? 'text-destructive' : 'text-muted-foreground hover:text-destructive'}" />
											{/snippet}
										</ConfirmPopover>
									</div>
									{/if}
								</div>
							{/if}
						{/snippet}
					</DataGrid>
				</div>
			{/snippet}
		</DataGrid>
	{/if}
	{/if}
	</Tabs.Content>

	<Tabs.Content value="vulnerabilities" class="flex-1 min-h-0 flex flex-col">
		{#if activeTab === 'vulnerabilities'}
			<VulnerabilitiesTab
				envId={multi ? null : envId}
				{multi}
				scannerEnabled={anyScanner}
				findings={vulnList.items}
				summary={vulnSummary}
				loading={vulnList.loading}
				dataOffset={vulnList.offset}
				virtualTotal={vulnList.total}
				onWindowShift={vulnList.shiftTo}
				sortField={vulnSort}
				sortDirection={vulnDir}
				onSortChange={(field, dir) => { vulnSort = field; vulnDir = dir; }}
				onRangeChange={handleVulnRange}
			/>
		{/if}
	</Tabs.Content>
	</Tabs.Root>
</div>

<!-- Vulnerability Scan-all Modal -->
<VulnerabilityScanModal
	bind:open={showVulnScanModal}
	envId={multi ? null : envId}
	envParam={vulnEnvParam}
	envName={multi ? m.hostinfo_environments_count({ count: $environmentScope.length }) : $currentEnvironment?.name}
	onComplete={refreshVulnerabilities}
/>

<!-- Pull Image Modal -->
<ImagePullModal
	bind:open={showPullModal}
	{registries}
	envId={multi ? null : envId}
	envHasScanning={scannerEnabled}
	showDeleteButton={true}
	onComplete={fetchImages}
/>

<!-- Push to Registry Modal -->
{#if pushingImage}
	<PushToRegistryModal
		bind:open={showPushModal}
		imageId={pushingImage.id}
		imageName={pushingImage.tag}
		{registries}
		envId={multi ? actionEnvId : envId}
		onComplete={fetchImages}
	/>
{/if}

<!-- Image History Modal -->
<ImageHistoryModal
	bind:open={showHistoryModal}
	imageId={historyImageId}
	imageName={historyImageName}
	envId={multi ? actionEnvId : envId}
	dhi={historyDhi}
/>

<!-- Create Container Modal -->
<CreateContainerModal
	bind:open={showRunModal}
	onClose={() => showRunModal = false}
	onSuccess={() => showRunModal = false}
	{prefilledImage}
	skipPullTab={true}
	envChoices={$environmentsInScope}
	initialEnvId={multi ? actionEnvId : null}
/>

<!-- Vulnerability Scan Modal -->
<ImageScanModal
	bind:open={showScanModal}
	imageName={scanImageName}
	mode="scan"
	envId={multi ? actionEnvId : envId}
	onComplete={refreshVulnerabilities}
/>

<!-- Batch Operation Modal -->
<BatchOperationModal
	bind:open={showBatchOpModal}
	title={batchOpTitle}
	operation={batchOpOperation}
	entityType="images"
	items={batchOpItems}
	envId={envId ?? undefined}
	options={{ force: true }}
	totalSize={batchOpTotalSize}
	onClose={() => showBatchOpModal = false}
	onComplete={handleBatchComplete}
/>

<!-- Tag Image Dialog -->
<Dialog.Root bind:open={showTagModal}>
	<Dialog.Content class="max-w-2xl">
		<Dialog.Header>
			<Dialog.Title class="flex items-center gap-2">
				<Tag class="w-5 h-5" />
				{m.images_list_tag_image()}
			</Dialog.Title>
			<Dialog.Description>
				{splitAtName(m.images_list_tag_add_to)[0]}<span class="font-mono text-foreground truncate" title={tagImageCurrentName}>{tagImageCurrentName.startsWith('sha256:') ? tagImageCurrentName.slice(0, 19) : tagImageCurrentName}</span>{splitAtName(m.images_list_tag_add_to)[1]}
			</Dialog.Description>
		</Dialog.Header>
		<div class="py-4 space-y-4">
			<div>
				<Label for="tagRepo">{m.images_list_tag_repo_label()}</Label>
				<Input
					id="tagRepo"
					bind:value={tagNewRepo}
					placeholder={m.images_list_tag_repo_placeholder()}
					class="mt-2"
				/>
			</div>
			<div>
				<Label for="tagTag">{m.images_list_tag_label()}</Label>
				<Input
					id="tagTag"
					bind:value={tagNewTag}
					placeholder={m.images_list_tag_placeholder()}
					class="mt-2"
					onkeydown={(e: KeyboardEvent) => {
						if (e.key === 'Enter' && !tagging && tagNewRepo.trim() && tagNewTag.trim()) {
							tagImage();
						}
					}}
				/>
			</div>
		</div>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => showTagModal = false} disabled={tagging}>
				{m.images_list_cancel()}
			</Button>
			<Button
				onclick={tagImage}
				disabled={tagging || !tagNewRepo.trim() || !tagNewTag.trim()}
			>
				{#if tagging}
					<RefreshCw class="w-4 h-4 mr-2 animate-spin" />
					{m.images_list_tagging()}
				{:else}
					{m.images_list_tag_button()}
				{/if}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
