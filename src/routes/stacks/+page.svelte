<svelte:head>
	<title>{m.nav_stacks()} - Dockhand</title>
</svelte:head>

<script module lang="ts">
	import { createViewCache } from '$lib/utils/view-cache';
	// Last rows shown, kept across visits so the list renders at once (see view-cache.ts).
	const viewCache = createViewCache<{
		rows: unknown[];
		failed: { envId: number; envName: string; error: string }[];
		sources: Record<string, any>;
		counts: Record<string, number>;
		tags: Record<string, number[]>;
		icons: Record<string, string>;
	}>();
</script>

<script lang="ts">
	import { base } from '$app/paths';
	import type { BatchItem } from '$lib/utils/batch-groups-core';
	import { matchesStackFilter } from '$lib/utils/grid-filters';
	import { deployButtonRecreates } from '$lib/utils/git-deploy-policy';
	import { onMount, onDestroy, tick, untrack } from 'svelte';
	import { goto, afterNavigate } from '$app/navigation';
	import { page } from '$app/stores';
	import { toast } from 'svelte-sonner';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { SearchInput } from '$lib/components/ui/search-input';
	import { initialWildcard, stackMatchesSearch } from '$lib/utils/wildcard-match';
	import { loadLocalFlag, saveLocalFlag } from '$lib/utils/local-flag';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import * as Popover from '$lib/components/ui/popover';
	import MultiSelectFilter from '$lib/components/MultiSelectFilter.svelte';
	import EnvironmentIcon from '$lib/components/EnvironmentIcon.svelte';
	import { Play, Square, Trash2, Plus, ArrowBigDown, Pencil, ExternalLink, GitBranch, RefreshCw, Loader2, FileCode, FileOutput, Box, RotateCcw, ScrollText, Terminal, Eye, Network, HardDrive, Heart, HeartPulse, HeartOff, ChevronsUpDown, ChevronsDownUp, Rocket, AlertTriangle, X, Layers, Pause, CircleDashed, Skull, FolderOpen, Variable, Clock, RotateCw, Import, Ship, Cable, LayoutPanelLeft, Rows3, GripVertical, Globe, CircleArrowUp, NotepadText, Tag, Copy, Check, Pin, GitCompareArrows } from 'lucide-svelte';
	import { formatPorts } from '$lib/utils/port-format';
	import { formatUptime } from '$lib/i18n/time';
	import { parseCustomUrl } from '$lib/utils/custom-url';
	import { containerDisplayName } from '$lib/utils/container-display-name';
	import { extractTraefikUrls } from '$lib/utils/traefik-urls';
	import { resolveChangelogUrl } from '$lib/utils/changelog-url';
	import { extractPangolinUrls } from '$lib/utils/pangolin-urls';
	import { extractCaddyUrls } from '$lib/utils/caddy-urls';
	import { appSettings } from '$lib/stores/settings';
	import { shouldShowStackLog, type StackLogOperation } from '$lib/utils/stack-log-operations';
	import ConfirmPopover from '$lib/components/ConfirmPopover.svelte';
	import StackIcon from '$lib/components/StackIcon.svelte';
	import TagChips from '$lib/components/TagChips.svelte';
	import TagEditPopover from '$lib/components/TagEditPopover.svelte';
	import TagFilter from '$lib/components/TagFilter.svelte';
	import { matchesTagFilter, tagGroupDescriptor, type Tag as UserTag, type TagColor as UserTagColor, mergeNamedTags, filterTagList, prunedTagFilter, type LabelTagSpec } from '$lib/utils/tags-core';
	import { isKnownIconName } from '$lib/utils/icons';
	import { tagOrder } from '$lib/stores/tag-order';
	import { applyOrder } from '$lib/utils/apply-order';
	import TagLucideIcon from '$lib/components/TagLucideIcon.svelte';
	import ContainerIcon from '$lib/components/ContainerIcon.svelte';
	import BatchOperationModal from '$lib/components/BatchOperationModal.svelte';
	import type { ComposeStackInfo, ContainerStats, StackContainer } from '$lib/types';
	import { showsManagementActions } from '$lib/utils/stack-actions';
	import { sumStackStats, type StackStats } from '$lib/utils/stack-stats';
	import StackModal from './StackModal.svelte';
	import DeleteStackModal from './DeleteStackModal.svelte';
	import ComposeOutputModal from './ComposeOutputModal.svelte';
	import GitSourceBadge from './GitSourceBadge.svelte';
	import GitStackModal from './GitStackModal.svelte';
	import GitReviewModal from './GitReviewModal.svelte';
	import ImportStackModal from './ImportStackModal.svelte';
	import GitDeployProgressPopover from './GitDeployProgressPopover.svelte';
	import RedeployPopover from './RedeployPopover.svelte';
	import ContainerInspectModal from '../containers/ContainerInspectModal.svelte';
	import EditContainerModal from '../containers/EditContainerModal.svelte';
	import FileBrowserModal from '../containers/FileBrowserModal.svelte';
	import BatchUpdateModal from '../containers/BatchUpdateModal.svelte';
	import CheckUpdatesButton from '$lib/components/CheckUpdatesButton.svelte';
	import DismissUpdatesButton from '$lib/components/DismissUpdatesButton.svelte';
	import VersionUpdateBadge from '$lib/components/VersionUpdateBadge.svelte';
	import VersionUpdateModal from '$lib/components/VersionUpdateModal.svelte';
	import LogsPanel from '../logs/LogsPanel.svelte';
	import { currentEnvironment, environments, appendEnvParam, clearStaleEnvironment } from '$lib/stores/environment';
	import { environmentScope, environmentsInScope, enterEnvironment } from '$lib/stores/environment-scope';
	// The environments store's first-fetch flag, so the no-environment empty state
	// never flashes before the environment list has loaded.
	const environmentsLoaded = environments.loaded;
	import { fetchScopedResource } from '$lib/stores/scoped-fetch';
	import { singleFlight, progressiveRows, replaceEnvRows, replaceEnvKeys, keepNewerEnvs, pickEnvKeys, createEnvFetchGuard } from '$lib/utils/scoped-fetch-core';
	import { rowKeyOf, envOfRow, rowEnvLabel } from '$lib/utils/scoped-row-core';
	import { viewScopeKey } from '$lib/utils/view-cache';
	import { onContainerChange } from '$lib/stores/container-events';
	import { forEachLimited } from '$lib/utils/container-scope-core';
	import { affectsContainerList, createEnvThrottle } from '$lib/utils/container-change-core';
	import { canAccess, isAdmin, canBrowseDockhandHost } from '$lib/stores/auth';
	import { readJobResponse } from '$lib/utils/sse-fetch';
	import { EmptyState, NoEnvironment } from '$lib/components/ui/empty-state';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import { DataGrid } from '$lib/components/data-grid';
	import type { DataGridSortState } from '$lib/components/data-grid/types';
	import { ErrorDialog } from '$lib/components/ui/error-dialog';
	import { formatHostPortUrl } from '$lib/utils/url';
	import { formatBytes, formatBytesCompact } from '$lib/utils/format';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { effectiveStackBranch } from '$lib/git-stack-branch';
	import { m } from '$lib/paraglide/messages.js';
	import { splitAtName } from '$lib/i18n/split';

	type SortField = 'name' | 'containers' | 'status' | 'environment' | 'cpu' | 'memory' | 'diskRead' | 'diskWrite' | 'netRx' | 'netTx';
	type SortDirection = 'asc' | 'desc';

	// Several environments ticked in the selector show together. Every stack row then
	// carries its own envId, and per-row actions go to that environment (envOf). The single
	// view streams its stats; the multi view polls each environment's shared stats cache.
	const multi = $derived($environmentScope.length >= 2);
	type Row = ComposeStackInfo & { envId?: number; envName?: string; rowKey?: string };

	/** The environment a stack row belongs to: its own in the multi view (never a fallback), the page's otherwise. */
	function envOf(s: { envId?: number } | null | undefined): number | null {
		return envOfRow(s, multi ? null : envId);
	}
	/** The grid/selection key AND the source-map key for a stack: env-qualified in multi. */
	function keyOf(s: Row): string {
		return multi ? (s.rowKey ?? rowKeyOf(true, s.envId, s.name)) : s.name;
	}
	/** The row's environment NAME, resolved live so it is never a bare id mid-load. */
	const envLabel = (row: Row) => rowEnvLabel(row, $environments);

	const cachedView = viewCache.get(viewScopeKey($environmentScope, $currentEnvironment?.id));
	let stacks = $state<Row[]>((cachedView?.rows as Row[]) ?? []);
	let scopeFailed = $state<{ envId: number; envName: string; error: string }[]>(cachedView?.failed ?? []);
	// Container IDs whose last update check failed this session (e.g. registry
	// rate-limited), with the error text for the tooltip — session-only (#1255).
	let failedUpdateCheckIds = $state<Set<string>>(new Set());
	let failedUpdateCheckErrors = $state<Map<string, string>>(new Map());
	let stackSources = $state<Record<string, { sourceType: string; composePath?: string | null; repository?: any; gitStack?: any; icon?: string | null }>>(cachedView?.sources ?? {});
	let stackEnvVarCounts = $state<Record<string, number>>(cachedView?.counts ?? {});
	let copiedWebhookStackId = $state<number | null>(null);

	function copyWebhookUrl(stackId: number) {
		const url = `${window.location.origin}${base}/api/git/stacks/${stackId}/webhook`;
		copyToClipboard(url).then((ok) => {
			if (!ok) return;
			copiedWebhookStackId = stackId;
			setTimeout(() => {
				if (copiedWebhookStackId === stackId) copiedWebhookStackId = null;
			}, 2000);
		});
	}
	let gitRepositories = $state<any[]>([]);
	let gitCredentials = $state<any[]>([]);
	// User-set per-container icon overrides for the current env (name -> icon), so a
	// stack's expanded container list shows the same custom icons as the containers page (#1471).
	let iconOverrides = $state<Record<string, string>>(cachedView?.icons ?? {});
	let containerStats = $state<Map<string, ContainerStats>>(new Map());
	let containerStatsHistory = $state<Map<string, { cpu: number[]; mem: number[]; netRx: number[]; netTx: number[]; diskR: number[]; diskW: number[] }>>(new Map());
	const MAX_HISTORY = 20;
	let loading = $state(!cachedView);
	let showCreateModal = $state(false);
	let showEditModal = $state(false);
	let showGitModal = $state(false);
	let reviewTarget = $state<{ gitStackId: number; stackName: string; icon: string | null; envId: number | null; canDeploy: boolean } | null>(null);
	let showReview = $state(false);
	function openReview(gitStackId: number, stackName: string, icon: string | null, env: number | null, canDeploy: boolean) {
		reviewTarget = { gitStackId, stackName, icon, envId: env, canDeploy };
		showReview = true;
	}
	// Read from the current list, so a deploy made inside the open review is reflected.
	const reviewRecreates = $derived.by(() => {
		const id = reviewTarget?.gitStackId;
		const gitStack = id == null ? null : Object.values(stackSources).find((s) => s.gitStack?.id === id)?.gitStack;
		return gitStack ? deployButtonRecreates(gitStack) : false;
	});
	// With reviewGitDeploys on, a manual deploy of a deployed git stack opens the review instead.
	function reviewInsteadOfDeploy(gitStackId: number, stack: { name: string; status: string }, icon: string | null, env: number | null): boolean {
		if (!$appSettings.reviewGitDeploys || stack.status === 'not deployed' || stack.status === 'created') return true;
		openReview(gitStackId, stack.name, icon, env, true);
		return false;
	}
	let showImportModal = $state(false);
	let editingStackName = $state('');
	// The environment the edited/viewed stack lives in (its own in the multi view),
	// used for the source lookup and the modal's env-scoped operations.
	let editingStackEnvId = $state<number | null>(null);
	let editingStackOwn = $state(false);
	let stackModalReadonly = $state(false);
	let stackModalGitInfo = $state<{ commit?: string; url?: string; branch?: string } | null>(null);
	let editingGitStack = $state<any>(null);
	// The environment the git modal operates in (the row's env in the multi view).
	let editingGitStackEnvId = $state<number | null>(null);
	let convertingStackName = $state<string | null>(null);
	let untrackedStackName = $state<string | null>(null);
	let envId = $state<number | null>(null);

	// Whether the open edit modal may offer "Convert to Git". Kept as a stable $derived so
	// the modal's button does not flicker out during a render pass where the inline guard
	// transiently reads an empty editingStackName.
	let editStackConvertHandler = $derived.by<(() => void) | null>(() => {
		if (!editingStackName) return null;
		const sourceType = getStackSourceInEnv(editingStackName, editingStackEnvId).sourceType;
		const allowed =
			(sourceType === 'internal' && $canAccess('stacks', 'edit')) ||
			(sourceType === 'external' && $canAccess('stacks', 'create'));
		return allowed ? () => convertLocalStackToGit(editingStackName) : null;
	});

	// User-defined tags: assignments (name -> tagId[]) + catalog + filter.
	let tagsMap = $state<Record<string, number[]>>(cachedView?.tags ?? {});
	let tagCatalog = $state<UserTag[]>([]);
	// The catalogue has actually been fetched. Until then the tag picker is only
	// half-built, so a saved selection must not be measured against it.
	let tagsLoaded = $state(false);
	const tagById = $derived(new Map(tagCatalog.map((t) => [t.id, t])));
	// Tags assigned in Dockhand, plus the ones the stack's containers name in their
	// dockhand.tags labels - so a stack started outside Dockhand is tagged too.
	function tagsFor(stack: { name: string; labelTags?: LabelTagSpec[] }): UserTag[] {
		const assigned = (tagsMap[keyOf(stack as Row)] ?? [])
			.map((id) => tagById.get(id))
			.filter((t): t is UserTag => !!t);
		return mergeNamedTags(assigned, stack.labelTags, tagCatalog, isKnownIconName);
	}

	// Group-by-tag: partition rows by their unique tag COMBINATION. Persisted per browser.
	const SHOW_TAGS_KEY = 'dockhand-stacks-show-tags';
	const SHOW_BANDS_KEY = 'dockhand-stacks-group-bands';
	const INLINE_TAG_EDIT_KEY = 'dockhand-stacks-inline-tag-editing';
	const TAG_SETTINGS_EXPANDED_KEY = 'dockhand-stacks-tag-settings-expanded';
	// Show tag chips on rows (default true - only '0' hides them).
	let showTags = $state(typeof window === 'undefined' || localStorage.getItem(SHOW_TAGS_KEY) !== '0');
	// Coloured group bands (default true - only '0' hides them).
	let showBands = $state(typeof window === 'undefined' || localStorage.getItem(SHOW_BANDS_KEY) !== '0');
	// Show a tag-edit button on each row (default true - only '0' hides it).
	let inlineTagEditing = $state(typeof window === 'undefined' || localStorage.getItem(INLINE_TAG_EDIT_KEY) !== '0');
	// Tag-settings section open/closed (default open - only '0' collapses it).
	let tagSettingsExpanded = $state(typeof window === 'undefined' || localStorage.getItem(TAG_SETTINGS_EXPANDED_KEY) !== '0');
	$effect(() => {
		if (typeof window === 'undefined') return;
		localStorage.setItem(SHOW_TAGS_KEY, showTags ? '1' : '0');
	});
	$effect(() => {
		if (typeof window === 'undefined') return;
		localStorage.setItem(SHOW_BANDS_KEY, showBands ? '1' : '0');
	});
	$effect(() => {
		if (typeof window === 'undefined') return;
		localStorage.setItem(INLINE_TAG_EDIT_KEY, inlineTagEditing ? '1' : '0');
	});
	$effect(() => {
		if (typeof window === 'undefined') return;
		localStorage.setItem(TAG_SETTINGS_EXPANDED_KEY, tagSettingsExpanded ? '1' : '0');
	});
	const GROUP_BY_TAG_KEY = 'dockhand-stacks-group-by-tag';
	const COLLAPSED_GROUPS_KEY = 'dockhand-stacks-collapsed-groups';
	let groupByTag = $state(typeof window !== 'undefined' && localStorage.getItem(GROUP_BY_TAG_KEY) === '1');
	let collapsedGroups = $state<Set<string>>(loadCollapsedGroups());
	function loadCollapsedGroups(): Set<string> {
		if (typeof window === 'undefined') return new Set();
		try { const s = localStorage.getItem(COLLAPSED_GROUPS_KEY); return new Set(s ? JSON.parse(s) : []); } catch { return new Set(); }
	}
	$effect(() => {
		if (typeof window === 'undefined') return;
		localStorage.setItem(GROUP_BY_TAG_KEY, groupByTag ? '1' : '0');
	});
	$effect(() => {
		if (typeof window === 'undefined') return;
		localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...collapsedGroups]));
	});
	// The order the tag lists actually show, so the groups read the same way:
	// applyOrder decides where an unarranged tag sits, and this follows it.
	const resolvedTagOrder = $derived(
		applyOrder(tagCatalog, $tagOrder, (t) => t.id).map((t) => t.id)
	);
	// The filter lists the catalogue plus any tag only a label names, so a tag that
	// lives in a label can still be filtered and grouped by.
	const filterTags = $derived(filterTagList(tagCatalog, stacks.map((stack) => tagsFor(stack))));

	// Drop a selected tag the picker no longer offers - a deleted catalog tag, or a
	// label tag whose last stack is gone - so a filter can never empty the list with
	// no visible cause. Waits for both the catalog and the rows: measuring a
	// selection against a half-built picker would drop every valid id, and the
	// result is persisted straight away.
	$effect(() => {
		tagFilter = prunedTagFilter(tagFilter, filterTags, tagsLoaded && stacks.length > 0);
	});
	const stackGroupBy = $derived(groupByTag ? (s: any) => tagGroupDescriptor(tagsFor(s), resolvedTagOrder) : undefined);
	async function loadTags(forEnvId: number | null) {
		// The catalogue is global, but the order it is shown and grouped in belongs
		// to this user, so it is loaded alongside it - and again after a sign-in.
		tagOrder.init();
		try {
			const [assignRes, catRes] = await Promise.all([
				fetch(appendEnvParam('/api/stack-tags', forEnvId)), // assignments: per env
				fetch('/api/tags')                                   // catalog: global
			]);
			tagsMap = assignRes.ok ? await assignRes.json() : {};
			tagCatalog = catRes.ok ? (await catRes.json()).tags : [];
		} catch { tagsMap = {}; tagCatalog = []; }
		tagsLoaded = true;
		// Stale filter ids are dropped against filterTags, which knows the label
		// tags on screen as well as the catalog.
	}
	// Load only the global tag catalogue (the multi view merges per-env assignments
	// itself, so it must not go through loadTags which overwrites tagsMap).
	async function loadTagCatalog() {
		tagOrder.init();
		try {
			const res = await fetch('/api/tags');
			tagCatalog = res.ok ? (await res.json()).tags : [];
		} catch { tagCatalog = []; }
		tagsLoaded = true;
	}
	// Assignments in multi come merged per environment from the scoped fetch, so a
	// reload there must not go through loadTags (one env, bare-name keys).
	function reloadTags() {
		if (multi) {
			loadTagCatalog();
			fetchScopedStacksOnce();
		} else {
			loadTags(envId);
		}
	}
	async function createTag(name: string, color: UserTagColor, icon: string | null): Promise<UserTag | null> {
		try {
			const res = await fetch('/api/tags', {
				method: 'POST', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name, color, icon })
			});
			if (!res.ok) return null;
			const tag = await res.json();
			await (multi ? loadTagCatalog() : loadTags(envId));
			return tag;
		} catch { return null; }
	}
	async function applyStackTags(stack: Row, tagIds: number[]) {
		// Key the optimistic update by the row key (env-qualified in multi) so it lands
		// where the display reads it, and PUT to the stack's own environment.
		tagsMap = { ...tagsMap, [keyOf(stack)]: tagIds };
		try {
			await fetch(appendEnvParam(`/api/stacks/${encodeURIComponent(stack.name)}/tags`, envOf(stack)), {
				method: 'PUT', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ tagIds })
			});
		} catch { /* optimistic */ }
	}
	// Tag filter, persisted per browser.
	const TAG_FILTER_KEY = 'dockhand-stacks-tag-filter';
	const TAG_FILTER_MODE_KEY = 'dockhand-stacks-tag-filter-mode';
	let tagFilter = $state<number[]>(loadTagFilter());
	let tagFilterMode = $state<'all' | 'any'>(loadTagFilterMode());
	function loadTagFilter(): number[] {
		if (typeof window === 'undefined') return [];
		try { const s = localStorage.getItem(TAG_FILTER_KEY); return s ? JSON.parse(s) : []; } catch { return []; }
	}
	function loadTagFilterMode(): 'all' | 'any' {
		if (typeof window === 'undefined') return 'any';
		const s = localStorage.getItem(TAG_FILTER_MODE_KEY);
		return s === 'all' || s === 'any' ? s : 'any';
	}
	$effect(() => {
		const f = tagFilter, m = tagFilterMode;
		if (typeof window === 'undefined') return;
		localStorage.setItem(TAG_FILTER_KEY, JSON.stringify(f));
		localStorage.setItem(TAG_FILTER_MODE_KEY, m);
	});

	// Single-container update (mirrors the containers page action)
	// The environment a per-container action in an expanded stack row acts in (the
	// stack's env in the multi view, the current one otherwise).
	let containerActionEnvId = $state<number | null>(null);
	let showBatchUpdateModal = $state(false);
	let singleUpdateContainerId = $state<string | null>(null);
	let singleUpdateContainerName = $state<string | null>(null);

	// Version-update (semver) release-notes modal — opened from a container's Tag badge.
	let versionModalContainer = $state<StackContainer | null>(null);
	let versionModalStack = $state<Row | null>(null);
	function openVersionModal(container: StackContainer, stack: ComposeStackInfo) {
		versionModalContainer = container;
		versionModalStack = stack;
	}
	const versionModalComposeStack = $derived(
		versionModalStack && getStackSource(versionModalStack).sourceType === 'internal' && $canAccess('stacks', 'edit')
			? versionModalStack.name
			: null
	);
	let envHasScanning = $state(false);
	let envVulnerabilityCriteria = $state<'never' | 'any' | 'critical_high' | 'critical' | 'more_than_current'>('never');

	async function loadScannerSettings() {
		if (!envId) {
			envHasScanning = false;
			envVulnerabilityCriteria = 'never';
			return;
		}
		try {
			const [scannerRes, updateCheckRes] = await Promise.all([
				fetch(`/api/settings/scanner?env=${envId}&settingsOnly=true`),
				fetch(`/api/environments/${envId}/update-check`)
			]);
			if (scannerRes.ok) {
				const data = await scannerRes.json();
				const settings = data.settings || data;
				envHasScanning = settings.scanner !== 'none';
			}
			if (updateCheckRes.ok) {
				const data = await updateCheckRes.json();
				envVulnerabilityCriteria = data.settings?.vulnerabilityCriteria || 'never';
			}
		} catch {
			// Non-fatal: fall back to no vuln blocking
		}
	}

	function updateSingleContainer(containerId: string, containerName: string, env: number | null = multi ? null : envId) {
		singleUpdateContainerId = containerId;
		singleUpdateContainerName = containerName;
		containerActionEnvId = env;
		showBatchUpdateModal = true;
	}

	function handleSingleUpdateComplete(results: { success: string[]; failed: string[]; blocked: string[] }) {
		if (results.success.length > 0) toast.success(m.containers_list_toast_updated({ count: results.success.length }));
		if (results.failed.length > 0) toast.error(m.containers_list_toast_update_failed({ count: results.failed.length }));
		if (results.blocked.length > 0) toast.warning(m.containers_list_toast_updates_blocked({ count: results.blocked.length }));
		singleUpdateContainerId = null;
		singleUpdateContainerName = null;
		fetchStacks();
	}

	// Polling intervals - module scope for cleanup in onDestroy
	let stacksInterval: ReturnType<typeof setInterval> | null = null;
	let statsInterval: ReturnType<typeof setInterval> | null = null;
	let unsubscribeContainerChange: (() => void) | null = null;
	// List refreshes from container changes: at most one every 1.5s and never overlapping,
	// so a busy fleet does not keep rebuilding the whole grid.
	const changeRefresh = createEnvThrottle(1500, async (ids) => {
		if (multi) {
			// Only the hosts the changes came from.
			const changed = ids.filter((id) => $environmentScope.includes(id));
			// A slow host keeps its own refetch running, but holds the next one back 5s at most.
			if (changed.length > 0) {
				await Promise.race([
					Promise.all([refetchScopedStackEnvs(changed), fetchScopedStats(changed)]),
					new Promise((r) => setTimeout(r, 5000))
				]);
			}
		} else if (envId !== null && ids.includes(envId)) {
			fetchStats();
			await fetchStacks();
		}
	});

	// Helper: extract host from URL (e.g., tcp://192.168.1.4:2376 -> 192.168.1.4)
	function extractHostFromUrl(urlString: string): string | null {
		if (!urlString) return null;
		try {
			// Handle tcp:// and other protocols
			const normalized = urlString.replace(/^tcp:\/\//, 'http://');
			const url = new URL(normalized);
			return url.hostname;
		} catch {
			// Try regex fallback for non-standard URLs
			const match = urlString.match(/(?:\/\/)?([^:/]+)/);
			return match?.[1] || null;
		}
	}

	/** Link for a published port on the host of the row's environment. */
	function getPortUrl(publicPort: number, envIdForRow: number | null): string | null {
		const env = $environments.find((e) => e.id === envIdForRow);
		if (!env) return null;

		// Priority 1: Use publicIp if configured
		if (env.publicIp) {
			return formatHostPortUrl(env.publicIp, publicPort);
		}

		// Priority 2: Extract from host for direct/hawser-standard
		const connectionType = env.connectionType || 'socket';

		if (connectionType === 'direct' && env.host) {
			const host = extractHostFromUrl(env.host);
			if (host) return formatHostPortUrl(host, publicPort);
		} else if (connectionType === 'hawser-standard' && env.host) {
			const host = extractHostFromUrl(env.host);
			if (host) return formatHostPortUrl(host, publicPort);
		}

		// No public IP available for socket or hawser-edge
		return null;
	}

	// Helper: get container's primary IP address
	function getContainerIp(networks: Array<{ name: string; ipAddress: string }>): string {
		if (!networks || networks.length === 0) return '-';
		return networks[0]?.ipAddress || '-';
	}

	// Fetch container stats
	let statsAbortController: AbortController | null = null;

	let statsFetching = false;

	/** Merge a batch of samples into the stats map and the per-container history. */
	function applyStats(batch: ContainerStats[]) {
		const stats = new Map(containerStats);
		const historyMap = new Map(containerStatsHistory);
		for (const stat of batch) {
			if (!stat.id) continue;
			stats.set(stat.id, stat);
			const history = historyMap.get(stat.id) || { cpu: [], mem: [], netRx: [], netTx: [], diskR: [], diskW: [] };
			historyMap.set(stat.id, {
				cpu: [...history.cpu.slice(-(MAX_HISTORY - 1)), stat.cpuPercent],
				mem: [...history.mem.slice(-(MAX_HISTORY - 1)), stat.memoryPercent],
				netRx: [...history.netRx.slice(-(MAX_HISTORY - 1)), stat.networkRx],
				netTx: [...history.netTx.slice(-(MAX_HISTORY - 1)), stat.networkTx],
				diskR: [...history.diskR.slice(-(MAX_HISTORY - 1)), stat.blockRead],
				diskW: [...history.diskW.slice(-(MAX_HISTORY - 1)), stat.blockWrite]
			});
		}
		containerStats = stats;
		containerStatsHistory = historyMap;
	}

	// The multi view reads every scoped environment's stats from the server's shared
	// per-environment cache, the same one the containers page uses.
	// Per env, so one hung host only skips its own refreshes, never the others'.
	const scopedStatsInFlight = new Set<number>();
	async function fetchScopedStats(only?: number[]) {
		const ids = (only ?? $environmentScope).filter((id) => $environmentScope.includes(id) && !scopedStatsInFlight.has(id));
		for (const id of ids) scopedStatsInFlight.add(id);
		await forEachLimited(ids, 4, async (id) => {
			try {
				const res = await fetch(appendEnvParam('/api/containers/stats', id));
				if (res.ok) applyStats(await res.json());
			} finally {
				scopedStatsInFlight.delete(id);
			}
		});
	}

	async function fetchStats() {
		if (multi) return fetchScopedStats();
		// Skip if previous fetch is still in-flight
		if (statsFetching) return;

		statsAbortController?.abort();
		statsAbortController = new AbortController();
		statsFetching = true;

		try {
			const response = await fetch(
				appendEnvParam('/api/containers/stats/stream', envId),
				{ signal: statsAbortController.signal }
			);

			if (!response.ok || !response.body) return;

			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			let buffer = '';

			while (true) {
				const { done, value } = await reader.read();
				if (done) break;

				buffer += decoder.decode(value, { stream: true });

				const lines = buffer.split('\n');
				buffer = lines.pop() || '';

				let currentEvent = '';
				for (const line of lines) {
					if (line.startsWith(':')) continue;

					if (line.startsWith('event: ')) {
						currentEvent = line.slice(7).trim();
					} else if (line.startsWith('data: ')) {
						if (currentEvent === 'stat') {
							try {
								const stat: ContainerStats = JSON.parse(line.slice(6));
								if (!stat.id) continue;

								applyStats([stat]);
							} catch {
								// Skip malformed data
							}
						}
						currentEvent = '';
					}
				}
			}
		} catch (error: any) {
			if (error?.name !== 'AbortError') {
				console.error('Failed to fetch container stats:', error);
			}
		} finally {
			statsFetching = false;
		}
	}

	// Generate sparkline SVG path
	function generateSparklinePath(data: number[], width: number, height: number): string {
		if (data.length < 2) return '';
		const max = Math.max(...data, 1);
		const step = width / (data.length - 1);
		return data.map((val, i) => {
			const x = i * step;
			const y = height - (val / max) * height;
			return i === 0 ? `M ${x} ${y}` : `L ${x} ${y}`;
		}).join(' ');
	}

	// Generate area path for sparkline fill
	function generateAreaPath(data: number[], width: number, height: number): string {
		if (data.length < 2) return '';
		const max = Math.max(...data, 1);
		const step = width / (data.length - 1);
		const line = data.map((val, i) => {
			const x = i * step;
			const y = height - (val / max) * height;
			return i === 0 ? `M ${x} ${y}` : `L ${x} ${y}`;
		}).join(' ');
		return `${line} L ${width} ${height} L 0 ${height} Z`;
	}

	// Aggregate stats for a stack (sum of all running containers)
	function getStackStats(stack: ComposeStackInfo): StackStats | null {
		return sumStackStats(stack.containerDetails ?? [], (id) => containerStats.get(id));
	}

	// Search and sort state - initialize from URL for persistence across navigation
	const initialSearch = $page.url.searchParams.get('search') ?? '';
	let searchInput = $state(initialSearch);
	let searchQuery = $state(initialSearch);
	// Wildcard mode for the search box: the user's choice is kept per browser, and a
	// search arriving in the URL brings its own mode (a link from another page is plain).
	const SEARCH_WILDCARD_KEY = 'dockhand-stacks-search-wildcard';
	let searchWildcard = $state(initialWildcard($page.url.searchParams, !!initialSearch, loadLocalFlag(SEARCH_WILDCARD_KEY)));
	let sortField = $state<SortField>('name');
	let sortDirection = $state<SortDirection>('asc');

	// Status filter state
	const STATUS_FILTER_STORAGE_KEY = 'dockhand-stacks-status-filter';
	const COOLING_DOWN_FILTER_VALUE = 'cooling-down';
	let statusFilter = $state<string[]>(loadStatusFilter());

	// Stack status types with icons and colors
	const stackStatusTypes = [
		{ value: 'running', label: m.containers_list_filter_running(), icon: Play, color: 'text-emerald-500' },
		{ value: 'partial', label: m.stacks_list_filter_partial(), icon: CircleDashed, color: 'text-amber-500' },
		{ value: 'restarting', label: m.containers_list_filter_restarting(), icon: RotateCw, color: 'text-orange-500' },
		{ value: 'stopped', label: m.stacks_list_filter_stopped(), icon: Square, color: 'text-rose-500' },
		{ value: 'created', label: m.containers_list_filter_created(), icon: CircleDashed, color: 'text-slate-500' },
		{ value: 'not deployed', label: m.stacks_list_filter_not_deployed(), icon: Rocket, color: 'text-violet-500' }
	];

	// Health rides the status filter as synthetic 'health:*' entries rather than a
	// second dropdown. Always offered, unlike update-available: the question "is
	// anything unhealthy" is asked precisely when the answer is no.
	const filterOptions = $derived([
		...stackStatusTypes,
		...(stackCoolingDownCount > 0
			? [{
					value: COOLING_DOWN_FILTER_VALUE,
					label: m.containers_list_filter_cooling_down(),
					icon: Clock,
					color: 'text-muted-foreground'
				}]
			: []),
		{ value: 'health:unhealthy', label: m.containers_list_filter_unhealthy(), icon: HeartOff, color: 'text-red-500', colorLabel: true },
		{ value: 'health:starting', label: m.containers_list_filter_starting_up(), icon: Heart, color: 'text-amber-500' },
		{ value: 'health:healthy', label: m.containers_list_filter_healthy(), icon: HeartPulse, color: 'text-emerald-500' }
	]);

	// Drop the cooling-down filter once nothing is waiting, or the dropdown hides the
	// entry and the user cannot deselect it while the list stays empty.
	$effect(() => {
		if (statusFilter.includes(COOLING_DOWN_FILTER_VALUE) && stackCoolingDownCount === 0) {
			statusFilter = statusFilter.filter((v) => v !== COOLING_DOWN_FILTER_VALUE);
		}
	});

	function getStackStatusIcon(status: string) {
		const s = stackStatusTypes.find(t => t.value === status.toLowerCase());
		return s?.icon || Layers;
	}

	function loadStatusFilter(): string[] {
		if (typeof window === 'undefined') return [];
		try {
			const stored = localStorage.getItem(STATUS_FILTER_STORAGE_KEY);
			if (stored) {
				const parsed = JSON.parse(stored);
				if (Array.isArray(parsed)) return parsed;
			}
		} catch {
			// Ignore localStorage errors
		}
		return [];
	}

	function saveStatusFilter() {
		try {
			localStorage.setItem(STATUS_FILTER_STORAGE_KEY, JSON.stringify(statusFilter));
		} catch {
			// Ignore localStorage errors
		}
	}

	// Auto-save status filter changes
	$effect(() => {
		const filter = statusFilter;
		saveStatusFilter();
	});

	// Inline logs panel state
	interface ActiveLogs {
		/** env + container id: the same id can show on two environments backed by one daemon. */
		key: string;
		containerId: string;
		containerName: string;
		envId: number | null;
	}
	let activeLogs = $state<ActiveLogs[]>([]);
	let currentLogsContainerId = $state<string | null>(null);

	/** Per-card state key: the row's environment plus the container id. */
	function cardKey(env: number | null | undefined, containerId: string): string {
		return rowKeyOf(multi, env, containerId);
	}

	function showContainerLogs(container: { id: string; name: string }, env: number | null) {
		const key = cardKey(env, container.id);
		if (!activeLogs.some(l => l.key === key)) {
			activeLogs = [...activeLogs, { key, containerId: container.id, containerName: container.name, envId: env }];
		}
		currentLogsContainerId = key;
	}

	/** /logs and /terminal show the current environment, so make the row's env current first. */
	function openOnEnv(path: string, env: number | null) {
		if (env != null) enterEnvironment(env, true);
		goto(path);
	}

	function closeLogs(key: string) {
		activeLogs = activeLogs.filter(l => l.key !== key);
		if (currentLogsContainerId === key) {
			currentLogsContainerId = null;
		}
	}

	// Layout state - horizontal (panels below) or vertical (panels on right)
	type LayoutMode = 'horizontal' | 'vertical';
	const LAYOUT_STORAGE_KEY = 'dockhand-stacks-layout';
	const PANEL_WIDTH_STORAGE_KEY = 'dockhand-stacks-panel-width';
	const DEFAULT_PANEL_WIDTH = 400;
	const MIN_PANEL_WIDTH = 250;
	const MAX_PANEL_WIDTH = 800;

	let layoutMode = $state<LayoutMode>('horizontal');
	let panelWidth = $state(DEFAULT_PANEL_WIDTH);
	let isResizingWidth = $state(false);
	let mainContentRef: HTMLDivElement | undefined;

	function loadLayoutMode() {
		if (typeof window !== 'undefined') {
			const saved = localStorage.getItem(LAYOUT_STORAGE_KEY) as LayoutMode;
			if (saved === 'horizontal' || saved === 'vertical') {
				layoutMode = saved;
			}
			const savedWidth = localStorage.getItem(PANEL_WIDTH_STORAGE_KEY);
			if (savedWidth) {
				const w = parseInt(savedWidth);
				if (!isNaN(w) && w >= MIN_PANEL_WIDTH && w <= MAX_PANEL_WIDTH) {
					panelWidth = w;
				}
			}
		}
	}

	function toggleLayoutMode() {
		layoutMode = layoutMode === 'horizontal' ? 'vertical' : 'horizontal';
		if (typeof window !== 'undefined') {
			localStorage.setItem(LAYOUT_STORAGE_KEY, layoutMode);
		}
	}

	function startWidthResize(e: MouseEvent) {
		e.preventDefault();
		isResizingWidth = true;
		document.addEventListener('mousemove', handleWidthResize);
		document.addEventListener('mouseup', stopWidthResize);
	}

	function handleWidthResize(e: MouseEvent) {
		if (!isResizingWidth || !mainContentRef) return;
		const containerRect = mainContentRef.getBoundingClientRect();
		const newWidth = containerRect.right - e.clientX;
		panelWidth = Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, newWidth));
	}

	function stopWidthResize() {
		isResizingWidth = false;
		document.removeEventListener('mousemove', handleWidthResize);
		document.removeEventListener('mouseup', stopWidthResize);
		if (typeof window !== 'undefined') {
			localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, String(panelWidth));
		}
	}

	// Confirmation popover state
	let confirmStopName = $state<string | null>(null);
	let confirmDownName = $state<string | null>(null);
	// Delete-stack modal state (replaces the old confirm popover — shows the exact dirs
	// that will be removed and offers "remove stack" vs "remove stack + files").
	let showDeleteModal = $state(false);
	let deleteStackName = $state('');
	// The environment the stack being deleted lives in (its own in the multi view).
	let deleteStackEnvId = $state<number | null>(null);

	// Stack operation loading state
	let stackActionLoading = $state<string | null>(null);
	let restartPopoverOpen = $state<Record<string, boolean>>({});
	let stackDownLoading = $state<string | null>(null);

	// Live compose output window: shown while a stack action (start/stop/restart/
	// redeploy/down) runs, fed line-by-line via readJobResponse's onLine callback.
	let composeOutputOpen = $state(false);
	let composeOutputTitle = $state('');
	let composeOutputLines = $state<string[]>([]);
	let composeOutputRunning = $state(false);
	// Status-line inputs, measured here in the browser (wall-clock incl. the round
	// trip through fetch/polling) — NOT the server-side execution time recorded
	// separately for the deploy-history dataset (Task 10). Different path, different
	// number; don't conflate the two.
	let composeOutputStartedAt = 0;
	let composeOutputOk = $state<boolean | undefined>(undefined);
	let composeOutputMs = $state<number | undefined>(undefined);
	let composeOutputExitCode = $state<number | undefined>(undefined);

	let composeOutputStackName = $state<string | undefined>(undefined);
	// The environment the running action targets (its own in the multi view), for the
	// output panel's env-scoped actions and source-icon lookup.
	let composeOutputEnvId = $state<number | null>(null);

	// `op` gates the log popover per the user's Settings choice (#1558): the output is
	// always buffered (so it's ready if needed), but the popover only opens for ops the
	// user opted into. `op` omitted = always show (deploy/git paths that pass no op).
	// finishComposeOutput force-opens it on failure, so a quiet op still surfaces errors.
	function startComposeOutput(title: string, stackName?: string, op?: StackLogOperation, env: number | null = multi ? null : envId) {
		composeOutputTitle = title;
		composeOutputStackName = stackName;
		composeOutputEnvId = env;
		composeOutputLines = [];
		composeOutputRunning = true;
		composeOutputOpen = op === undefined || shouldShowStackLog($appSettings.stackLogOperations, op);
		composeOutputStartedAt = Date.now();
		composeOutputOk = undefined;
		composeOutputMs = undefined;
		composeOutputExitCode = undefined;
	}

	function appendComposeOutputLine(line: string) {
		composeOutputLines = [...composeOutputLines, line];
	}

	// Called once the job settles. Older agent versions (pre line-streaming, see Task 5)
	// only return a batched `output` string — show it if nothing arrived incrementally.
	// `ok`/`exitCode` come from the job result (or `false`/undefined on a thrown
	// network error, from the catch blocks below) — the payload does not carry an
	// exit code today (StackOperationResult has no such field, see stacks.ts), so
	// `exitCode` stays undefined in practice until the server starts sending one.
	function finishComposeOutput(output: string | undefined, ok: boolean, exitCode?: number, error?: string) {
		composeOutputRunning = false;
		composeOutputOk = ok;
		composeOutputMs = Date.now() - composeOutputStartedAt;
		composeOutputExitCode = exitCode;
		// A quiet op (popover suppressed by the setting) still surfaces its log on failure,
		// so the user is never left with only a toast when something went wrong (#1558).
		if (!ok) composeOutputOpen = true;
		if (composeOutputLines.length === 0 && output) {
			composeOutputLines = output.split('\n');
		}
		// On failure the reason lives in `error` (compose's stderr), which the streamed
		// log lines don't carry -- append it so the modal shows WHY it failed instead of
		// ending on a bare "Started" with the cause hidden in a separate dialog.
		if (!ok && error) {
			const errLines = error.split('\n').map((l) => l.trimEnd()).filter(Boolean);
			const already = new Set(composeOutputLines.map((l) => l.trim()));
			const fresh = errLines.filter((l) => !already.has(l.trim()));
			if (fresh.length > 0) composeOutputLines = [...composeOutputLines, ...fresh];
		}
	}

	// Container-level confirmation popover state
	let confirmStopContainerId = $state<string | null>(null);
	let confirmRestartContainerId = $state<string | null>(null);
	let confirmPauseContainerId = $state<string | null>(null);
	let confirmRemoveContainerId = $state<string | null>(null);

	// Operation error state (for stack and container operations)
	let operationError = $state<{ id: string; message: string } | null>(null);

	// Inline operation-error auto-dismiss timers, cleared on destroy.
	let pendingTimeouts: ReturnType<typeof setTimeout>[] = [];
	function clearErrorAfterDelay(id: string) {
		pendingTimeouts.push(setTimeout(() => {
			if (operationError?.id === id) operationError = null;
		}, 5000));
	}

	// Error dialog state (for showing detailed errors)
	let errorDialogData = $state<{ title: string; message: string } | null>(null);

	function showErrorDialog(title: string, message: string) {
		errorDialogData = { title, message };
	}

	// Container inspect modal state
	let showInspectModal = $state(false);
	let inspectContainerId = $state('');
	let inspectContainerName = $state('');

	// Edit container modal state, the same modal as the Containers view
	let showEditContainerModal = $state(false);
	let editContainerId = $state('');
	let editOwnContainer = $state(false);

	// File browser modal state
	let showFileBrowserModal = $state(false);
	let fileBrowserContainerId = $state('');
	let fileBrowserContainerName = $state('');

	// Multi-select state
	let selectedStacks = $state<Set<string>>(new Set());
	// A selection belongs to the environments it was made in: the same names and ids
	// exist on other hosts, so a switch must not carry it over.
	const selectionEnvKey = $derived(multi ? $environmentScope.join(',') : String($currentEnvironment?.id ?? ''));
	let selectionEnvKeySeen = '';
	$effect(() => {
		if (selectionEnvKey !== selectionEnvKeySeen) {
			selectionEnvKeySeen = selectionEnvKey;
			selectedStacks = new Set();
		}
	});
	let confirmBulkStart = $state(false);
	let confirmBulkStop = $state(false);
	let confirmBulkDown = $state(false);
	let confirmBulkRestart = $state(false);
	let confirmBulkRemove = $state(false);

	// Batch operation modal state
	let showBatchOpModal = $state(false);
	let batchOpTitle = $state('');
	let batchOpOperation = $state('');
	let batchOpItems = $state<BatchItem[]>([]);
	// A batch item; in multi it carries its environment so the batch runs there.
	const batchItemOf = (s: Row): BatchItem =>
		multi ? { id: s.name, name: s.name, envId: s.envId, envName: s.envName } : { id: s.name, name: s.name };

	// Filtered and sorted stacks
	const filteredStacks = $derived.by(() => {
		let result = stacks;

		// Filter by search query
		if (searchQuery.trim()) {
			result = result.filter(stack => stackMatchesSearch(stack.name, getDisplayStatus(stack), searchQuery, searchWildcard));
		}

		// The cooling-down filter is synthetic (not a stack status), so apply it
		// separately and keep it out of the status match below.
		if (statusFilter.includes(COOLING_DOWN_FILTER_VALUE)) {
			result = result.filter(stack => (stack.coolingDownCount ?? 0) > 0);
		}
		const statusOnly = statusFilter.filter(v => v !== COOLING_DOWN_FILTER_VALUE);

		// Filter by status (uses display status so git "created" matches "not deployed")
		if (statusOnly.length > 0) {
			result = result.filter(stack => matchesStackFilter(stack, statusOnly, getDisplayStatus(stack)));
		}

		// Filter by user-defined tags.
		if (tagFilter.length > 0) {
			result = result.filter(stack => matchesTagFilter(tagsFor(stack).map((t) => t.id), tagFilter, tagFilterMode));
		}

		// Sort
		result = [...result].sort((a, b) => {
			let cmp = 0;
			switch (sortField) {
				case 'name':
					cmp = a.name.localeCompare(b.name);
					break;
				case 'containers':
					cmp = a.containers.length - b.containers.length;
					break;
				case 'status':
					cmp = getDisplayStatus(a as Row).localeCompare(getDisplayStatus(b as Row));
					break;
				case 'environment':
					cmp = ((a as Row).envName ?? '').localeCompare((b as Row).envName ?? '');
					break;
				case 'cpu':
					const cpuA = getStackStats(a)?.cpuPercent ?? -1;
					const cpuB = getStackStats(b)?.cpuPercent ?? -1;
					cmp = cpuA - cpuB;
					break;
				case 'memory':
					const memA = getStackStats(a)?.memoryUsage ?? -1;
					const memB = getStackStats(b)?.memoryUsage ?? -1;
					cmp = memA - memB;
					break;
				case 'diskRead':
					cmp = (getStackStats(a)?.blockRead ?? -1) - (getStackStats(b)?.blockRead ?? -1);
					break;
				case 'diskWrite':
					cmp = (getStackStats(a)?.blockWrite ?? -1) - (getStackStats(b)?.blockWrite ?? -1);
					break;
				case 'netRx':
					cmp = (getStackStats(a)?.networkRx ?? -1) - (getStackStats(b)?.networkRx ?? -1);
					break;
				case 'netTx':
					cmp = (getStackStats(a)?.networkTx ?? -1) - (getStackStats(b)?.networkTx ?? -1);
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

	// Check if all filtered stacks are selected
	const allFilteredSelected = $derived(
		filteredStacks.length > 0 && filteredStacks.every(s => selectedStacks.has(keyOf(s as Row)))
	);
	const someFilteredSelected = $derived(
		filteredStacks.some(s => selectedStacks.has(keyOf(s as Row))) && !allFilteredSelected
	);
	const selectedInFilter = $derived(
		filteredStacks.filter(s => selectedStacks.has(keyOf(s as Row)))
	);

	// Count by status for selected stacks
	const selectedRunning = $derived(selectedInFilter.filter(s => s.status === 'running' || s.status === 'partial' || s.status === 'restarting'));
	const selectedStopped = $derived(selectedInFilter.filter(s => s.status === 'stopped' || s.status === 'not deployed' || s.status === 'created'));

	function toggleSelectAll() {
		if (allFilteredSelected) {
			filteredStacks.forEach(s => selectedStacks.delete(keyOf(s as Row)));
		} else {
			filteredStacks.forEach(s => selectedStacks.add(keyOf(s as Row)));
		}
		selectedStacks = new Set(selectedStacks);
	}

	function selectNone() {
		selectedStacks = new Set();
	}

	function toggleStackSelection(stackName: string) {
		if (selectedStacks.has(stackName)) {
			selectedStacks.delete(stackName);
		} else {
			selectedStacks.add(stackName);
		}
		selectedStacks = new Set(selectedStacks);
	}

	function bulkStart() {
		batchOpTitle = m.stacks_list_batch_starting({ count: selectedStopped.length });
		batchOpOperation = 'start';
		batchOpItems = selectedStopped.map(batchItemOf);
		showBatchOpModal = true;
	}

	function bulkStop() {
		batchOpTitle = m.stacks_list_batch_stopping({ count: selectedRunning.length });
		batchOpOperation = 'stop';
		batchOpItems = selectedRunning.map(batchItemOf);
		showBatchOpModal = true;
	}

	function bulkDown() {
		batchOpTitle = m.stacks_list_batch_bringing_down({ count: selectedRunning.length });
		batchOpOperation = 'down';
		batchOpItems = selectedRunning.map(batchItemOf);
		showBatchOpModal = true;
	}

	function bulkRestart() {
		batchOpTitle = m.stacks_list_batch_restarting({ count: selectedRunning.length });
		batchOpOperation = 'restart';
		batchOpItems = selectedRunning.map(batchItemOf);
		showBatchOpModal = true;
	}

	function bulkRemove() {
		batchOpTitle = m.stacks_list_batch_removing({ count: selectedInFilter.length });
		batchOpOperation = 'remove';
		batchOpItems = selectedInFilter.map(batchItemOf);
		showBatchOpModal = true;
	}

	function handleBatchComplete() {
		selectedStacks = new Set();
		fetchStacks();
	}

	// Expanded rows state - load from localStorage
	const EXPANDED_STORAGE_KEY = 'dockhand-stacks-expanded';
	let expandedStacks = $state<Set<string>>(new Set());

	// Load expanded state from localStorage on init
	function loadExpandedState() {
		try {
			const stored = localStorage.getItem(EXPANDED_STORAGE_KEY);
			if (stored) {
				const parsed = JSON.parse(stored);
				if (Array.isArray(parsed)) {
					expandedStacks = new Set(parsed);
				}
			}
		} catch {
			// Ignore localStorage errors
		}
	}

	// Save expanded state to localStorage
	function saveExpandedState() {
		try {
			localStorage.setItem(EXPANDED_STORAGE_KEY, JSON.stringify(Array.from(expandedStacks)));
		} catch {
			// Ignore localStorage errors
		}
	}

	function toggleExpand(stackName: string) {
		if (expandedStacks.has(stackName)) {
			expandedStacks.delete(stackName);
		} else {
			expandedStacks.add(stackName);
		}
		expandedStacks = new Set(expandedStacks);
		saveExpandedState();
	}

	function expandAll() {
		expandedStacks = new Set(stacks.map((s) => keyOf(s)));
		saveExpandedState();
	}

	function collapseAll() {
		expandedStacks = new Set();
		saveExpandedState();
	}

	// Check if all stacks are expanded
	const allExpanded = $derived(stacks.length > 0 && stacks.every((s) => expandedStacks.has(keyOf(s))));
	const someExpanded = $derived(expandedStacks.size > 0);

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

	// Sync search query to URL for persistence across navigation
	$effect(() => {
		const q = searchQuery;
		const url = new URL($page.url);
		if (q) url.searchParams.set('search', q);
		else url.searchParams.delete('search');
		if (q && searchWildcard) url.searchParams.set('wildcard', '1');
		else url.searchParams.delete('wildcard');
		if (url.toString() !== $page.url.toString()) {
			goto(url.toString(), { replaceState: true, noScroll: true, keepFocus: true });
		}
	});

	// Track last loaded environment to show skeleton on environment change
	let lastLoadedEnvId = $state<number | null>(null);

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
			fetchStacks();
			fetchStats();
			// Multi: assignments come merged per env from the scoped fetch, never one env's map.
			if (!multi) {
				loadScannerSettings();
				loadTags(newEnvId);
			}
		} else if (!env) {
			// No environment - clear data and stop loading
			stacksGuard.abort();
			envId = null;
			stacks = [];
			containerStats = new Map();
			tagsMap = {};
			tagCatalog = [];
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
		fetchScopedStacksOnce.abort();
		fetchStacks();
		fetchStats();
		if (!multi) {
			loadScannerSettings();
			loadTags(envId);
		}
	});

	// True when any stack container shows an update-available (amber) or
	// check-failed (red) indicator — gates the "dismiss indicators" button.
	const hasUpdateIndicators = $derived(
		stacks.some((s) => s.updatesAvailable || (s.newerVersionCount ?? 0) > 0 || (s.coolingDownCount ?? 0) > 0 || (s.pinnedDigestCount ?? 0) > 0) ||
			failedUpdateCheckIds.size > 0
	);
	// While a check runs, the dismiss chip keeps its pre-check counts and space (rendered
	// invisible), so the right-aligned toolbar does not shift as each env reports in.
	let isCheckingUpdates = $state(false);
	type ToolbarCounts = { show: boolean; updates: number; newer: number; cooling: number; pinned: number };
	let frozenToolbar = $state<ToolbarCounts | null>(null);
	function setCheckingUpdates(checking: boolean) {
		// The multi path snapshots from onStart, before it clears the failed set; keep that one.
		if (checking && frozenToolbar) { isCheckingUpdates = true; return; }
		frozenToolbar = checking ? untrack(() => ({ show: hasUpdateIndicators, updates: stackDigestCount, newer: stackNewerVersionCount, cooling: stackCoolingDownCount, pinned: stackPinnedCount })) : null;
		isCheckingUpdates = checking;
	}
	// Counts for the compact dismiss: stacks with a digest update, and total containers
	// with a newer version tag - each shown with its icon, mirroring the containers page.
	const stackDigestCount = $derived(stacks.filter((s) => s.updatesAvailable).length);
	const stackContainerIds = $derived(new Set(stacks.flatMap((s) => (s.containerDetails ?? []).map((c) => c.id))));
	// Containers waiting out the minimum image age, across every stack.
	const stackCoolingDownCount = $derived(
		stacks.reduce((sum, s) => sum + (s.coolingDownCount ?? 0), 0)
	);
	const stackNewerVersionCount = $derived(
		stacks.reduce((sum, s) => sum + (s.newerVersionCount ?? 0), 0)
	);
	// Containers whose pinned digest moved, across every stack - reported, not applied.
	const stackPinnedCount = $derived(
		stacks.reduce((sum, s) => sum + (s.pinnedDigestCount ?? 0), 0)
	);

	// Dismiss both the amber "update available" and red "check failed" indicators.
	// Update-available lives in the shared pending_container_updates table (same
	// one the containers page clears); failed-check state is session-only.
	async function dismissStackUpdates() {
		if (multi) {
			// Clear each scoped env's held updates; an env that fails is reported, the rest clear.
			const failed: string[] = [];
			await Promise.all($environmentScope.map(async (eid) => {
				try {
					const response = await fetch(`/api/containers/pending-updates?env=${eid}`, { method: 'DELETE' });
					if (!response.ok) throw new Error();
				} catch {
					failed.push($environments.find((e) => e.id === eid)?.name ?? String(eid));
				}
			}));
			if (failed.length) toast.error(`${m.containers_list_toast_clear_updates_failed()} (${failed.join(', ')})`);
			failedUpdateCheckIds = new Set();
			failedUpdateCheckErrors = new Map();
			await fetchStacks();
			return;
		}
		const id = $currentEnvironment?.id;
		if (!id) return;
		try {
			const response = await fetch(`/api/containers/pending-updates?env=${id}`, { method: 'DELETE' });
			if (response.ok) {
				failedUpdateCheckIds = new Set();
				failedUpdateCheckErrors = new Map();
				await fetchStacks();
			}
		} catch {
			toast.error(m.containers_list_toast_clear_updates_failed());
		}
	}

	// Fetch one environment's stacks plus the source/git/icon metadata, and fold the git
	// details into the source map. Returns the stack rows and the by-name source/count
	// maps for that environment; shared by the single and multi fetch paths.
	async function fetchStacksForEnv(env: number | null, signal?: AbortSignal): Promise<{
		stacks: ComposeStackInfo[];
		sources: Record<string, any>;
		counts: Record<string, number>;
		icons: Record<string, string>;
		unreachable: boolean;
	} | null> {
		const [stacksRes, sourcesRes, gitStacksRes, iconsRes] = await Promise.all([
			fetch(appendEnvParam('/api/stacks', env), { signal }),
			fetch(appendEnvParam('/api/stacks/sources', env), { signal }),
			fetch(appendEnvParam('/api/git/stacks', env), { signal }),
			fetch(appendEnvParam('/api/container-icons', env), { signal })
		]);
		// Stale environment id (e.g. after a database reset): refresh the list and skip.
		if (stacksRes.status === 404 && env) {
			console.warn(`[Stacks] Got 404 for env ${env}, refreshing environments`);
			clearStaleEnvironment(env);
			environments.refresh();
			return null;
		}
		const safeJson = async (res: Response, fallback: any) => {
			try {
				return await res.json();
			} catch {
				console.warn(`[Stacks] Failed to parse response from ${res.url}`);
				return fallback;
			}
		};
		const dockerStacks = await safeJson(stacksRes, []);
		const sourcesData = await safeJson(sourcesRes, {});
		const gitStacksData = await safeJson(gitStacksRes, []);
		if (gitStacksData?.error) {
			console.error('Git stacks API error:', gitStacksData.error, 'Status:', gitStacksRes.status);
		}
		const sources: Record<string, any> = sourcesData && !sourcesData.error ? sourcesData : {};
		const gits = Array.isArray(gitStacksData) ? gitStacksData : [];
		for (const gs of gits) {
			if (!sources[gs.stackName]) {
				sources[gs.stackName] = { sourceType: 'git', repository: gs.repository, gitStack: gs };
			} else if (sources[gs.stackName].sourceType === 'git') {
				sources[gs.stackName].gitStack = gs;
			}
		}
		const counts: Record<string, number> = {};
		for (const [name, src] of Object.entries(sources as Record<string, { envVarCount?: number }>)) {
			if (src && typeof src.envVarCount === 'number' && src.envVarCount > 0) counts[name] = src.envVarCount;
		}
		return {
			stacks: Array.isArray(dockerStacks) ? dockerStacks : [],
			sources,
			counts,
			icons: iconsRes.ok ? await iconsRes.json() : {},
			unreachable: stacksRes.headers.get('X-Dockhand-Env-Error') === 'unreachable'
		};
	}

	const stacksGuard = createEnvFetchGuard();

	async function fetchStacks() {
		if (multi) return fetchScopedStacksOnce();
		// A slow load for env A must not repaint the list after a switch to env B.
		const token = stacksGuard.begin(envId);
		// The same env already loading: it finishes, then loads once more (see the guard).
		if (!token) return;
		// Show loading skeleton on initial load or when environment changes, but not on refreshes
		if (lastLoadedEnvId !== envId) {
			loading = true;
		}
		const cacheKey = viewScopeKey([], envId);
		try {
			const res = await fetchStacksForEnv(envId, token.signal);
			if (!res) return;
			// The scope can flip to multi, or the env can change, while this single-env fetch
			// is in flight; do not clobber the newer view with this environment's data.
			if (multi || stacksGuard.isStale(token)) return;
			iconOverrides = res.icons;
			stackSources = res.sources;
			stacks = res.stacks;
			stackEnvVarCounts = res.counts;
			scopeFailed = [];
			viewCache.set(cacheKey, { rows: res.stacks, failed: [], sources: res.sources, counts: res.counts, tags: {}, icons: res.icons });
		} catch (error) {
			if (error instanceof DOMException && error.name === 'AbortError') return;
			console.error('Failed to fetch stacks:', error);
			toast.error(m.stacks_list_toast_load_failed());
		} finally {
			if (!stacksGuard.isStale(token)) {
				loading = false;
				lastLoadedEnvId = envId;
			}
			if (stacksGuard.end(token)) void fetchStacks();
		}
	}

	// Fetch stacks for every environment in scope and show them together. Source and
	// env-var maps are keyed by the row key (env + name) so same-named stacks on two
	// hosts keep their own source; icons merge (icon override ids do not collide).
	// Docker events and scope changes can fire faster than a whole scope loads: one load
	// at a time, the rest coalesce into one more, so an older load never lands last.
	const fetchScopedStacksOnce = singleFlight(fetchScopedStacks);
	interface StackExtras {
		sources: Record<string, any>;
		counts: Record<string, number>;
		tags: Record<string, number[]>;
		icons: Record<string, string>;
	}
	const newStackExtras = (): StackExtras => ({ sources: {}, counts: {}, tags: {}, icons: {} });

	/** One environment's stacks; its sources, env-var counts, tags and icons go into `into`, keyed by row key. */
	async function loadStackEnv(id: number, into: StackExtras, signal?: AbortSignal): Promise<ComposeStackInfo[]> {
		const res = await fetchStacksForEnv(id, signal);
		if (!res) return [];
		// An unreachable daemon answers 200 with this header; throw so the env
		// lands in `failed` instead of looking like a host with no stacks.
		if (res.unreachable) throw new Error('unreachable');
		for (const [name, src] of Object.entries(res.sources)) into.sources[rowKeyOf(true, id, name)] = src;
		for (const [name, c] of Object.entries(res.counts)) into.counts[rowKeyOf(true, id, name)] = c;
		// Stack tag assignments are per-env; key them by the row key so the
		// per-row tag chips and editor read the right environment's tags.
		try {
			const tagRes = await fetch(appendEnvParam('/api/stack-tags', id), { signal });
			if (tagRes.ok) {
				const perEnv = (await tagRes.json()) as Record<string, number[]>;
				for (const [name, ids] of Object.entries(perEnv)) into.tags[rowKeyOf(true, id, name)] = ids;
			}
		} catch { /* one env's tags failing must not sink the rest */ }
		// Icon overrides are per env and container name; key them like the rows.
		for (const [name, icon] of Object.entries(res.icons)) into.icons[rowKeyOf(true, id, name)] = icon;
		return res.stacks;
	}

	// A container change on one host refetches that host's stacks only and swaps them in.
	// When each env's last per-host refetch started: a full load that started earlier must not
	// write its older rows over them.
	const envRefetchStartedAt = new Map<number, number>();
	// The scope the last full load was for; a load for another scope shows the skeleton.
	let lastScopedLoadKey: string | null = cachedView ? viewScopeKey($environmentScope, $currentEnvironment?.id) : null;

	/** A row-key map without the given environments' entries. */
	function omitEnvKeys<V>(map: Record<string, V>, envIds: number[]): Record<string, V> {
		if (envIds.length === 0) return map;
		const keep = pickEnvKeys(map, envIds);
		return Object.fromEntries(Object.entries(map).filter(([k]) => !(k in keep)));
	}

	async function refetchScopedStackEnvs(ids: number[]) {
		const wanted = ids.filter((id) => $environmentScope.includes(id));
		if (!multi || wanted.length === 0) return;
		const startedAt = performance.now();
		const extras = newStackExtras();
		const merged = await fetchScopedResource<ComposeStackInfo>(wanted, (id) => loadStackEnv(id, extras), (s) => s.name);
		if (!multi) return;
		const next = replaceEnvRows({ rows: stacks, failed: scopeFailed }, { envIds: wanted, rows: merged.rows as Row[], failed: merged.failed }, $environmentScope);
		stacks = next.rows;
		scopeFailed = next.failed;
		stackSources = replaceEnvKeys(stackSources, wanted, extras.sources);
		stackEnvVarCounts = replaceEnvKeys(stackEnvVarCounts, wanted, extras.counts);
		tagsMap = replaceEnvKeys(tagsMap, wanted, extras.tags);
		iconOverrides = replaceEnvKeys(iconOverrides, wanted, extras.icons);
		for (const id of wanted) envRefetchStartedAt.set(id, startedAt);
	}

	async function fetchScopedStacks(signal?: AbortSignal) {
		const cacheKey = viewScopeKey($environmentScope, envId);
		const loadStartedAt = performance.now();
		// Hosts refetched after this load started show newer rows than it reads: keep those.
		const newerEnvs = () => $environmentScope.filter((id) => (envRefetchStartedAt.get(id) ?? -1) > loadStartedAt);
		// Background refreshes keep the rows on screen; a new scope or an empty list shows the skeleton.
		if (stacks.length === 0 || cacheKey !== lastScopedLoadKey) loading = true;
		try {
			const extras = newStackExtras();
			const { sources: mergedSources, counts: mergedCounts, tags: mergedTags, icons: mergedIcons } = extras;
			const merged = await fetchScopedResource<ComposeStackInfo>(
				$environmentScope,
				(id) => loadStackEnv(id, extras, signal),
				(s) => s.name,
				signal,
				(partial, pending) => {
					if (!multi || signal?.aborted) return;
					const newer = newerEnvs();
					const done = partial.rows.filter((r) => !newer.includes((r as Row).envId as number)) as Row[];
					stacks = progressiveRows(done, stacks, [...pending, ...newer]);
					// Keep what is on screen for the envs still loading or refetched meanwhile;
					// the final write replaces the rest.
					const merge = <V,>(shown: Record<string, V>, loaded: Record<string, V>) => ({ ...shown, ...omitEnvKeys(loaded, newer) });
					stackSources = merge(stackSources, mergedSources);
					stackEnvVarCounts = merge(stackEnvVarCounts, mergedCounts);
					tagsMap = merge(tagsMap, mergedTags);
					iconOverrides = merge(iconOverrides, mergedIcons);
					scopeFailed = [...partial.failed.filter((f) => !newer.includes(f.envId)), ...scopeFailed.filter((f) => newer.includes(f.envId))];
					loading = false;
				}
			);
			if (!multi || signal?.aborted) return;
			const newer = newerEnvs();
			const final = keepNewerEnvs({ rows: merged.rows as Row[], failed: merged.failed }, { rows: stacks, failed: scopeFailed }, newer, $environmentScope);
			const keep = <V,>(loaded: Record<string, V>, shown: Record<string, V>) => replaceEnvKeys(loaded, newer, pickEnvKeys(shown, newer));
			stacks = final.rows;
			stackSources = keep(mergedSources, stackSources);
			stackEnvVarCounts = keep(mergedCounts, stackEnvVarCounts);
			tagsMap = keep(mergedTags, tagsMap);
			iconOverrides = keep(mergedIcons, iconOverrides);
			scopeFailed = final.failed;
			lastScopedLoadKey = cacheKey;
			viewCache.set(cacheKey, { rows: final.rows, failed: final.failed, sources: stackSources, counts: stackEnvVarCounts, tags: tagsMap, icons: iconOverrides });
			// The catalogue is global; load it once so the picker and chips can resolve ids.
			if (!tagsLoaded) await loadTagCatalog();
		} catch (error) {
			console.error('Failed to fetch stacks across environments:', error);
			toast.error(m.stacks_list_toast_load_failed());
		} finally {
			loading = false;
		}
	}

	// Source lookup is keyed by the row key (env-qualified in the multi view) so two
	// stacks sharing a name on different hosts never read each other's source. Callers
	// pass the stack row; a bare name is accepted for the single view.
	function sourceKeyFor(stack: Row | string): string {
		if (typeof stack === 'string') return stack; // single view only: multi keys carry the env
		return keyOf(stack);
	}
	function getStackSource(stack: Row | string) {
		return stackSources[sourceKeyFor(stack)] || { sourceType: 'external' };
	}
	/** Source for a stack by name in a specific environment (the edit/view modal path). */
	function getStackSourceInEnv(name: string, env: number | null) {
		const key = multi ? rowKeyOf(true, env, name) : name;
		return stackSources[key] || { sourceType: 'external' };
	}

	function getStackSystemType(stack: ComposeStackInfo): 'dockhand' | 'hawser' | null {
		if (!stack.containerDetails) return null;
		for (const c of stack.containerDetails) {
			const img = (c.image || '').toLowerCase();
			if (img.includes('fnsys/dockhand') || /(?:^|\/)dockhand(?::|$)/.test(img)) return 'dockhand';
			if (img.includes('finsys/hawser') || img.includes('ghcr.io/finsys/hawser')) return 'hawser';
		}
		return null;
	}

	function getDisplayStatus(stack: Row): string {
		if (stack.status === 'created' && getStackSource(stack).sourceType === 'git') {
			return 'not deployed';
		}
		return stack.status;
	}

	async function openGitModal(gitStack?: any, stackName?: string | null, isUntracked = false, env: number | null = multi ? null : envId) {
		editingGitStack = gitStack || null;
		// The environment the git operation targets: an existing git stack carries its
		// own, otherwise the convert/create path passes the row's env.
		editingGitStackEnvId = gitStack?.environmentId ?? env;
		convertingStackName = isUntracked ? null : stackName || null;
		untrackedStackName = isUntracked ? stackName || null : null;
		// Fetch repositories and credentials before opening modal
		try {
			const [reposRes, credsRes] = await Promise.all([
				fetch('/api/git/repositories'),
				fetch('/api/git/credentials')
			]);
			gitRepositories = await reposRes.json();
			gitCredentials = await credsRes.json();
		} catch (error) {
			console.error('Failed to fetch git data:', error);
			gitRepositories = [];
			gitCredentials = [];
		}
		showGitModal = true;
	}

	async function convertGitStackToLocal(stackName: string, gitStackId: number) {
		operationError = null;
		try {
			const response = await fetch(appendEnvParam(`/api/git/stacks/${gitStackId}/detach`, multi ? editingGitStackEnvId : envId), {
				method: 'POST'
			});

			if (!response.ok) {
				let errorMsg = m.stacks_git_error_convert_local_failed();
				try {
					const data = await response.json();
					errorMsg = data.error || errorMsg;
				} catch {
					// ignore parse errors
				}
				showErrorDialog(m.stacks_git_error_convert_title({ name: stackName }), errorMsg);
				return;
			}

			toast.success(m.stacks_git_toast_convert_local_success({ name: stackName }));
			showGitModal = false;
			editingGitStack = null;
			await fetchStacks();
		} catch (error) {
			console.error('Failed to convert stack to local source:', error);
			const errorMsg = error instanceof Error ? error.message : m.stacks_git_error_convert_local_failed();
			showErrorDialog(m.stacks_git_error_convert_title({ name: stackName }), errorMsg);
		}
	}

	async function convertLocalStackToGit(stackName: string) {
		const isUntracked = getStackSourceInEnv(stackName, editingStackEnvId).sourceType === 'external';
		operationError = null;
		showEditModal = false;
		editingStackName = '';
		// Let the edit dialog finish closing (its focus/escape layer) before opening the
		// git dialog, so a dropdown-item selection inside it does not dismiss the new one.
		await tick();
		await openGitModal(null, stackName, isUntracked, editingStackEnvId);
	}

	async function startStack(name: string, env: number | null = multi ? null : envId) {
		operationError = null;
		stackActionLoading = multi ? rowKeyOf(true, env, name) : name;
		startComposeOutput(m.stacks_list_output_starting({ name }), name, 'start', env);
		try {
			const response = await fetch(appendEnvParam(`/api/stacks/${encodeURIComponent(name)}/start`, env), { method: 'POST' });
			const data = await readJobResponse(response, appendComposeOutputLine);
			finishComposeOutput(
				typeof data.output === 'string' ? data.output : undefined,
				Boolean(data.success),
				typeof data.exitCode === 'number' ? data.exitCode : undefined,
				typeof data.error === 'string' ? data.error : undefined
			);
			if (!data.success) {
				toast.error(m.containers_list_toast_start_failed({ name }));
				return;
			}
			toast.success(m.containers_list_toast_started({ name }));
			await fetchStacks();
		} catch (error) {
			console.error('Failed to start stack:', error);
			const errorMsg = error instanceof Error ? error.message : m.stacks_list_error_start();
			finishComposeOutput(undefined, false, undefined, errorMsg);
			toast.error(m.containers_list_toast_start_failed({ name }));
		} finally {
			stackActionLoading = null;
		}
	}

	async function stopStack(name: string, env: number | null = multi ? null : envId) {
		operationError = null;
		stackActionLoading = multi ? rowKeyOf(true, env, name) : name;
		startComposeOutput(m.stacks_list_output_stopping({ name }), name, 'stop', env);
		try {
			const response = await fetch(appendEnvParam(`/api/stacks/${encodeURIComponent(name)}/stop`, env), { method: 'POST' });
			const data = await readJobResponse(response, appendComposeOutputLine);
			finishComposeOutput(
				typeof data.output === 'string' ? data.output : undefined,
				Boolean(data.success),
				typeof data.exitCode === 'number' ? data.exitCode : undefined,
				typeof data.error === 'string' ? data.error : undefined
			);
			if (!data.success) {
				toast.error(m.containers_list_toast_stop_failed({ name }));
				return;
			}
			toast.success(m.containers_list_toast_stopped({ name }));
			await fetchStacks();
		} catch (error) {
			console.error('Failed to stop stack:', error);
			const errorMsg = error instanceof Error ? error.message : m.stacks_list_error_stop();
			finishComposeOutput(undefined, false, undefined, errorMsg);
			toast.error(m.containers_list_toast_stop_failed({ name }));
		} finally {
			stackActionLoading = null;
		}
	}

	async function restartStack(name: string, mode: 'restart' | 'ordered' | 'recreate' = 'restart', env: number | null = multi ? null : envId) {
		operationError = null;
		stackActionLoading = multi ? rowKeyOf(true, env, name) : name;
		startComposeOutput(mode === 'recreate' ? m.stacks_list_output_recreating({ name }) : m.stacks_list_output_restarting({ name }), name, 'restart', env);
		try {
			let url = appendEnvParam(`/api/stacks/${encodeURIComponent(name)}/restart`, env);
			if (mode === 'recreate' || mode === 'ordered') {
				url += (url.includes('?') ? '&' : '?') + `mode=${mode}`;
			}
			const response = await fetch(url, { method: 'POST' });
			const data = await readJobResponse(response, appendComposeOutputLine);
			finishComposeOutput(
				typeof data.output === 'string' ? data.output : undefined,
				Boolean(data.success),
				typeof data.exitCode === 'number' ? data.exitCode : undefined,
				typeof data.error === 'string' ? data.error : undefined
			);
			if (!data.success) {
				// The reason is now in the output modal's log; a toast points the user to it
				// without a second, redundant error dialog stacked over the same modal.
				toast.error(m.containers_list_toast_restart_failed({ name }));
				return;
			}
			toast.success(mode === 'recreate' ? m.stacks_list_toast_recreated({ name }) : m.containers_list_toast_restarted({ name }));
			await fetchStacks();
		} catch (error) {
			console.error('Failed to restart stack:', error);
			const errorMsg = error instanceof Error ? error.message : m.stacks_list_error_restart();
			finishComposeOutput(undefined, false, undefined, errorMsg);
			toast.error(m.containers_list_toast_restart_failed({ name }));
		} finally {
			stackActionLoading = null;
		}
	}

	async function redeployStack(name: string, options: { pull: boolean; respectPullPolicy?: boolean; build: boolean; pullBase?: boolean; forceRecreate: boolean }, env: number | null = multi ? null : envId) {
		operationError = null;
		stackActionLoading = multi ? rowKeyOf(true, env, name) : name;
		startComposeOutput(m.stacks_list_output_redeploying({ name }), name, 'deploy', env);
		// Record which redeploy options were chosen so the log shows them (they are not
		// otherwise visible once the popover closes).
		const chosen = [
			options.pull && m.stacks_list_output_option_pull(),
			options.respectPullPolicy && m.stacks_redeploy_respect_pull_policy(),
			options.build && m.stacks_list_output_option_build(),
			options.pullBase && m.stacks_redeploy_pull_base_images(),
			options.forceRecreate && m.stacks_list_output_option_force_recreate()
		].filter(Boolean);
		appendComposeOutputLine(m.stacks_list_output_options({ options: chosen.length ? chosen.join(', ') : m.stacks_list_output_option_none() }));
		try {
			const response = await fetch(appendEnvParam(`/api/stacks/${encodeURIComponent(name)}/deploy`, env), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(options)
			});
			const data = await readJobResponse(response, appendComposeOutputLine);
			finishComposeOutput(
				typeof data.output === 'string' ? data.output : undefined,
				Boolean(data.success),
				typeof data.exitCode === 'number' ? data.exitCode : undefined,
				typeof data.error === 'string' ? data.error : undefined
			);
			if (!data.success) {
				// The compose output window carries the full log (incl. the failure reason)
				// plus the failed status, so a separate error dialog would duplicate it.
				toast.error(m.stacks_list_toast_redeploy_failed({ name }));
				return;
			}
			toast.success(m.stacks_list_toast_redeployed({ name }));
			await fetchStacks();
		} catch (error) {
			console.error('Failed to redeploy stack:', error);
			const errorMsg = error instanceof Error ? error.message : m.stacks_list_error_redeploy();
			// A throw before any output streams would otherwise leave the window with
			// only the Options line and a red status, so put the error text in it.
			finishComposeOutput(undefined, false, undefined, errorMsg);
			toast.error(m.stacks_list_toast_redeploy_failed({ name }));
		} finally {
			stackActionLoading = null;
		}
	}

	async function downStack(name: string, env: number | null = multi ? null : envId) {
		operationError = null;
		stackActionLoading = multi ? rowKeyOf(true, env, name) : name;
		stackDownLoading = multi ? rowKeyOf(true, env, name) : name;
		startComposeOutput(m.stacks_list_output_bringing_down({ name }), name, 'down', env);
		try {
			const response = await fetch(appendEnvParam(`/api/stacks/${encodeURIComponent(name)}/down`, env), { method: 'POST' });
			const data = await readJobResponse(response, appendComposeOutputLine);
			finishComposeOutput(
				typeof data.output === 'string' ? data.output : undefined,
				Boolean(data.success),
				typeof data.exitCode === 'number' ? data.exitCode : undefined,
				typeof data.error === 'string' ? data.error : undefined
			);
			if (!data.success) {
				toast.error(m.stacks_list_toast_down_failed({ name }));
				return;
			}
			toast.success(m.stacks_list_toast_brought_down({ name }));
			await fetchStacks();
		} catch (error) {
			console.error('Failed to bring down stack:', error);
			const errorMsg = error instanceof Error ? error.message : m.stacks_list_error_down();
			finishComposeOutput(undefined, false, undefined, errorMsg);
			toast.error(m.stacks_list_toast_down_failed({ name }));
		} finally {
			stackActionLoading = null;
			stackDownLoading = null;
		}
	}

	function viewStackLogs(stack: Row) {
		// Navigate to logs page with all containers from the stack (grouped mode)
		// Use containerDetails for full info, or fall back to containers (which is already string[])
		const containerIds = stack.containerDetails
			?.map(c => c.id)
			.filter((id): id is string => !!id)
			.join(',') || stack.containers?.filter(Boolean).join(',');
		if (containerIds) {
			openOnEnv(`${base}/logs?containers=${containerIds}&stack=${encodeURIComponent(stack.name)}`, envOf(stack));
		}
	}

	async function removeStack(name: string, opts: { deleteFiles: boolean; deleteVolumes: boolean }, env: number | null = multi ? null : envId) {
		operationError = null;
		try {
			const params = `force=true${opts.deleteVolumes ? '&volumes=true' : ''}${opts.deleteFiles ? '' : '&files=false'}`;
			const response = await fetch(appendEnvParam(`/api/stacks/${encodeURIComponent(name)}?${params}`, env), { method: 'DELETE' });
			if (!response.ok) {
				const data = await response.json();
				const errorMsg = data.error || m.stacks_list_error_remove();
				showErrorDialog(m.containers_list_toast_remove_failed({ name }), errorMsg);
				return;
			}
			const data = await response.json().catch(() => ({}));
			if (data?.warning) {
				toast.warning(opts.deleteVolumes ? m.stacks_list_toast_removed_warning({ name }) : m.stacks_list_toast_removed_warning_novolumes({ name }));
			} else {
				const bits = [opts.deleteFiles ? m.stacks_list_removed_files_deleted() : m.stacks_list_removed_files_kept(), ...(opts.deleteVolumes ? [m.stacks_list_removed_volumes_deleted()] : [])];
				toast.success(m.stacks_list_toast_removed({ name, details: bits.join(', ') }));
			}
			await fetchStacks();
		} catch (error) {
			console.error('Failed to remove stack:', error);
			const errorMsg = error instanceof Error ? error.message : m.stacks_list_error_remove();
			showErrorDialog(m.containers_list_toast_remove_failed({ name }), errorMsg);
		}
	}

	function editStack(stack: Row) {
		editingStackName = stack.name;
		editingStackEnvId = envOf(stack);
		editingStackOwn = !!stack.ownStack;
		stackModalReadonly = false;
		showEditModal = true;
	}

	function viewGitStack(stack: Row) {
		editingStackName = stack.name;
		editingStackEnvId = envOf(stack);
		stackModalReadonly = true;
		const src = getStackSource(stack);
		// Effective branch: per-stack override wins, else repository default
		// (shared with the server-side resolver in src/lib/git-stack-branch.ts).
		const eff = effectiveStackBranch(src?.gitStack ?? null, src?.repository ?? undefined);
		stackModalGitInfo = {
			commit: src?.gitStack?.lastCommit || undefined,
			url: src?.repository?.url || undefined,
			branch: eff.branch
		};
		showEditModal = true;
	}

	function getStatusClasses(status: string): string {
		const base = 'text-xs px-1.5 py-0.5 rounded-sm font-medium inline-flex items-center gap-1 w-[6rem] justify-center shadow-sm whitespace-nowrap';
		switch (status.toLowerCase()) {
			case 'running':
				return `${base} bg-emerald-200 dark:bg-emerald-800 text-emerald-900 dark:text-emerald-100`;
			case 'stopped':
				return `${base} bg-red-200 dark:bg-red-800 text-red-900 dark:text-red-100`;
			case 'partial':
				return `${base} bg-amber-200 dark:bg-amber-800 text-amber-900 dark:text-amber-100`;
			case 'restarting':
				return `${base} bg-orange-200 dark:bg-orange-800 text-orange-900 dark:text-orange-100`;
			case 'created':
				return `${base} bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-slate-100`;
			case 'not deployed':
				return `${base} bg-violet-200 dark:bg-violet-800 text-violet-900 dark:text-violet-100`;
			default:
				return `${base} bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-slate-100`;
		}
	}

	// Text shown for a stack status or container state; the raw value stays in use for
	// logic and styling, and an unknown value is shown as it is.
	function getStatusLabel(status: string): string {
		switch (status.toLowerCase()) {
			case 'running':
				return m.containers_list_state_running();
			case 'stopped':
				return m.stacks_list_status_stopped();
			case 'partial':
				return m.stacks_list_status_partial();
			case 'restarting':
				return m.containers_list_state_restarting();
			case 'created':
				return m.containers_list_state_created();
			case 'not deployed':
				return m.stacks_list_status_not_deployed();
			case 'paused':
				return m.containers_list_state_paused();
			case 'exited':
				return m.containers_list_state_exited();
			case 'dead':
				return m.containers_list_state_dead();
			default:
				return status;
		}
	}

	function getHealthLabel(health: string): string {
		switch (health) {
			case 'healthy':
				return m.containers_list_health_healthy();
			case 'unhealthy':
				return m.containers_list_health_unhealthy();
			case 'starting':
				return m.containers_list_health_starting();
			default:
				return health;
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

	// Container actions
	let containerActionLoading = $state<string | null>(null);

	async function startContainer(containerId: string, e: Event | null, env: number | null = multi ? null : envId) {
		const ck = cardKey(env, containerId);
		e?.stopPropagation();
		operationError = null;
		containerActionLoading = ck;
		try {
			const response = await fetch(appendEnvParam(`/api/containers/${containerId}/start`, env), { method: 'POST' });
			if (!response.ok) {
				const data = await response.json();
				const errorMsg = data.error || m.containers_list_error_start();
				operationError = { id: ck, message: errorMsg };
				toast.error(errorMsg);
				clearErrorAfterDelay(ck);
				return;
			}
			toast.success(m.stacks_list_toast_container_started());
			await fetchStacks();
		} catch (error) {
			console.error('Failed to start container:', error);
			const errorMsg = error instanceof Error ? error.message : m.containers_list_error_start();
			operationError = { id: ck, message: errorMsg };
			toast.error(errorMsg);
			clearErrorAfterDelay(ck);
		} finally {
			containerActionLoading = null;
		}
	}

	async function stopContainer(containerId: string, env: number | null = multi ? null : envId) {
		const ck = cardKey(env, containerId);
		operationError = null;
		containerActionLoading = ck;
		try {
			const response = await fetch(appendEnvParam(`/api/containers/${containerId}/stop`, env), { method: 'POST' });
			if (!response.ok) {
				const data = await response.json();
				const errorMsg = data.error || m.containers_list_error_stop();
				operationError = { id: ck, message: errorMsg };
				toast.error(errorMsg);
				clearErrorAfterDelay(ck);
				return;
			}
			toast.success(m.stacks_list_toast_container_stopped());
			await fetchStacks();
		} catch (error) {
			console.error('Failed to stop container:', error);
			const errorMsg = error instanceof Error ? error.message : m.containers_list_error_stop();
			operationError = { id: ck, message: errorMsg };
			toast.error(errorMsg);
			clearErrorAfterDelay(ck);
		} finally {
			containerActionLoading = null;
		}
	}

	async function restartContainer(containerId: string, env: number | null = multi ? null : envId) {
		const ck = cardKey(env, containerId);
		operationError = null;
		containerActionLoading = ck;
		try {
			const response = await fetch(appendEnvParam(`/api/containers/${containerId}/restart`, env), { method: 'POST' });
			if (!response.ok) {
				const data = await response.json();
				const errorMsg = data.error || m.containers_list_error_restart();
				operationError = { id: ck, message: errorMsg };
				toast.error(errorMsg);
				clearErrorAfterDelay(ck);
				return;
			}
			toast.success(m.stacks_list_toast_container_restarted());
			await fetchStacks();
		} catch (error) {
			console.error('Failed to restart container:', error);
			const errorMsg = error instanceof Error ? error.message : m.containers_list_error_restart();
			operationError = { id: ck, message: errorMsg };
			toast.error(errorMsg);
			clearErrorAfterDelay(ck);
		} finally {
			containerActionLoading = null;
		}
	}

	async function pauseContainer(containerId: string, env: number | null = multi ? null : envId) {
		const ck = cardKey(env, containerId);
		operationError = null;
		containerActionLoading = ck;
		try {
			const response = await fetch(appendEnvParam(`/api/containers/${containerId}/pause`, env), { method: 'POST' });
			if (!response.ok) {
				const data = await response.json();
				const errorMsg = data.error || m.containers_list_error_pause();
				operationError = { id: ck, message: errorMsg };
				toast.error(errorMsg);
				clearErrorAfterDelay(ck);
				return;
			}
			toast.success(m.stacks_list_toast_container_paused());
			await fetchStacks();
		} catch (error) {
			console.error('Failed to pause container:', error);
			const errorMsg = error instanceof Error ? error.message : m.containers_list_error_pause();
			operationError = { id: ck, message: errorMsg };
			toast.error(errorMsg);
			clearErrorAfterDelay(ck);
		} finally {
			containerActionLoading = null;
		}
	}

	async function unpauseContainer(containerId: string, e: Event, env: number | null = multi ? null : envId) {
		const ck = cardKey(env, containerId);
		e.stopPropagation();
		operationError = null;
		containerActionLoading = ck;
		try {
			const response = await fetch(appendEnvParam(`/api/containers/${containerId}/unpause`, env), { method: 'POST' });
			if (!response.ok) {
				const data = await response.json();
				const errorMsg = data.error || m.containers_list_error_unpause();
				operationError = { id: ck, message: errorMsg };
				toast.error(errorMsg);
				clearErrorAfterDelay(ck);
				return;
			}
			toast.success(m.stacks_list_toast_container_unpaused());
			await fetchStacks();
		} catch (error) {
			console.error('Failed to unpause container:', error);
			const errorMsg = error instanceof Error ? error.message : m.containers_list_error_unpause();
			operationError = { id: ck, message: errorMsg };
			toast.error(errorMsg);
			clearErrorAfterDelay(ck);
		} finally {
			containerActionLoading = null;
		}
	}

	async function removeContainer(containerId: string, env: number | null = multi ? null : envId) {
		const ck = cardKey(env, containerId);
		operationError = null;
		containerActionLoading = ck;
		try {
			const response = await fetch(appendEnvParam(`/api/containers/${containerId}?force=true`, env), { method: 'DELETE' });
			if (!response.ok) {
				const data = await response.json();
				const errorMsg = data.error || m.containers_list_error_remove();
				operationError = { id: ck, message: errorMsg };
				toast.error(errorMsg);
				clearErrorAfterDelay(ck);
				return;
			}
			toast.success(m.stacks_list_toast_container_removed());
			await fetchStacks();
		} catch (error) {
			console.error('Failed to remove container:', error);
			const errorMsg = error instanceof Error ? error.message : m.containers_list_error_remove();
			operationError = { id: ck, message: errorMsg };
			toast.error(errorMsg);
			clearErrorAfterDelay(ck);
		} finally {
			containerActionLoading = null;
		}
	}

	function inspectContainer(containerId: string, containerName: string, env: number | null = multi ? null : envId) {
		inspectContainerId = containerId;
		inspectContainerName = containerName;
		containerActionEnvId = env;
		showInspectModal = true;
	}

	/** A container of the listed stacks, by id (and environment in the multi view). */
	function findStackContainer(containerId: string, env: number | null): StackContainer | undefined {
		for (const s of stacks) {
			if (multi && envOf(s) !== env) continue;
			const c = s.containerDetails?.find((d) => d.id === containerId);
			if (c) return c;
		}
		return undefined;
	}

	function editContainer(containerId: string, ownContainer = false, env: number | null = multi ? null : envId) {
		editContainerId = containerId;
		editOwnContainer = ownContainer;
		containerActionEnvId = env;
		showEditContainerModal = true;
	}

	function browseFiles(containerId: string, containerName: string, env: number | null = multi ? null : envId) {
		fileBrowserContainerId = containerId;
		fileBrowserContainerName = containerName;
		containerActionEnvId = env;
		showFileBrowserModal = true;
	}

	function getHealthClasses(health: string | undefined): string {
		switch (health) {
			case 'healthy':
				return 'text-emerald-500';
			case 'unhealthy':
				return 'text-red-500';
			case 'starting':
				return 'text-amber-500';
			default:
				return 'text-muted-foreground';
		}
	}

	function getContainerStateCounts(stack: ComposeStackInfo): Record<string, number> {
		const counts: Record<string, number> = {};
		if (stack.containerDetails) {
			for (const container of stack.containerDetails) {
				const state = container.state.toLowerCase();
				counts[state] = (counts[state] || 0) + 1;
			}
		}
		return counts;
	}

	function getStackNetworkCount(stack: ComposeStackInfo): number {
		if (!stack.containerDetails) return 0;
		const uniqueNetworks = new Set<string>();
		for (const container of stack.containerDetails) {
			for (const network of container.networks) {
				uniqueNetworks.add(network.name);
			}
		}
		return uniqueNetworks.size;
	}

	function getStackVolumeCount(stack: ComposeStackInfo): number {
		if (!stack.containerDetails) return 0;
		return stack.containerDetails.reduce((sum, c) => sum + c.volumeCount, 0);
	}

	// Handle tab visibility changes (e.g., user switches back from another tab)
	function handleVisibilityChange() {
		if (document.visibilityState === 'visible' && (multi || envId)) {
			fetchStacks();
			fetchStats();
		}
	}

	// Deep-link from the command palette: ?expand=<name> filters to that stack and expands
	// it, mirroring a click on the stack name. Handled in afterNavigate (not just onMount)
	// so it also fires when a goto lands on the already-mounted stacks page (same-route
	// navigation does not remount). Guard on the last-applied value so an unrelated
	// navigation (that keeps the param in the URL) doesn't re-apply it.
	let lastAppliedExpand: string | null = null;
	afterNavigate(() => {
		const expandName = $page.url.searchParams.get('expand');
		if (expandName && expandName !== lastAppliedExpand) {
			lastAppliedExpand = expandName;
			searchInput = expandName;
			searchQuery = expandName;
			pendingExpand = expandName;
			const envParam = Number($page.url.searchParams.get('env'));
			pendingExpandEnv = Number.isInteger(envParam) && envParam > 0 ? envParam : null;
		}
	});
	// Expands once the named stack's rows are listed (in multi, every environment's).
	let pendingExpand = $state<string | null>(null);
	// In multi a link may name the stack's environment: expand that one, not every namesake.
	let pendingExpandEnv: number | null = null;
	$effect(() => {
		if (!pendingExpand) return;
		const keys = stacks
			.filter((s) => s.name === pendingExpand && (!multi || pendingExpandEnv === null || s.envId === pendingExpandEnv))
			.map((s) => keyOf(s));
		if (keys.length === 0) return;
		pendingExpand = null;
		expandedStacks = new Set([...expandedStacks, ...keys]);
		saveExpandedState();
	});

	onMount(() => {
		loadExpandedState();
		loadLayoutMode();

		// Initial fetch is handled by $effect - no need to duplicate here

		// Listen for tab visibility changes to refresh when user returns
		document.addEventListener('visibilitychange', handleVisibilityChange);
		document.addEventListener('resume', handleVisibilityChange);

		// Stacks are identified by their containers' labels, so container changes from every
		// environment drive the refresh; after a reconnect changes may have been missed.
		unsubscribeContainerChange = onContainerChange((change) => {
			if (change === null) {
				if (multi || envId) { fetchStacks(); fetchStats(); }
			} else if (affectsContainerList(change.action)) changeRefresh.push(change.envId);
		});

		// Refresh stacks every 30 seconds (use module-scope vars for cleanup)
		stacksInterval = setInterval(() => {
			if (multi || envId) fetchStacks();
		}, 30000);

		// Refresh stats every 5 seconds (faster for resource monitoring)
		statsInterval = setInterval(() => {
			if (envId || multi) fetchStats();
		}, 5000);

		// Note: In Svelte 5, cleanup must be in onDestroy, not returned from onMount
	});

	// Cleanup on component destroy
	onDestroy(() => {
		// A load in flight must not finish, or run once more, after the page is gone.
		stacksGuard.abort();
		fetchScopedStacksOnce.abort();
		// Clear pending inline-error dismiss timers
		pendingTimeouts.forEach(clearTimeout);
		pendingTimeouts = [];

		// Clear polling intervals
		if (stacksInterval) {
			clearInterval(stacksInterval);
			stacksInterval = null;
		}
		if (statsInterval) {
			clearInterval(statsInterval);
			statsInterval = null;
		}

		// Stop following container changes
		changeRefresh.cancel();
		if (unsubscribeContainerChange) {
			unsubscribeContainerChange();
			unsubscribeContainerChange = null;
		}

		document.removeEventListener('visibilitychange', handleVisibilityChange);
		document.removeEventListener('resume', handleVisibilityChange);
		document.removeEventListener('mousemove', handleWidthResize);
		document.removeEventListener('mouseup', stopWidthResize);

		// Abort any in-flight stats stream
		statsAbortController?.abort();
	});
</script>

<div class="flex-1 min-h-0 flex flex-col gap-3 overflow-hidden">
	<div class="shrink-0 flex flex-wrap justify-between items-start gap-3 min-h-8">
		<PageHeader icon={Layers} title={m.stacks_list_title()} count={filteredStacks.length} total={stacks.length} countClass="min-w-20" class="shrink-0">
			{#if stacks.length > 0}
				<button
					type="button"
					onclick={allExpanded ? collapseAll : expandAll}
					class="inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded-full border border-border hover:border-foreground/30 hover:shadow-sm transition-all cursor-pointer text-muted-foreground hover:text-foreground"
					title={allExpanded ? m.stacks_list_collapse_all() : m.stacks_list_expand_all()}
				>
					{#if allExpanded}
						<ChevronsDownUp class="w-3 h-3" />
						{m.stacks_list_collapse()}
					{:else}
						<ChevronsUpDown class="w-3 h-3" />
						{m.stacks_list_expand()}
					{/if}
				</button>
			{/if}
		</PageHeader>
		<div class="flex flex-wrap items-center gap-2">
			<SearchInput bind:value={searchInput} bind:wildcard={searchWildcard} onwildcardchange={(on) => saveLocalFlag(SEARCH_WILDCARD_KEY, on)} wildcardHint={m.ui_search_wildcard_stacks()} placeholder={m.stacks_list_search_placeholder()} class="h-8 w-48 text-sm" />
			<MultiSelectFilter
				bind:value={statusFilter}
				options={filterOptions}
				placeholder={m.containers_list_filter_all_statuses()}
				pluralLabel={m.stacks_list_filter_plural()}
				defaultIcon={Layers}
			/>
			<TagFilter tags={filterTags} bind:selected={tagFilter} bind:mode={tagFilterMode} bind:groupBy={groupByTag} bind:showTags={showTags} bind:showBands={showBands} bind:inlineEditing={inlineTagEditing} bind:settingsExpanded={tagSettingsExpanded} />
			<Button size="icon-sm" variant="outline" onclick={fetchStacks} title={m.containers_list_refresh()} aria-label={m.containers_list_refresh()}>
				<RefreshCw class="w-3.5 h-3.5" />
			</Button>
			<CheckUpdatesButton
				envId={multi ? null : envId}
				envIds={multi ? $environmentScope : undefined}
				hasPendingUpdates={stacks.some((s) => s.updatesAvailable)}
				containerIds={loading ? undefined : stackContainerIds}
				onStart={() => {
					setCheckingUpdates(true);
					// A fresh multi check rebuilds the failed set; clear it before the per-env
					// callbacks merge in, so a container that now succeeds loses its stale badge.
					failedUpdateCheckIds = new Set();
					failedUpdateCheckErrors = new Map();
				}}
				onComplete={(result) => {
					// Record failed checks so stack containers show a "check failed" state
					// instead of masquerading as up to date. Session-only. In multi the
					// callback fires once per env, so MERGE into the set onStart cleared.
					const failed = result.failed ?? [];
					if (result.envId !== undefined) {
						for (const f of failed) { failedUpdateCheckIds.add(f.containerId); failedUpdateCheckErrors.set(f.containerId, f.error); }
						failedUpdateCheckIds = new Set(failedUpdateCheckIds);
						failedUpdateCheckErrors = new Map(failedUpdateCheckErrors);
						// The single reconciling fetch runs in onAllComplete, not per env.
					} else {
						failedUpdateCheckIds = new Set(failed.map((f) => f.containerId));
						failedUpdateCheckErrors = new Map(failed.map((f) => [f.containerId, f.error]));
						fetchStacks();
					}
				}}
				onAllComplete={() => fetchStacks()}
				onCheckingChange={setCheckingUpdates}
			/>
			<DismissUpdatesButton
				show={frozenToolbar?.show ?? hasUpdateIndicators}
				hidden={isCheckingUpdates}
				digestCount={frozenToolbar?.updates ?? stackDigestCount}
				newerVersionCount={frozenToolbar?.newer ?? stackNewerVersionCount}
				coolingDownCount={frozenToolbar?.cooling ?? stackCoolingDownCount}
				pinnedCount={frozenToolbar?.pinned ?? stackPinnedCount}
				onDismiss={dismissStackUpdates}
			/>
			<Button
				size="sm"
				variant="outline"
				onclick={toggleLayoutMode}
				class="h-8 w-8 p-0"
				title={layoutMode === 'horizontal' ? m.stacks_list_layout_vertical() : m.stacks_list_layout_horizontal()}
			>
				{#if layoutMode === 'horizontal'}
					<LayoutPanelLeft class="w-4 h-4" />
				{:else}
					<Rows3 class="w-4 h-4" />
				{/if}
			</Button>
			{#if $canAccess('stacks', 'create')}
				<Button size="sm" variant="outline" onclick={() => openGitModal()}>
					<GitBranch class="w-3.5 h-3.5" />
					{m.stacks_list_from_git()}
				</Button>
				<Button size="sm" variant="secondary" onclick={() => showCreateModal = true}>
					<Plus class="w-3.5 h-3.5" />
					{m.containers_list_create()}
				</Button>
				{#if $canBrowseDockhandHost}
				<Button size="sm" variant="outline" onclick={() => showImportModal = true}>
					<Import class="w-3.5 h-3.5" />
					{m.stacks_list_adopt()}
				</Button>
				{/if}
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
		{#if selectedStacks.size > 0}
			<div class="flex items-center gap-1 text-xs text-muted-foreground h-full">
			<span>{m.containers_list_selected_count({ count: selectedInFilter.length })}</span>
			<button
				type="button"
				class="inline-flex items-center gap-1 px-1.5 py-0 rounded border border-border hover:border-foreground/30 hover:shadow transition-all"
				onclick={selectNone}
			>
				{m.containers_list_clear_selection()}
			</button>
			{#if selectedStopped.length > 0 && $canAccess('stacks', 'start')}
				<ConfirmPopover
					localized
					open={confirmBulkStart}
					action={m.confirm_action_start()}
					itemType=""
					itemName={m.stacks_list_confirm_stack_count({ count: selectedStopped.length })}
					title={m.containers_list_bulk_start_title({ count: selectedStopped.length })}
					variant="secondary"
					unstyled
					onConfirm={bulkStart}
					onOpenChange={(open) => confirmBulkStart = open}
				>
					{#snippet children({ open })}
						<span class="inline-flex items-center gap-1 px-1.5 py-0 rounded border border-border hover:text-green-600 hover:border-green-500/40 hover:shadow transition-all cursor-pointer">
							<Play class="w-3 h-3" />
							{m.containers_list_start()}
						</span>
					{/snippet}
				</ConfirmPopover>
			{/if}
			{#if selectedRunning.length > 0 && $canAccess('stacks', 'restart')}
				<ConfirmPopover
					localized
					open={confirmBulkRestart}
					action={m.confirm_action_restart()}
					itemType=""
					itemName={m.stacks_list_confirm_stack_count({ count: selectedRunning.length })}
					title={m.containers_list_bulk_restart_title({ count: selectedRunning.length })}
					variant="secondary"
					unstyled
					onConfirm={bulkRestart}
					onOpenChange={(open) => confirmBulkRestart = open}
				>
					{#snippet children({ open })}
						<span class="inline-flex items-center gap-1 px-1.5 py-0 rounded border border-border hover:text-amber-600 hover:border-amber-500/40 hover:shadow transition-all cursor-pointer">
							<RotateCcw class="w-3 h-3" />
							{m.containers_list_restart()}
						</span>
					{/snippet}
				</ConfirmPopover>
			{/if}
			{#if selectedRunning.length > 0 && $canAccess('stacks', 'stop')}
				<ConfirmPopover
					localized
					open={confirmBulkStop}
					action={m.confirm_action_stop()}
					itemType=""
					itemName={m.stacks_list_confirm_stack_count({ count: selectedRunning.length })}
					title={m.containers_list_bulk_stop_title({ count: selectedRunning.length })}
					unstyled
					onConfirm={bulkStop}
					onOpenChange={(open) => confirmBulkStop = open}
				>
					{#snippet children({ open })}
						<span class="inline-flex items-center gap-1 px-1.5 py-0 rounded border border-border hover:text-red-600 hover:border-red-500/40 hover:shadow transition-all cursor-pointer">
							<Square class="w-3 h-3" />
							{m.containers_list_stop()}
						</span>
					{/snippet}
				</ConfirmPopover>
			{/if}
			{#if selectedRunning.length > 0 && $canAccess('stacks', 'stop')}
				<ConfirmPopover
					localized
					open={confirmBulkDown}
					action={m.stacks_list_action_down()}
					itemType=""
					itemName={m.stacks_list_confirm_stack_count({ count: selectedRunning.length })}
					title={m.stacks_list_bulk_down_title({ count: selectedRunning.length })}
					unstyled
					onConfirm={bulkDown}
					onOpenChange={(open) => confirmBulkDown = open}
				>
					{#snippet children({ open })}
						<span class="inline-flex items-center gap-1 px-1.5 py-0 rounded border border-border hover:text-orange-600 hover:border-orange-500/40 hover:shadow transition-all cursor-pointer">
							<ArrowBigDown class="w-3 h-3" />
							{m.stacks_list_down()}
						</span>
					{/snippet}
				</ConfirmPopover>
			{/if}
			{#if $canAccess('stacks', 'remove')}
			<ConfirmPopover
				localized
				open={confirmBulkRemove}
				action={m.confirm_action_remove()}
				itemType=""
				itemName={m.stacks_list_confirm_stack_count({ count: selectedInFilter.length })}
				title={m.containers_list_bulk_remove_title({ count: selectedInFilter.length })}
				unstyled
				onConfirm={bulkRemove}
				onOpenChange={(open) => confirmBulkRemove = open}
			>
				{#snippet children({ open })}
					<span class="inline-flex items-center gap-1 px-1.5 py-0 rounded border border-border hover:text-destructive hover:border-destructive/40 hover:shadow transition-all cursor-pointer">
						<Trash2 class="w-3 h-3" />
						{m.containers_list_remove()}
					</span>
				{/snippet}
			</ConfirmPopover>
			{/if}
			</div>
		{/if}
	</div>

	{#if !loading && ($environmentsLoaded && $environments.length === 0 || (!multi && !$currentEnvironment && $environmentsLoaded && $environmentScope.length === 0))}
		<NoEnvironment />
	{:else if !loading && stacks.length === 0}
		<EmptyState
			icon={Layers}
			title={m.stacks_list_empty_title()}
			description={m.stacks_list_empty_description()}
		/>
	{:else}
		<!-- Main content area - changes layout based on mode -->
		<div
			bind:this={mainContentRef}
			class="flex-1 min-h-0 {layoutMode === 'vertical' ? 'flex gap-3' : 'flex flex-col gap-3'}"
		>
		<DataGrid
			data={filteredStacks}
			keyField={multi ? 'rowKey' : 'name'}
			gridId="stacks"
			virtualizeAbove={100}
			loading={loading}
			selectable
			showColumns={multi ? ['environment'] : []}
			hideColumns={multi ? [] : ['environment']}
			groupBy={stackGroupBy}
			bind:collapsedGroups={collapsedGroups}
			ungroupedLabel={m.containers_list_untagged()}
			showGroupBands={showBands}
			bind:selectedKeys={selectedStacks}
			expandable
			bind:expandedKeys={expandedStacks}
			onExpandChange={(key, expanded) => saveExpandedState()}
			sortState={{ field: sortField, direction: sortDirection }}
			onSortChange={(state) => {
				sortField = state.field as SortField;
				sortDirection = state.direction;
			}}
			onRowClick={(stack, e) => {
				toggleExpand(keyOf(stack as Row));
			}}
			rowClass={(stack) => {
				const isExp = expandedStacks.has(keyOf(stack as Row));
				const isSel = selectedStacks.has(keyOf(stack as Row));
				return `${isExp ? 'bg-muted/40' : ''} ${isSel ? 'bg-muted/30' : ''}`;
			}}
		>
			{#snippet groupHeaderLabel(group)}
				{#each group.icons as ic}
					{#if ic}<TagLucideIcon name={ic} class="h-3 w-3 shrink-0" />{:else}<Tag class="h-3 w-3 shrink-0" />{/if}
				{/each}
				<span>{group.label}</span>
			{/snippet}
			{#snippet cell(column, stack, rowState)}
				{@const source = getStackSource(stack as Row)}
				{#if column.id === 'name'}
					{@const systemType = getStackSystemType(stack)}
					<span class="flex items-center gap-1.5 min-w-0 w-full">
						{#if source.icon}
							<StackIcon icon={source.icon} stackName={stack.name} envId={envOf(stack)} class="w-4 h-4 shrink-0 text-muted-foreground" />
						{/if}
						<button
							type="button"
							class="font-medium text-xs hover:text-primary hover:underline cursor-pointer text-left truncate min-w-0"
							onclick={(e) => {
								e.stopPropagation();
								if (source.sourceType === 'git') viewGitStack(stack as Row);
								else editStack(stack as Row);
							}}
						>
							{stack.name}
						</button>
					{#if systemType}
						<Tooltip.Root>
							<Tooltip.Trigger>
								<Badge variant="secondary" class="text-2xs py-0 px-1 shrink-0 bg-blue-500/10 text-blue-600 dark:text-blue-400 hover:bg-blue-500/20 cursor-help flex items-center gap-0.5">
									{#if systemType === 'dockhand'}
										<Ship class="w-2.5 h-2.5" />
									{:else}
										<Cable class="w-2.5 h-2.5" />
									{/if}
									{systemType === 'dockhand' ? 'Dockhand' : 'Hawser'}
								</Badge>
							</Tooltip.Trigger>
							<Tooltip.Content>
								<p class="text-sm whitespace-nowrap">{systemType === 'dockhand' ? m.stacks_list_system_dockhand() : m.stacks_list_system_hawser()}</p>
							</Tooltip.Content>
						</Tooltip.Root>
					{/if}
					{#if stackEnvVarCounts[keyOf(stack as Row)]}
						<Tooltip.Root>
							<Tooltip.Trigger>
								<span class="inline-flex items-center gap-0.5 shrink-0 text-2xs px-1 py-0.5 rounded bg-cyan-100 text-cyan-700 dark:bg-cyan-900/50 dark:text-cyan-300">
									<Variable class="w-2.5 h-2.5" />
									{stackEnvVarCounts[keyOf(stack as Row)]}
								</span>
							</Tooltip.Trigger>
							<Tooltip.Content>
								{m.stacks_list_env_vars_configured({ count: stackEnvVarCounts[keyOf(stack as Row)] })}
							</Tooltip.Content>
						</Tooltip.Root>
					{/if}
					{#if stack.updatesAvailable && !stack.ownStack && $appSettings.highlightUpdates}
						{#if source.sourceType === 'git' && source.gitStack}
							<!-- Git stack: updates applied by deploying from the repo -->
							<GitDeployProgressPopover
								stackId={source.gitStack.id}
								stackName={stack.name}
								stackIcon={source.icon}
								envId={envOf(stack)}
								onComplete={fetchStacks}
								recreates={deployButtonRecreates(source.gitStack)}
								onTrigger={() => reviewInsteadOfDeploy(source.gitStack.id, stack, source.icon ?? null, envOf(stack))}
							>
								{#snippet children()}
									<button
										type="button"
										title={m.stacks_list_git_updates_title()}
										onclick={(e) => e.stopPropagation()}
										class="shrink-0 rounded hover:bg-muted transition-colors cursor-pointer inline-flex items-center gap-0.5"
									>
										<CircleArrowUp class="w-3.5 h-3.5 text-amber-500" />
										{#if (stack.updateCount ?? 0) > 1}
											<span class="text-2xs font-medium text-amber-500 leading-none">{stack.updateCount}</span>
										{/if}
									</button>
								{/snippet}
							</GitDeployProgressPopover>
						{:else if source.sourceType !== 'external' && $canAccess('stacks', 'start')}
							<!-- Internal stack: updates applied by redeploying with pull -->
							<RedeployPopover
								stackName={stack.name}
								envId={envOf(stack)}
								stackIcon={stackSources[keyOf(stack as Row)]?.icon}
								side="bottom"
								align="start"
								disabled={stackActionLoading === keyOf(stack as Row)}
								onDeploy={(options) => redeployStack(stack.name, options, envOf(stack))}
							>
								{#snippet children()}
									<CircleArrowUp class="w-3.5 h-3.5 text-amber-500 shrink-0" />
									{#if (stack.updateCount ?? 0) > 1}
										<span class="ml-0.5 text-2xs font-medium text-amber-500 leading-none">{stack.updateCount}</span>
									{/if}
								{/snippet}
							</RedeployPopover>
						{:else}
							<!-- External/untracked stack: no stack-level action, passive indicator -->
							<Tooltip.Root>
								<Tooltip.Trigger class="inline-flex items-center gap-0.5">
									<CircleArrowUp class="w-3.5 h-3.5 text-amber-500" />
									{#if (stack.updateCount ?? 0) > 1}
										<span class="text-2xs font-medium text-amber-500 leading-none">{stack.updateCount}</span>
									{/if}
								</Tooltip.Trigger>
								<Tooltip.Content>
									{m.stacks_list_external_update_hint()}
								</Tooltip.Content>
							</Tooltip.Root>
						{/if}
					{/if}
					{#if (stack.newerVersionCount ?? 0) > 0}
						<Tooltip.Root>
							<Tooltip.Trigger class="inline-flex items-center gap-0.5 self-center shrink-0 text-amber-500">
								<Tag class="w-3.5 h-3.5" />
								<span class="text-2xs font-medium leading-none">{stack.newerVersionCount}</span>
							</Tooltip.Trigger>
							<Tooltip.Content>
								{m.stacks_list_newer_version_tooltip({ count: stack.newerVersionCount ?? 0 })}
							</Tooltip.Content>
						</Tooltip.Root>
					{/if}
					{#if (stack.coolingDownCount ?? 0) > 0}
						<Tooltip.Root>
							<Tooltip.Trigger class="inline-flex items-center gap-0.5 self-center shrink-0 text-amber-500">
								<Clock class="w-3.5 h-3.5" />
								<span class="text-2xs font-medium leading-none">{stack.coolingDownCount}</span>
							</Tooltip.Trigger>
							<Tooltip.Content>
								{m.stacks_list_cooling_down_tooltip({ count: stack.coolingDownCount ?? 0 })}
							</Tooltip.Content>
						</Tooltip.Root>
					{/if}
					{#if (stack.pinnedDigestCount ?? 0) > 0 && $appSettings.highlightUpdates}
						<!-- Passive: a pinned digest moved, but applying it is an edit to the
						     compose file, so there is no stack-level action here. -->
						<Tooltip.Root>
							<Tooltip.Trigger class="inline-flex items-center gap-0.5 self-center shrink-0 text-amber-500">
								<Pin class="w-3.5 h-3.5" />
								<span class="text-2xs font-medium leading-none">{stack.pinnedDigestCount}</span>
							</Tooltip.Trigger>
							<Tooltip.Content>
								{m.containers_list_pinned_digest_title()}
							</Tooltip.Content>
						</Tooltip.Root>
					{/if}
					{#if showTags}<TagChips tags={tagsFor(stack)} />{/if}
					{#if inlineTagEditing && $canAccess('stacks', 'edit')}
						<span onclick={(e) => e.stopPropagation()} role="presentation">
							<TagEditPopover
								catalog={tagCatalog}
								selected={tagsMap[keyOf(stack as Row)] ?? []}
								onCreate={createTag}
								onApply={(ids) => applyStackTags(stack as Row, ids)}
								allowCreate={$isAdmin}
							/>
						</span>
					{/if}
					</span>
				{:else if column.id === 'source'}
					{#if source.sourceType === 'git'}
						<GitSourceBadge {source} />
					{:else if source.sourceType === 'internal'}
						<Tooltip.Root>
							<Tooltip.Trigger>
								<span
									class="inline-flex items-center justify-center gap-1 text-xs px-1.5 py-0.5 rounded-sm bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 shadow-sm min-w-[5.5rem]"
								>
									<FileCode class="w-3 h-3" />
									{m.stacks_list_source_internal()}
								</span>
							</Tooltip.Trigger>
							<Tooltip.Content>{m.stacks_list_source_internal_hint()}</Tooltip.Content>
						</Tooltip.Root>
					{:else}
						<Tooltip.Root>
							<Tooltip.Trigger>
								<span
									class="inline-flex items-center justify-center gap-1 text-xs px-1.5 py-0.5 rounded-sm bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-200 shadow-sm min-w-[5.5rem]"
								>
									<ExternalLink class="w-3 h-3" />
									{m.stacks_list_source_untracked()}
								</span>
							</Tooltip.Trigger>
							<Tooltip.Content>
								{m.stacks_list_source_untracked_hint()}
							</Tooltip.Content>
						</Tooltip.Root>
					{/if}
				{:else if column.id === 'webhook'}
					{#if source.sourceType === 'git' && source.gitStack?.webhookEnabled}
						{@const stackId = source.gitStack.id}
						{@const webhookUrl = `${window.location.origin}${base}/api/git/stacks/${stackId}/webhook`}
						<Tooltip.Root>
							<Tooltip.Trigger class="w-full text-left">
								<button
									type="button"
									class="inline-flex items-center gap-1 text-xs font-mono text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
									onclick={(e) => { e.stopPropagation(); copyWebhookUrl(stackId); }}
								>
									<span>#{stackId}</span>
									{#if copiedWebhookStackId === stackId}
										<Check class="w-3 h-3 text-emerald-500" />
									{:else}
										<Copy class="w-3 h-3" />
									{/if}
								</button>
							</Tooltip.Trigger>
							<Tooltip.Content class="max-w-md">
								<p class="text-xs mb-1">{m.stacks_list_copy_webhook_url()}</p>
								<code class="text-2xs text-muted-foreground break-all">{webhookUrl}</code>
							</Tooltip.Content>
						</Tooltip.Root>
					{/if}
				{:else if column.id === 'location'}
					{#if source.composePath}
						{@const dirPath = source.composePath.replace(/\/[^/]+$/, '')}
						<Tooltip.Root>
							<Tooltip.Trigger class="w-full text-left">
								<span class="text-xs text-muted-foreground block truncate">
									{dirPath}
								</span>
							</Tooltip.Trigger>
							<Tooltip.Content class="max-w-md">
								<code class="text-xs">{source.composePath}</code>
							</Tooltip.Content>
						</Tooltip.Root>
					{:else}
						<span class="text-xs text-muted-foreground/50 italic">{m.stacks_list_location_not_set()}</span>
					{/if}
				{:else if column.id === 'containers'}
					<div class="flex items-center gap-1">
						{#if getContainerStateCounts(stack).running}
							<Tooltip.Root>
								<Tooltip.Trigger>
									<span class="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400">
										<Play class="w-3.5 h-3.5" />
										<span class="text-xs font-medium">{getContainerStateCounts(stack).running}</span>
									</span>
								</Tooltip.Trigger>
								<Tooltip.Content>{m.containers_list_filter_running()}</Tooltip.Content>
							</Tooltip.Root>
						{/if}
						{#if getContainerStateCounts(stack).exited}
							<Tooltip.Root>
								<Tooltip.Trigger>
									<span class="inline-flex items-center gap-0.5 text-red-600 dark:text-red-400">
										<Square class="w-3.5 h-3.5" />
										<span class="text-xs font-medium">{getContainerStateCounts(stack).exited}</span>
									</span>
								</Tooltip.Trigger>
								<Tooltip.Content>{m.containers_list_filter_exited()}</Tooltip.Content>
							</Tooltip.Root>
						{/if}
						{#if getContainerStateCounts(stack).paused}
							<Tooltip.Root>
								<Tooltip.Trigger>
									<span class="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400">
										<Pause class="w-3.5 h-3.5" />
										<span class="text-xs font-medium">{getContainerStateCounts(stack).paused}</span>
									</span>
								</Tooltip.Trigger>
								<Tooltip.Content>{m.containers_list_filter_paused()}</Tooltip.Content>
							</Tooltip.Root>
						{/if}
						{#if getContainerStateCounts(stack).restarting}
							<Tooltip.Root>
								<Tooltip.Trigger>
									<span class="inline-flex items-center gap-0.5 text-blue-600 dark:text-blue-400">
										<span class="w-3.5 h-3.5 flex items-center justify-center"><RefreshCw class="w-3.5 h-3.5 animate-spin" /></span>
										<span class="text-xs font-medium">{getContainerStateCounts(stack).restarting}</span>
									</span>
								</Tooltip.Trigger>
								<Tooltip.Content>{m.containers_list_filter_restarting()}</Tooltip.Content>
							</Tooltip.Root>
						{/if}
						{#if getContainerStateCounts(stack).created}
							<Tooltip.Root>
								<Tooltip.Trigger>
									<span class="inline-flex items-center gap-0.5 text-slate-500 dark:text-slate-400">
										<CircleDashed class="w-3.5 h-3.5" />
										<span class="text-xs font-medium">{getContainerStateCounts(stack).created}</span>
									</span>
								</Tooltip.Trigger>
								<Tooltip.Content>{m.containers_list_filter_created()}</Tooltip.Content>
							</Tooltip.Root>
						{/if}
						{#if getContainerStateCounts(stack).dead}
							<Tooltip.Root>
								<Tooltip.Trigger>
									<span class="inline-flex items-center gap-0.5 text-rose-700 dark:text-rose-400">
										<Skull class="w-3.5 h-3.5" />
										<span class="text-xs font-medium">{getContainerStateCounts(stack).dead}</span>
									</span>
								</Tooltip.Trigger>
								<Tooltip.Content>{m.containers_list_filter_dead()}</Tooltip.Content>
							</Tooltip.Root>
						{/if}
						{#if stack.containers.length === 0}
							<span class="text-xs text-muted-foreground">-</span>
						{/if}
					</div>
				{:else if column.id === 'cpu'}
					{@const stats = getStackStats(stack)}
					<div class="text-right">
						{#if stats}
							<span class="text-xs font-mono {stats.cpuPercent > 80 ? 'text-red-500' : stats.cpuPercent > 50 ? 'text-yellow-500' : 'text-muted-foreground'}">{stats.cpuPercent.toFixed(1)}%</span>
						{:else if stack.status === 'running' || stack.status === 'partial' || stack.status === 'restarting'}
							<span class="text-xs text-muted-foreground/50">...</span>
						{:else}
							<span class="text-gray-400 dark:text-gray-600 text-xs">-</span>
						{/if}
					</div>
				{:else if column.id === 'memory'}
					{@const stats = getStackStats(stack)}
					<div class="text-right">
						{#if stats}
							<span class="text-xs font-mono text-muted-foreground" title="{formatBytes(stats.memoryUsage)} / {formatBytes(stats.memoryLimit)}">{formatBytesCompact(stats.memoryUsage)}<span class="text-muted-foreground/50">/{formatBytesCompact(stats.memoryLimit, 0)}</span></span>
						{:else if stack.status === 'running' || stack.status === 'partial' || stack.status === 'restarting'}
							<span class="text-xs text-muted-foreground/50">...</span>
						{:else}
							<span class="text-gray-400 dark:text-gray-600 text-xs">-</span>
						{/if}
					</div>
				{:else if column.id === 'networkIO'}
					{@const stats = getStackStats(stack)}
					<div class="text-right whitespace-nowrap">
						{#if stats}
							<span class="text-xs font-mono text-muted-foreground" title={m.containers_list_network_title({ received: formatBytes(stats.networkRx), sent: formatBytes(stats.networkTx) })}>
								<span class="text-2xs text-blue-400">↓</span>{formatBytesCompact(stats.networkRx, 0)} <span class="text-2xs text-orange-400">↑</span>{formatBytesCompact(stats.networkTx, 0)}
							</span>
						{:else if stack.status === 'running' || stack.status === 'partial' || stack.status === 'restarting'}
							<span class="text-xs text-muted-foreground/50">...</span>
						{:else}
							<span class="text-gray-400 dark:text-gray-600 text-xs">-</span>
						{/if}
					</div>
				{:else if column.id === 'diskIO'}
					{@const stats = getStackStats(stack)}
					<div class="text-right whitespace-nowrap">
						{#if stats}
							<span class="text-xs font-mono text-muted-foreground" title={m.containers_list_disk_title({ read: formatBytes(stats.blockRead), written: formatBytes(stats.blockWrite) })}>
								<span class="text-2xs text-green-400">r</span>{formatBytesCompact(stats.blockRead, 0)} <span class="text-2xs text-yellow-400">w</span>{formatBytesCompact(stats.blockWrite, 0)}
							</span>
						{:else if stack.status === 'running' || stack.status === 'partial' || stack.status === 'restarting'}
							<span class="text-xs text-muted-foreground/50">...</span>
						{:else}
							<span class="text-gray-400 dark:text-gray-600 text-xs">-</span>
						{/if}
					</div>
				{:else if column.id === 'networks'}
					<span class="text-xs text-muted-foreground">
						{getStackNetworkCount(stack) || '-'}
					</span>
				{:else if column.id === 'volumes'}
					<span class="text-xs text-muted-foreground">
						{getStackVolumeCount(stack) || '-'}
					</span>
				{:else if column.id === 'environment'}
					{@const envRow = $environments.find((e) => e.id === envOf(stack as Row))}
					<span class="flex items-center gap-1.5 text-xs truncate">
						{#if envRow}<EnvironmentIcon icon={envRow.icon || 'globe'} envId={envRow.id} class="w-3.5 h-3.5 shrink-0 text-muted-foreground" />{/if}
						<span class="truncate">{envLabel(stack as Row)}</span>
					</span>
				{:else if column.id === 'status'}
					{@const displayStatus = getDisplayStatus(stack as Row)}
					{@const StatusIcon = getStackStatusIcon(displayStatus)}
					{@const stackHealth = stack.health}
					<span class="inline-flex items-center gap-1.5 min-w-0 max-w-full">
						<span class={getStatusClasses(displayStatus)}>
							<StatusIcon class="w-3 h-3" />
							{getStatusLabel(displayStatus)}
						</span>
						{#if stackHealth === 'unhealthy'}
							<span class="inline-flex shrink-0" title={m.stacks_list_health_unhealthy_title()}>
								<HeartOff class="w-3.5 h-3.5 text-red-500" />
							</span>
						{:else if stackHealth === 'starting'}
							<span class="inline-flex shrink-0" title={m.stacks_list_health_starting_title()}>
								<Heart class="w-3.5 h-3.5 text-amber-500" />
							</span>
						{:else if stackHealth === 'healthy'}
							<span class="inline-flex shrink-0" title={m.stacks_list_health_healthy_title()}>
								<HeartPulse class="w-3.5 h-3.5 text-emerald-500" />
							</span>
						{/if}
					</span>
				{:else if column.id === 'actions'}
					<div class="relative flex gap-1 justify-end">
						{#if operationError?.id === keyOf(stack as Row) && operationError?.message}
							<div class="absolute bottom-full right-0 mb-1 z-50 bg-destructive text-destructive-foreground rounded-md shadow-lg p-2 text-xs flex items-start gap-2 max-w-lg w-max">
								<AlertTriangle class="w-3 h-3 flex-shrink-0 mt-0.5" />
								<span class="break-words">{operationError.message}</span>
								<button onclick={() => operationError = null} class="flex-shrink-0 hover:bg-white/20 rounded p-0.5">
									<X class="w-3 h-3" />
								</button>
							</div>
						{/if}
						{#if source.sourceType === 'git' && source.gitStack}
							<!-- One deploy popover for a git stack in ANY state (only the trigger
							     icon differs by status), so the instance is stable: a status
							     flip mid-deploy must not remount it and drop its open dialog. -->
							{#if stack.status === 'not deployed' || stack.status === 'created'}
								<button
									type="button"
									onclick={() => openGitModal(source.gitStack)}
									title={m.stacks_list_edit_git_stack()}
									class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
								>
									<Pencil class="grid-action-icon grid-action-edit text-muted-foreground hover:text-purple-500" />
								</button>
							{/if}
							{#if $appSettings.reviewGitDeploys && stack.status !== 'not deployed' && stack.status !== 'created'}
								<button
									type="button"
									onclick={(e) => { e.stopPropagation(); openReview(source.gitStack.id, stack.name, source.icon ?? null, envOf(stack), !stack.ownStack); }}
									title={m.stacks_list_review_changes()}
									class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
								>
									<GitCompareArrows class="grid-action-icon text-muted-foreground hover:text-sky-500" />
								</button>
							{/if}
							{#if !stack.ownStack}
							<GitDeployProgressPopover
								stackId={source.gitStack.id}
								stackName={stack.name}
								stackIcon={source.icon}
								envId={envOf(stack)}
								onComplete={fetchStacks}
								recreates={deployButtonRecreates(source.gitStack)}
								onTrigger={() => reviewInsteadOfDeploy(source.gitStack.id, stack, source.icon ?? null, envOf(stack))}
							>
								{#snippet children()}
									<button
										type="button"
										title={(stack.status === 'not deployed' || stack.status === 'created') ? m.stacks_list_deploy() : m.stacks_list_sync_from_git()}
										class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
									>
										{#if stack.status === 'not deployed' || stack.status === 'created'}
											<Rocket class="grid-action-icon grid-action-start text-muted-foreground hover:text-violet-500" />
										{:else}
											<RefreshCw class="grid-action-icon grid-action-restart text-muted-foreground hover:text-purple-500" />
										{/if}
									</button>
								{/snippet}
							</GitDeployProgressPopover>
							{/if}
						{/if}
						{#if showsManagementActions(source.sourceType, stack.status)}
							{#if $canAccess('stacks', 'edit')}
								{#if source.sourceType === 'git' && source.gitStack}
									<button
										type="button"
										onclick={(e) => { e.stopPropagation(); openGitModal(source.gitStack); }}
										title={m.stacks_list_edit_git_stack()}
										class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
									>
										<Pencil class="grid-action-icon grid-action-edit text-muted-foreground hover:text-purple-500" />
									</button>
								{:else}
									<!-- Internal stacks (including those needing file location) -->
									<button
										type="button"
										onclick={(e) => { e.stopPropagation(); editStack(stack as Row); }}
										title={m.containers_list_edit()}
										class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
									>
										<Pencil class="grid-action-icon grid-action-edit text-muted-foreground hover:text-blue-500" />
									</button>
								{/if}
							{/if}
							{#if stack.containers && stack.containers.length > 0}
								<button
									type="button"
									onclick={(e) => { e.stopPropagation(); viewStackLogs(stack); }}
									title={m.stacks_list_view_logs()}
									class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
								>
									<ScrollText class="grid-action-icon grid-action-logs text-muted-foreground hover:text-blue-500" />
								</button>
							{/if}
							{#if stack.ownStack}
								<!-- Dockhand's own stack: shown dimmed, never run from here (the request would stop itself). -->
								{@const ownDim = 'p-1 opacity-30 cursor-not-allowed'}
								{#if $canAccess('stacks', 'start')}
									<span class={ownDim} title={m.stacks_list_own_stack_locked()}>
										{#if source.sourceType === 'git'}<RefreshCw class="grid-action-icon text-muted-foreground" />{:else}<Rocket class="grid-action-icon text-muted-foreground" />{/if}
									</span>
								{/if}
								{#if (stack.status === 'running' || stack.status === 'partial' || stack.status === 'restarting')}
									{#if $canAccess('stacks', 'restart')}
										<span class={ownDim} title={m.stacks_list_own_stack_locked()}><RotateCcw class="grid-action-icon text-muted-foreground" /></span>
									{/if}
									{#if $canAccess('stacks', 'stop')}
										<span class={ownDim} title={m.stacks_list_own_stack_locked()}><Square class="grid-action-icon text-muted-foreground" /></span>
									{/if}
								{/if}
								{#if $canAccess('stacks', 'stop')}
									<span class={ownDim} title={m.stacks_list_own_stack_locked()}><ArrowBigDown class="grid-action-icon text-muted-foreground" /></span>
								{/if}
								{#if $canAccess('stacks', 'remove')}
									<span class={ownDim} title={m.stacks_list_own_stack_locked()}><Trash2 class="grid-action-icon text-muted-foreground" /></span>
								{/if}
							{:else if source.sourceType !== 'git' && source.sourceType !== 'external' && $canAccess('stacks', 'start')}
								<RedeployPopover
									stackName={stack.name}
									envId={envOf(stack)}
									stackIcon={stackSources[keyOf(stack as Row)]?.icon}
									disabled={stackActionLoading === keyOf(stack as Row)}
									onDeploy={(options) => redeployStack(stack.name, options, envOf(stack))}
								>
									{#snippet children()}
										<Rocket class="grid-action-icon grid-action-start text-muted-foreground hover:text-violet-500" />
									{/snippet}
								</RedeployPopover>
							{/if}
							{#if stackActionLoading === keyOf(stack as Row)}
								<div class="p-1">
									<Loader2 class="grid-action-icon animate-spin text-muted-foreground" />
								</div>
							{:else if stack.status !== 'running' && stack.status !== 'partial' && stack.status !== 'restarting'}
								{#if $canAccess('stacks', 'start')}
									<button
										type="button"
										onclick={(e) => { e.stopPropagation(); startStack(stack.name, envOf(stack)); }}
										title={m.containers_list_start()}
										class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
									>
										<Play class="grid-action-icon grid-action-start text-muted-foreground hover:text-green-500" />
									</button>
								{/if}
							{:else}
								{#if $canAccess('stacks', 'restart') && !stack.ownStack}
									<Popover.Root open={restartPopoverOpen[keyOf(stack as Row)] ?? false} onOpenChange={(v) => restartPopoverOpen[keyOf(stack as Row)] = v}>
										<Popover.Trigger asChild>
											{#snippet child({ props })}
												<button
													type="button"
													title={m.containers_list_restart()}
													{...props}
													onclick={(e) => { e.stopPropagation(); restartPopoverOpen[keyOf(stack as Row)] = !restartPopoverOpen[keyOf(stack as Row)]; }}
													class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer inline-flex items-center"
												>
													<RotateCcw class="grid-action-icon grid-action-restart {restartPopoverOpen[keyOf(stack as Row)] ? 'text-amber-500' : 'text-muted-foreground hover:text-amber-500'}" />
												</button>
											{/snippet}
										</Popover.Trigger>
										<Popover.Content
											class="w-auto p-2 z-[200]"
											side="top"
											align="end"
											sideOffset={8}
										>
											<div class="flex flex-col gap-2 w-72">
												<span class="flex items-center gap-1.5 text-xs text-muted-foreground">
													<StackIcon icon={stackSources[keyOf(stack as Row)]?.icon} stackName={stack.name} envId={envOf(stack)} class="w-4 h-4 shrink-0" />
													<span class="truncate">{splitAtName(m.stacks_list_restart_stack)[0]}<strong class="font-semibold text-foreground">{stack.name}</strong>{splitAtName(m.stacks_list_restart_stack)[1]}</span>
												</span>
												<button class="flex flex-col items-start gap-0.5 rounded px-2 py-1.5 text-left hover:bg-muted" onclick={() => { restartPopoverOpen[keyOf(stack as Row)] = false; restartStack(stack.name, 'restart', envOf(stack)); }}>
													<span class="text-xs font-medium">{m.containers_list_restart()}</span>
													<span class="text-[11px] text-muted-foreground">{m.stacks_list_restart_mode_restart_hint()}</span>
												</button>
												<button class="flex flex-col items-start gap-0.5 rounded px-2 py-1.5 text-left hover:bg-muted" onclick={() => { restartPopoverOpen[keyOf(stack as Row)] = false; restartStack(stack.name, 'ordered', envOf(stack)); }}>
													<span class="text-xs font-medium">{m.stacks_list_restart_mode_ordered()}</span>
													<span class="text-[11px] text-muted-foreground">{m.stacks_list_restart_mode_ordered_hint()}</span>
												</button>
												<button class="flex flex-col items-start gap-0.5 rounded px-2 py-1.5 text-left hover:bg-muted" onclick={() => { restartPopoverOpen[keyOf(stack as Row)] = false; restartStack(stack.name, 'recreate', envOf(stack)); }}>
													<span class="text-xs font-medium">{m.stacks_list_restart_mode_recreate()}</span>
													<span class="text-[11px] text-muted-foreground">{m.stacks_list_restart_mode_recreate_hint()}</span>
												</button>
											</div>
										</Popover.Content>
									</Popover.Root>
								{/if}
								{#if $canAccess('stacks', 'stop') && !stack.ownStack}
									<ConfirmPopover
										localized
										open={confirmStopName === keyOf(stack as Row)}
										action={m.confirm_action_stop()}
										itemType={m.stacks_item_stack()}
										itemName={stack.name}
										title={m.containers_list_stop()}
										onConfirm={() => stopStack(stack.name, envOf(stack))}
										onOpenChange={(open) => confirmStopName = open ? keyOf(stack as Row) : null}
									>
										{#snippet icon()}
											<StackIcon icon={stackSources[keyOf(stack as Row)]?.icon} stackName={stack.name} envId={envOf(stack)} class="w-4 h-4 shrink-0" />
										{/snippet}
										{#snippet children({ open })}
											<Square class="grid-action-icon grid-action-stop {open ? 'text-destructive' : 'text-muted-foreground hover:text-destructive'}" />
										{/snippet}
									</ConfirmPopover>
								{/if}
							{/if}
						{/if}
						{#if $canAccess('stacks', 'stop') && !stack.ownStack && stack.status !== 'created' && stack.status !== 'not deployed'}
							<ConfirmPopover
								localized
								open={confirmDownName === keyOf(stack as Row)}
								action={m.stacks_list_action_down()}
								itemType={m.stacks_item_stack()}
								itemName={stack.name}
								title={m.stacks_list_down_title()}
								onConfirm={() => downStack(stack.name, envOf(stack))}
								onOpenChange={(open) => confirmDownName = open ? keyOf(stack as Row) : null}
							>
								{#snippet icon()}
									<StackIcon icon={stackSources[keyOf(stack as Row)]?.icon} stackName={stack.name} envId={envOf(stack)} class="w-4 h-4 shrink-0" />
								{/snippet}
								{#snippet children({ open })}
									<ArrowBigDown class="grid-action-icon grid-action-stop {stackDownLoading === keyOf(stack as Row) ? 'animate-bounce text-orange-500' : open ? 'text-orange-500' : 'text-muted-foreground hover:text-orange-500'}" />
								{/snippet}
							</ConfirmPopover>
						{/if}
						{#if $canAccess('stacks', 'remove') && !stack.ownStack}
							<button
								type="button"
								title={m.containers_list_remove()}
								onclick={(e) => { e.stopPropagation(); deleteStackName = stack.name; deleteStackEnvId = envOf(stack); showDeleteModal = true; }}
								class="p-0.5 rounded hover:bg-muted transition-colors cursor-pointer"
							>
								<Trash2 class="grid-action-icon grid-action-delete text-muted-foreground hover:text-destructive" />
							</button>
						{/if}
					</div>
				{/if}
			{/snippet}

			{#snippet expandedRow(stack, rowState)}
				{#if stack.containerDetails?.length > 0}
					<div class="p-4 pl-12 shadow-inner bg-muted/30">
						<div class="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-3">
							{#each stack.containerDetails as container (container.id)}
								{@const ck = cardKey(envOf(stack as Row), container.id)}
								{@const isLoading = containerActionLoading === ck}
								<div class="p-3 rounded-lg bg-background border text-xs">
									<div class="flex items-center gap-2 mb-2">
										{#if $appSettings.useSelfhstIcons || iconOverrides[multi ? rowKeyOf(true, envOf(stack as Row), container.name) : container.name]}
											<!-- override + its custom-icon key use the real container.name; name=
											     stays the service for better auto-match when there is no override. -->
											<ContainerIcon
												image={container.image}
												name={container.service || container.name}
												override={iconOverrides[multi ? rowKeyOf(true, envOf(stack as Row), container.name) : container.name]}
												overrideKey={container.name}
												envId={envOf(stack as Row)}
												class="w-4 h-4"
												fallbackClass={container.state === 'running' ? 'text-emerald-500' : 'text-muted-foreground'}
												showFallbackWhenOff
											/>
										{:else}
											<Box class="w-4 h-4 shrink-0 {container.state === 'running' ? 'text-emerald-500' : 'text-muted-foreground'}" />
										{/if}
										<span class="font-medium truncate" title={container.name}>{containerDisplayName({ name: container.service || container.name, labels: container.labels })}</span>
										{#if container.updateAvailable && $appSettings.highlightUpdates}
											<!-- Update arrow + changelog link read as one pair — keep them tight. -->
											<span class="inline-flex items-center gap-0.5 shrink-0">
												{#if $canAccess('containers', 'manage')}
													<ConfirmPopover
														localized
														action={m.confirm_action_update()}
														itemType={m.containers_item_container()}
														itemName={container.name}
														position="left"
														title={m.containers_list_update_click_title()}
														onConfirm={() => updateSingleContainer(container.id, container.name, envOf(stack))}
													>
														{#snippet children({ open })}
															<CircleArrowUp class="w-3.5 h-3.5 shrink-0 text-amber-500 cursor-pointer" />
														{/snippet}
													</ConfirmPopover>
												{/if}
												{#if $appSettings.showImageChangelogLinks}
													{@const changelogUrl = resolveChangelogUrl(container.image, container.labels)}
													{#if changelogUrl}
														<a
															href={changelogUrl}
															target="_blank"
															rel="noopener noreferrer"
															onclick={(e) => e.stopPropagation()}
															title={m.containers_list_view_changelog()}
															class="shrink-0 text-amber-500 hover:text-amber-400 transition-colors"
														>
															<NotepadText class="w-3 h-3" />
														</a>
													{/if}
												{/if}
											</span>
										{:else if container.pinnedToDigest && $appSettings.highlightUpdates}
											<!-- The tag moved to a new digest while this container pins the old
											     one. Amber: a newer image exists, but applying it is an edit to
											     the compose file, so there is no update button. -->
											<Tooltip.Root>
												<Tooltip.Trigger>
													<Pin class="w-3.5 h-3.5 shrink-0 text-amber-500" />
												</Tooltip.Trigger>
												<Tooltip.Content side="right" class="w-72 p-3">
													<div class="space-y-1.5">
														<p class="font-medium text-sm flex items-center gap-1.5 whitespace-nowrap">
															<Pin class="w-4 h-4 text-amber-500 shrink-0" />
															{m.containers_list_pinned_digest_heading()}
														</p>
														<p class="text-muted-foreground text-xs break-words">{m.containers_list_pinned_digest_title()}</p>
													</div>
												</Tooltip.Content>
											</Tooltip.Root>
										{:else if container.coolingDown && $appSettings.highlightUpdates}
											<!-- An update exists but the image is too young to apply. Amber,
											     like the other update markers, so a held update is as visible as
											     an available one; the hours left are shown inline beside the clock. -->
											<Tooltip.Root>
												<Tooltip.Trigger
													class="inline-flex items-center gap-1 text-amber-500 text-xs tabular-nums"
												>
													<Clock class="w-3.5 h-3.5 shrink-0" />
													{#if container.coolingDownHours}{m.containers_list_cooldown_hours({ count: container.coolingDownHours })}{/if}
												</Tooltip.Trigger>
												<Tooltip.Content side="right" class="w-72 p-3">
													<div class="space-y-1.5">
														<p class="font-medium text-sm flex items-start gap-1.5">
															<Clock class="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
															<span>{m.containers_list_update_held_title({ count: container.coolingDownHours ?? 0 })}</span>
														</p>
													</div>
												</Tooltip.Content>
											</Tooltip.Root>
										{:else if failedUpdateCheckIds.has(container.id)}
											<Tooltip.Root>
												<Tooltip.Trigger>
													<AlertTriangle class="w-3.5 h-3.5 shrink-0 text-red-500 cursor-help" />
												</Tooltip.Trigger>
												<Tooltip.Content side="right" class="w-72 p-3">
													<div class="space-y-1.5">
														<p class="font-medium text-sm flex items-center gap-1.5 whitespace-nowrap">
															<AlertTriangle class="w-4 h-4 text-red-500 shrink-0" />
															{m.containers_list_update_check_failed()}
														</p>
														<p class="text-muted-foreground text-xs break-words">{failedUpdateCheckErrors.get(container.id) ?? m.containers_list_registry_query_failed()}</p>
														<p class="text-muted-foreground text-xs">{m.containers_list_update_status_unknown()}</p>
													</div>
												</Tooltip.Content>
											</Tooltip.Root>
										{/if}
										{#if container.newerVersion}
											<VersionUpdateBadge
												newerVersion={container.newerVersion}
												variant="pill"
												onclick={() => openVersionModal(container, stack)}
											/>
										{/if}
										<span class="flex-1"></span>
										{#if container.health}
											<span title={getHealthLabel(container.health)}>
												{#if container.health === 'healthy'}
													<HeartPulse class="w-3.5 h-3.5 {getHealthClasses(container.health)}" />
												{:else if container.health === 'unhealthy'}
													<HeartOff class="w-3.5 h-3.5 {getHealthClasses(container.health)}" />
												{:else}
													<Heart class="w-3.5 h-3.5 {getHealthClasses(container.health)}" />
												{/if}
											</span>
										{/if}
										<span class={getStatusClasses(container.state)}>{getStatusLabel(container.state)}</span>
									</div>
									<div class="text-muted-foreground mb-2 space-y-0.5">
										<div class="truncate" title={container.image}>{container.image}</div>
										<div class="flex items-center gap-2 text-2xs">
											<span class="inline-flex items-center gap-1">
												<Clock class="w-2.5 h-2.5" />
												{formatUptime(container.status)}
											</span>
											{#if container.restartCount > 0}
												<span class="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400" title={m.stacks_list_restart_count({ count: container.restartCount })}>
													<RotateCw class="w-2.5 h-2.5" />
													{container.restartCount}
												</span>
											{/if}
										</div>
									</div>
									<!-- CPU/Memory/Net/Disk mini sparkline graphs -->
									{#if container.state === 'running'}
										{@const stats = containerStats.get(container.id)}
										{@const history = containerStatsHistory.get(container.id)}
										<div class="grid grid-cols-4 gap-1.5 mb-2">
											<!-- CPU sparkline -->
											<div class="space-y-0">
												<div class="flex justify-between text-2xs">
													<span class="text-muted-foreground">CPU</span>
													<span class="font-mono {stats?.cpuPercent && stats.cpuPercent > 80 ? 'text-red-500' : stats?.cpuPercent && stats.cpuPercent > 50 ? 'text-yellow-500' : 'text-muted-foreground'}">{stats?.cpuPercent?.toFixed(0) ?? '-'}%</span>
												</div>
												{#if history?.cpu && history.cpu.length >= 2}
													<svg class="w-full h-4" viewBox="0 0 60 16" preserveAspectRatio="none">
														<path d={generateAreaPath(history.cpu, 60, 16)} fill="rgba(59, 130, 246, 0.15)" />
														<path d={generateSparklinePath(history.cpu, 60, 16)} fill="none" stroke="rgb(59, 130, 246)" stroke-width="1" />
													</svg>
												{:else}
													<div class="h-4 bg-muted/30 rounded animate-pulse"></div>
												{/if}
											</div>
											<!-- Memory sparkline -->
											<div class="space-y-0">
												<div class="flex justify-between text-2xs">
													<span class="text-muted-foreground">{m.stacks_list_spark_mem()}</span>
													<span class="font-mono text-muted-foreground">{stats ? formatBytesCompact(stats.memoryUsage) : '-'}</span>
												</div>
												{#if history?.mem && history.mem.length >= 2}
													<svg class="w-full h-4" viewBox="0 0 60 16" preserveAspectRatio="none">
														<path d={generateAreaPath(history.mem, 60, 16)} fill="rgba(168, 85, 247, 0.15)" />
														<path d={generateSparklinePath(history.mem, 60, 16)} fill="none" stroke="rgb(168, 85, 247)" stroke-width="1" />
													</svg>
												{:else}
													<div class="h-4 bg-muted/30 rounded animate-pulse"></div>
												{/if}
											</div>
											<!-- Network I/O sparkline -->
											<div class="space-y-0">
												<div class="flex justify-between text-2xs">
													<span class="text-muted-foreground">{m.stacks_list_spark_net()}</span>
													<span class="font-mono text-muted-foreground">{stats ? formatBytesCompact(stats.networkRx + stats.networkTx) : '-'}</span>
												</div>
												{#if history?.netRx && history.netRx.length >= 2}
													<svg class="w-full h-4" viewBox="0 0 60 16" preserveAspectRatio="none">
														<path d={generateAreaPath(history.netRx.map((rx, i) => rx + (history.netTx[i] || 0)), 60, 16)} fill="rgba(34, 197, 94, 0.15)" />
														<path d={generateSparklinePath(history.netRx.map((rx, i) => rx + (history.netTx[i] || 0)), 60, 16)} fill="none" stroke="rgb(34, 197, 94)" stroke-width="1" />
													</svg>
												{:else}
													<div class="h-4 bg-muted/30 rounded animate-pulse"></div>
												{/if}
											</div>
											<!-- Disk I/O sparkline -->
											<div class="space-y-0">
												<div class="flex justify-between text-2xs">
													<span class="text-muted-foreground">{m.stacks_list_spark_disk()}</span>
													<span class="font-mono text-muted-foreground">{stats ? formatBytesCompact(stats.blockRead + stats.blockWrite) : '-'}</span>
												</div>
												{#if history?.diskR && history.diskR.length >= 2}
													<svg class="w-full h-4" viewBox="0 0 60 16" preserveAspectRatio="none">
														<path d={generateAreaPath(history.diskR.map((r, i) => r + (history.diskW[i] || 0)), 60, 16)} fill="rgba(251, 146, 60, 0.15)" />
														<path d={generateSparklinePath(history.diskR.map((r, i) => r + (history.diskW[i] || 0)), 60, 16)} fill="none" stroke="rgb(251, 146, 60)" stroke-width="1" />
													</svg>
												{:else}
													<div class="h-4 bg-muted/30 rounded animate-pulse"></div>
												{/if}
											</div>
										</div>
									{/if}
									<div class="flex flex-wrap gap-1.5 mb-2 text-2xs">
										<!-- Custom URL from dockhand.url label -->
										{#if parseCustomUrl(container.labels?.['dockhand.url'])}
											{@const stackParsedUrl = parseCustomUrl(container.labels?.['dockhand.url'])}
											{#if stackParsedUrl}
												<a
													href={stackParsedUrl.url}
													target="_blank"
													rel="noopener noreferrer"
													onclick={(e) => e.stopPropagation()}
													class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
													title={m.containers_list_open_in_new_tab({ url: stackParsedUrl.url })}
												>
													<Globe class="w-2.5 h-2.5" />
													<span class="max-w-[120px] truncate">{stackParsedUrl.name || stackParsedUrl.url.replace(/^https?:\/\//, '')}</span>
													<ExternalLink class="w-2.5 h-2.5 opacity-60" />
												</a>
											{/if}
										{:else}
											<!-- Traefik fallback URLs (#2). dockhand.url suppresses these, as does the
											     "Honor Traefik/Pangolin labels" setting being off. -->
											{#each ($appSettings.honorProxyLabels ? extractTraefikUrls(container.labels) : []) as t}
												<a
													href={t.url}
													target="_blank"
													rel="noopener noreferrer"
													onclick={(e) => e.stopPropagation()}
													class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
													title={m.containers_list_traefik_title({ router: t.router, url: t.url })}
												>
													<Globe class="w-2.5 h-2.5" />
													<span class="max-w-[120px] truncate">{t.url.replace(/^https?:\/\//, '')}</span>
													<ExternalLink class="w-2.5 h-2.5 opacity-60" />
												</a>
											{/each}
											<!-- Pangolin fallback URLs (#2 follow-up). Same suppression rules. -->
											{#each ($appSettings.honorProxyLabels ? extractPangolinUrls(container.labels) : []) as p}
												<a
													href={p.url}
													target="_blank"
													rel="noopener noreferrer"
													onclick={(e) => e.stopPropagation()}
													class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
													title={m.containers_list_pangolin_title({ resource: p.resource, url: p.url })}
												>
													<Globe class="w-2.5 h-2.5" />
													<span class="max-w-[120px] truncate">{p.displayName ?? p.url.replace(/^https?:\/\//, '')}</span>
													<ExternalLink class="w-2.5 h-2.5 opacity-60" />
												</a>
											{/each}
											<!-- caddy-docker-proxy fallback URLs (#1390). Same suppression rules. -->
											{#each ($appSettings.honorProxyLabels ? extractCaddyUrls(container.labels) : []) as c}
												<a
													href={c.url}
													target="_blank"
													rel="noopener noreferrer"
													onclick={(e) => e.stopPropagation()}
													class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
													title="Caddy {c.group}: {c.url}"
												>
													<Globe class="w-2.5 h-2.5" />
													<span class="max-w-[120px] truncate">{c.url.replace(/^https?:\/\//, '')}</span>
													<ExternalLink class="w-2.5 h-2.5 opacity-60" />
												</a>
											{/each}
										{/if}
										<!-- Clickable ports with range collapsing -->
										{#if container.ports.length > 0}
											{@const mappedPorts = formatPorts(container.ports)}
											{#each mappedPorts as port}
												{@const portParsed = parseCustomUrl(container.labels?.[`dockhand.port.${port.publicPort}.url`])}
												{@const portUrl = portParsed?.url || null}
												{@const url = portUrl || getPortUrl(port.publicPort, envOf(stack as Row))}
												{#if url}
													<a
														href={url}
														target="_blank"
														rel="noopener noreferrer"
														onclick={(e) => e.stopPropagation()}
														class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded {portUrl ? 'bg-primary/10 text-primary hover:bg-primary/20' : 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 hover:bg-blue-200 dark:hover:bg-blue-800'} transition-colors"
														title={m.containers_list_open_in_new_tab({ url })}
													>
														<code>{portParsed?.name ?? port.display}</code>
														<ExternalLink class="w-2.5 h-2.5 {portUrl ? 'opacity-60' : ''}" />
													</a>
												{:else}
													<span class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200">
														<code>{port.display}</code>
													</span>
												{/if}
											{/each}
										{/if}
										<!-- Network with IP -->
										{#if container.networks.length > 0}
											{@const ip = getContainerIp(container.networks)}
											<Tooltip.Root>
												<Tooltip.Trigger>
													<span class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200">
														<Network class="w-2.5 h-2.5" />
														{ip !== '-' ? ip : container.networks.length}
													</span>
												</Tooltip.Trigger>
												<Tooltip.Content class="whitespace-nowrap max-w-none">
													{#each container.networks as net}
														<div class="font-mono text-xs">{net.name}: {net.ipAddress || m.containers_list_no_ip()}</div>
													{/each}
												</Tooltip.Content>
											</Tooltip.Root>
										{/if}
										<!-- Volumes -->
										{#if container.volumeCount > 0}
											<span class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200" title={m.stacks_list_volumes_mounted({ count: container.volumeCount })}>
												<HardDrive class="w-2.5 h-2.5" />
												{container.volumeCount}
											</span>
										{/if}
									</div>
									<div class="flex items-center justify-between pt-2 border-t border-muted">
										<div class="flex gap-1">
											<button
												type="button"
												title={m.stacks_list_open_logs_inline()}
												onclick={(e) => { e.stopPropagation(); showContainerLogs(container, envOf(stack as Row)); }}
												class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer {currentLogsContainerId === ck ? 'bg-muted text-blue-500' : ''}"
											>
												<ScrollText class="w-3.5 h-3.5 {currentLogsContainerId === ck ? 'text-blue-500' : 'text-muted-foreground hover:text-foreground'}" />
											</button>
											<button
												type="button"
												title={m.stacks_list_open_logs_full_view()}
												onclick={(e) => { e.stopPropagation(); openOnEnv(`${base}/logs?container=${container.id}`, envOf(stack as Row)); }}
												class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
											>
												<FileOutput class="w-3.5 h-3.5 text-muted-foreground hover:text-foreground" />
											</button>
											{#if container.state === 'running' && $canAccess('containers', 'exec')}
												<button
													type="button"
													title={m.stacks_list_open_terminal()}
													onclick={(e) => { e.stopPropagation(); openOnEnv(`${base}/terminal?container=${container.id}`, envOf(stack as Row)); }}
													class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
												>
													<Terminal class="w-3.5 h-3.5 text-muted-foreground hover:text-foreground" />
												</button>
											{/if}
											{#if container.state === 'running' && $canAccess('containers', 'files')}
												<button
													type="button"
													title={m.containers_list_browse_files()}
													onclick={(e) => { e.stopPropagation(); browseFiles(container.id, container.name, envOf(stack)); }}
													class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
												>
													<FolderOpen class="w-3.5 h-3.5 text-muted-foreground hover:text-foreground" />
												</button>
											{/if}
											<button
												type="button"
												title={m.stacks_list_inspect_container()}
												onclick={(e) => { e.stopPropagation(); inspectContainer(container.id, container.name, envOf(stack)); }}
												class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
											>
												<Eye class="w-3.5 h-3.5 text-muted-foreground hover:text-foreground" />
											</button>
											{#if $canAccess('containers', 'create')}
												<button
													type="button"
													title={m.containers_list_edit()}
													onclick={(e) => { e.stopPropagation(); editContainer(container.id, !!container.ownContainer, envOf(stack)); }}
													class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
												>
													<Pencil class="w-3.5 h-3.5 text-muted-foreground hover:text-foreground" />
												</button>
											{/if}
										</div>
										<div class="relative flex gap-1">
											{#if operationError?.id === ck && operationError?.message}
												<div class="absolute bottom-full right-0 mb-1 z-50 bg-destructive text-destructive-foreground rounded-md shadow-lg p-2 text-xs flex items-start gap-2 max-w-lg w-max">
													<AlertTriangle class="w-3 h-3 flex-shrink-0 mt-0.5" />
													<span class="break-words">{operationError.message}</span>
													<button onclick={() => operationError = null} class="flex-shrink-0 hover:bg-white/20 rounded p-0.5">
														<X class="w-3 h-3" />
													</button>
												</div>
											{/if}
											{#if isLoading}
												<Loader2 class="w-3.5 h-3.5 animate-spin text-muted-foreground" />
											{:else}
												{#if container.state === 'paused'}
													{#if $canAccess('containers', 'unpause')}
														<button
															type="button"
															title={m.containers_list_unpause()}
															onclick={(e) => unpauseContainer(container.id, e, envOf(stack))}
															class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
														>
															<Play class="w-3.5 h-3.5 text-muted-foreground hover:text-emerald-500" />
														</button>
													{/if}
												{:else if container.state !== 'running'}
													{#if $canAccess('containers', 'start')}
														<button
															type="button"
															title={m.containers_list_start()}
															onclick={(e) => startContainer(container.id, e, envOf(stack))}
															class="p-1 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100 cursor-pointer"
														>
															<Play class="w-3.5 h-3.5 text-muted-foreground hover:text-emerald-500" />
														</button>
													{/if}
												{/if}
												{#if container.state === 'running'}
													{#if $canAccess('containers', 'restart')}
														<ConfirmPopover
															localized
															open={confirmRestartContainerId === ck}
															action={m.confirm_action_restart()}
															itemType={m.containers_item_container()}
															itemName={container.service}
															title={m.containers_list_restart()}
															onConfirm={() => restartContainer(container.id, envOf(stack))}
															onOpenChange={(open) => confirmRestartContainerId = open ? ck : null}
														>
															{#snippet children({ open })}
																<RotateCcw class="w-3.5 h-3.5 {open ? 'text-amber-500' : 'text-muted-foreground hover:text-amber-500'}" />
															{/snippet}
														</ConfirmPopover>
													{/if}
													{#if $canAccess('containers', 'pause')}
														<ConfirmPopover
															localized
															open={confirmPauseContainerId === ck}
															action={m.confirm_action_pause()}
															itemType={m.containers_item_container()}
															itemName={container.service}
															title={m.containers_list_pause()}
															onConfirm={() => pauseContainer(container.id, envOf(stack))}
															onOpenChange={(open) => confirmPauseContainerId = open ? ck : null}
														>
															{#snippet children({ open })}
																<Pause class="w-3.5 h-3.5 {open ? 'text-amber-500' : 'text-muted-foreground hover:text-amber-500'}" />
															{/snippet}
														</ConfirmPopover>
													{/if}
													{#if $canAccess('containers', 'stop')}
														<ConfirmPopover
															localized
															open={confirmStopContainerId === ck}
															action={m.confirm_action_stop()}
															itemType={m.containers_item_container()}
															itemName={container.service}
															title={m.containers_list_stop()}
															onConfirm={() => stopContainer(container.id, envOf(stack))}
															onOpenChange={(open) => confirmStopContainerId = open ? ck : null}
														>
															{#snippet children({ open })}
																<Square class="w-3.5 h-3.5 {open ? 'text-destructive' : 'text-muted-foreground hover:text-destructive'}" />
															{/snippet}
														</ConfirmPopover>
													{/if}
												{/if}
											{/if}
											{#if $canAccess('containers', 'remove')}
												<ConfirmPopover
													localized
													open={confirmRemoveContainerId === ck}
													action={m.confirm_action_remove()}
													itemType={m.containers_item_container()}
													itemName={container.service}
													title={m.containers_list_remove()}
													onConfirm={() => removeContainer(container.id, envOf(stack))}
													onOpenChange={(open) => confirmRemoveContainerId = open ? ck : null}
												>
													{#snippet children({ open })}
														<Trash2 class="w-3.5 h-3.5 {open ? 'text-destructive' : 'text-muted-foreground hover:text-destructive'}" />
													{/snippet}
												</ConfirmPopover>
											{/if}
										</div>
									</div>
								</div>
							{/each}
						</div>
					</div>
				{:else}
					<div class="p-4 pl-12 shadow-inner bg-muted/30">
						<div class="flex items-center justify-center gap-2 py-4 text-muted-foreground text-sm">
							<Box class="w-4 h-4" />
							<span>{m.stacks_list_no_containers()}</span>
						</div>
					</div>
				{/if}
			{/snippet}
		</DataGrid>

			<!-- Panels section - in vertical mode this is a column on the right with resize handle -->
			{#if layoutMode === 'vertical' && currentLogsContainerId}
				{@const activeLog = activeLogs.find(l => l.key === currentLogsContainerId)}
				{#if activeLog}
					<!-- Vertical resize handle -->
					<div
						role="separator"
						aria-orientation="vertical"
						class="w-2 cursor-ew-resize flex items-center justify-center hover:bg-muted transition-colors {isResizingWidth ? 'bg-muted' : ''}"
						onmousedown={startWidthResize}
					>
						<GripVertical class="w-4 h-8 text-zinc-600" />
					</div>

					<div class="flex flex-col gap-3 h-full overflow-hidden" style="width: {panelWidth}px; flex-shrink: 0;">
						<div class="flex-1 min-h-0">
							<LogsPanel
								containerId={activeLog.containerId}
								containerName={activeLog.containerName}
								visible={true}
								envId={activeLog.envId}
								fillHeight={true}
								onClose={() => closeLogs(activeLog.key)}
							/>
						</div>
					</div>
				{/if}
			{/if}
		</div>

		<!-- Panels for horizontal mode - below the table, full width -->
		{#if layoutMode === 'horizontal' && currentLogsContainerId}
			{@const activeLog = activeLogs.find(l => l.key === currentLogsContainerId)}
			{#if activeLog}
				<LogsPanel
					containerId={activeLog.containerId}
					containerName={activeLog.containerName}
					visible={true}
					envId={activeLog.envId}
					onClose={() => closeLogs(activeLog.key)}
				/>
			{/if}
		{/if}
	{/if}
</div>

<!-- Create Stack Modal -->
<StackModal
	bind:open={showCreateModal}
	mode="create"
	envChoices={$environmentsInScope}
	onClose={() => showCreateModal = false}
	onSuccess={fetchStacks}
/>

<!-- Edit Stack Modal -->
<StackModal
	bind:open={showEditModal}
	mode="edit"
	stackName={editingStackName}
	envId={multi ? editingStackEnvId : envId}
	ownStack={editingStackOwn}
	readonly={stackModalReadonly}
	gitInfo={stackModalGitInfo}
	onClose={() => {
		showEditModal = false;
		editingStackName = '';
		editingStackOwn = false;
		stackModalReadonly = false;
		stackModalGitInfo = null;
		reloadTags();
	}}
	onConvertToGit={editStackConvertHandler}
	onSuccess={fetchStacks}
/>

{#if reviewTarget}
	<GitReviewModal
		bind:open={showReview}
		gitStackId={reviewTarget.gitStackId}
		stackName={reviewTarget.stackName}
		stackIcon={reviewTarget.icon}
		envId={reviewTarget.envId}
		canDeploy={reviewTarget.canDeploy}
		recreates={reviewRecreates}
		onDeployed={fetchStacks}
	/>
{/if}

<GitStackModal
	bind:open={showGitModal}
	gitStack={editingGitStack}
	convertStackName={convertingStackName}
	{untrackedStackName}
	environmentId={multi ? editingGitStackEnvId : envId}
	envChoices={multi ? $environmentsInScope : []}
	icon={editingGitStack ? (stackSources[multi ? rowKeyOf(true, editingGitStackEnvId, editingGitStack.stackName) : editingGitStack.stackName]?.icon ?? null) : null}
	repositories={gitRepositories}
	credentials={gitCredentials}
	onClose={() => {
		showGitModal = false;
		editingGitStack = null;
		reloadTags();
		convertingStackName = null;
		untrackedStackName = null;
	}}
	onConvertToLocal={editingGitStack ? () => convertGitStackToLocal(editingGitStack.stackName, editingGitStack.id) : null}
	onSaved={fetchStacks}
/>

<ImportStackModal
	bind:open={showImportModal}
	onClose={() => showImportModal = false}
	onAdopted={fetchStacks}
/>

<DeleteStackModal
	bind:open={showDeleteModal}
	stackName={deleteStackName}
	envId={multi ? deleteStackEnvId : (envId ?? null)}
	stackIcon={stackSources[multi ? rowKeyOf(true, deleteStackEnvId, deleteStackName) : deleteStackName]?.icon}
	onConfirm={(opts) => removeStack(deleteStackName, opts, multi ? deleteStackEnvId : envId)}
/>

<ComposeOutputModal
	bind:open={composeOutputOpen}
	title={composeOutputTitle}
	lines={composeOutputLines}
	running={composeOutputRunning}
	ok={composeOutputOk}
	ms={composeOutputMs}
	exitCode={composeOutputExitCode}
	stackName={composeOutputStackName}
	stackIcon={composeOutputStackName ? stackSources[multi ? rowKeyOf(true, composeOutputEnvId, composeOutputStackName) : composeOutputStackName]?.icon ?? null : null}
	envId={multi ? composeOutputEnvId : (envId ?? null)}
/>

<ContainerInspectModal
	bind:open={showInspectModal}
	containerId={inspectContainerId}
	containerName={inspectContainerName}
	envId={multi ? containerActionEnvId : envId}
	onRename={(newName) => {
		inspectContainerName = newName;
		fetchStacks();
	}}
	onStart={$canAccess('containers', 'start') ? (id) => startContainer(id, null, containerActionEnvId) : undefined}
	onStop={$canAccess('containers', 'stop') ? (id) => stopContainer(id, containerActionEnvId) : undefined}
	onRestart={$canAccess('containers', 'restart') ? (id) => restartContainer(id, containerActionEnvId) : undefined}
	onRemove={$canAccess('containers', 'remove') ? (id) => removeContainer(id, containerActionEnvId) : undefined}
	onEdit={$canAccess('containers', 'edit') ? (id) => editContainer(id, !!findStackContainer(id, containerActionEnvId)?.ownContainer, containerActionEnvId) : undefined}
	onUpdate={$canAccess('containers', 'create')
		? (id, name) => updateSingleContainer(id, name, containerActionEnvId)
		: undefined}
/>

<EditContainerModal
	bind:open={showEditContainerModal}
	containerId={editContainerId}
	envId={multi ? containerActionEnvId : envId}
	ownContainer={editOwnContainer}
	onClose={() => (showEditContainerModal = false)}
	onSuccess={fetchStacks}
	onRepullImage={$canAccess('containers', 'create')
		? (id, name) => updateSingleContainer(id, name, containerActionEnvId)
		: undefined}
/>

<FileBrowserModal
	bind:open={showFileBrowserModal}
	containerId={fileBrowserContainerId}
	containerName={fileBrowserContainerName}
	envId={(multi ? containerActionEnvId : envId) ?? undefined}
	onclose={() => showFileBrowserModal = false}
/>

<BatchUpdateModal
	bind:open={showBatchUpdateModal}
	containerIds={singleUpdateContainerId ? [singleUpdateContainerId] : []}
	containerNames={singleUpdateContainerId && singleUpdateContainerName ? new Map([[singleUpdateContainerId, singleUpdateContainerName]]) : new Map()}
	envId={multi ? containerActionEnvId : envId}
	vulnerabilityCriteria={envHasScanning ? envVulnerabilityCriteria : 'never'}
	criteriaPerEnv={multi}
	onClose={() => { showBatchUpdateModal = false; singleUpdateContainerId = null; singleUpdateContainerName = null; }}
	onComplete={handleSingleUpdateComplete}
/>

<VersionUpdateModal
	bind:container={versionModalContainer}
	newerVersion={versionModalContainer?.newerVersion ?? null}
	envId={multi ? envOf(versionModalStack) : envId}
	composeStack={versionModalComposeStack}
	canRedeploy={!!versionModalStack && !getStackSystemType(versionModalStack)}
	onComposeUpdated={fetchStacks}
/>

<BatchOperationModal
	bind:open={showBatchOpModal}
	title={batchOpTitle}
	operation={batchOpOperation}
	entityType="stacks"
	items={batchOpItems}
	envId={envId ?? undefined}
	options={{ force: true }}
	onClose={() => showBatchOpModal = false}
	onComplete={handleBatchComplete}
/>

{#if errorDialogData}
	<ErrorDialog
		open={true}
		title={errorDialogData.title}
		message={errorDialogData.message}
		onClose={() => errorDialogData = null}
	/>
{/if}
