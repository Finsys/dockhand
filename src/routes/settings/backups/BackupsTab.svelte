<script lang="ts">
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Input } from '$lib/components/ui/input';
	import { SearchInput } from '$lib/components/ui/search-input';
	import * as Select from '$lib/components/ui/select';
	import { DataGrid } from '$lib/components/data-grid';
	import { Plus, Trash2, Pencil, HardDrive, Server, CheckCircle, XCircle, AlertCircle, Wifi, Database, RefreshCw, FolderSync, Archive, Loader2, Save, CircleHelp, Unlock, PackageCheck, Eraser, BarChart3, Wrench, FolderCheck, KeyRound } from 'lucide-svelte';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import { Label } from '$lib/components/ui/label';
	import { appSettings } from '$lib/stores/settings';
	import { currentEnvironment, appendEnvParam } from '$lib/stores/environment';
	import * as Dialog from '$lib/components/ui/dialog';
	import * as Table from '$lib/components/ui/table';
	import { formatDateTime, formatRelativeTime } from '$lib/stores/settings';
	import { FolderOpen, Box, Layers, FileStack, Camera, ChevronRight, ChevronDown } from 'lucide-svelte';
	import { formatBytes } from '$lib/utils/format';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { bulkDeleteSnapshots, bulkDeleteToast, bulkDeleteFailure } from '$lib/utils/backup';
	import BulkDeleteSnapshotsDialog from '$lib/components/BulkDeleteSnapshotsDialog.svelte';
	import BulkDeleteErrorDialog from '$lib/components/BulkDeleteErrorDialog.svelte';
	import EnvironmentIcon from '$lib/components/EnvironmentIcon.svelte';
	import { LoadingState } from '$lib/components/ui/loading-state';
	import { getRepoTypeIcon, getRepoTypeLabel } from '$lib/utils/backup';
	import { shouldSaveBackupImage, syncBackupImageFromStore } from '$lib/utils/backup-image';
	import { summarizeTestResults, formatTestSummary, type TestOutcome } from '$lib/utils/backup-test-summary';
	import SnapshotBrowser from '../../containers/SnapshotBrowser.svelte';
	import type { IconComponent } from '$lib/types';
	import ConfirmPopover from '$lib/components/ConfirmPopover.svelte';
	import { canAccess } from '$lib/stores/auth';
	import DestinationModal from './DestinationModal.svelte';
	import BackupLogModal from '../../backups/BackupLogModal.svelte';
	import { watchJob, readJobResponse } from '$lib/utils/sse-fetch';
	import RotatePasswordModal from './RotatePasswordModal.svelte';
	import { EmptyState } from '$lib/components/ui/empty-state';
	import { m } from '$lib/paraglide/messages.js';
	import { splitAtName } from '$lib/i18n/split';

	interface Destination {
		id: number;
		name: string;
		repository: string;
		envVars?: Record<string, string>;
		flags?: string;
		lastTestStatus?: string | null;
		lastTestError?: string | null;
		lastTestAt?: string | null;
		createdAt: string;
		updatedAt: string;
	}

	interface BackupConfig {
		id: number;
		destinationId: number;
		targetName: string;
		type: string;
	}

	let destinations = $state<Destination[]>([]);
	let configs = $state<BackupConfig[]>([]);
	let environments = $state<Array<{ id: number; name: string; icon?: string }>>([]);
	let loading = $state(true);
	let showModal = $state(false);
	let editingDest = $state<Destination | null>(null);
	let confirmDeleteId = $state<number | null>(null);
	let confirmAction = $state<{ destId: number; task: string } | null>(null);
	let searchQuery = $state('');
	// Sort + status filter for the destinations grid.
	let destSort = $state<{ field: string; direction: 'asc' | 'desc' }>({ field: 'name', direction: 'asc' });
	let statusFilter = $state<'all' | 'success' | 'needs_init' | 'failed'>('all');
	let testingId = $state<number | null>(null);

	let testingAll = $state(false);
	// Shared live-log modal for every restic maintenance action (verify/check/prune/
	// repair/unlock) — the same BackupLogModal used by backup/restore, so all
	// destination actions share one elegant log UI instead of a raw toast dump.
	let actionLogOpen = $state(false);
	let actionLogTitle = $state('');
	let actionLogIcon = $state<any>(undefined);
	let actionLogStatus = $state<'running' | 'success' | 'error'>('running');
	let actionLogLogs = $state<string[]>([]);
	let actionLogError = $state('');
	let rotateModalOpen = $state(false);
	let rotateDestId = $state(0);
	let rotateDestName = $state('');
	let repoStats = $state<Map<number, { totalSize: number; totalFiles: number; snapshots: number }>>(new Map());
	let loadingStats = $state<Set<number>>(new Set());

	async function fetchRepoStats(destId: number) {
		const s = new Set(loadingStats); s.add(destId); loadingStats = s;
		try {
			// Polled as a job: stats on a large repo outlast a reverse proxy's read timeout.
			const res = await fetch(`/api/backup/destinations/${destId}/task`, {
				method: 'POST', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ task: 'stats' })
			});
			const data = await readJobResponse(res) as { success?: boolean; error?: string; stats?: any };
			if (data.success && data.stats) {
				const m = new Map(repoStats);
				m.set(destId, data.stats);
				repoStats = m;
			}
		} catch {} finally {
			const s2 = new Set(loadingStats); s2.delete(destId); loadingStats = s2;
		}
	}

	async function testAllDestinations() {
		testingAll = true;

		// Clear statuses so UI shows spinners
		for (const dest of destinations) {
			dest.lastTestStatus = null;
		}
		destinations = [...destinations];
		repoStats = new Map();

		// Run all tests + stats in parallel, update UI incrementally. Collect the
		// three-way outcome per destination; a needs-init repo is NOT a failure.
		const outcomes = await Promise.all(destinations.map(async (dest): Promise<TestOutcome> => {
			try {
				const res = await fetch(`/api/backup/destinations/${dest.id}/test`, { method: 'POST' });
				const data = await res.json();
				if (data.success) {
					dest.lastTestStatus = 'success';
					destinations = [...destinations];
					await fetchRepoStats(dest.id);
					return 'success';
				}
				const status: TestOutcome = data.status === 'needs_init' ? 'needs_init' : 'failed';
				dest.lastTestStatus = status;
				dest.lastTestError = data.error || null;
				destinations = [...destinations];
				return status;
			} catch {
				dest.lastTestStatus = 'failed';
				destinations = [...destinations];
				return 'failed';
			}
		}));

		testingAll = false;
		const summary = formatTestSummary(summarizeTestResults(outcomes));
		toast[summary.severity](summary.text);
	}

	// Backup helper image setting
	// Pre-filled from the store, which carries the API's real version-pinned default
	// (fnsys/dockhand-backup:<version>). No local `:latest` guess — that value is
	// wrong (the engine uses the versioned image) and misleading to persist.
	let backupImage = $state($appSettings.defaultBackupImage);
	// The value we loaded the field with. We persist ONLY when the user changed it,
	// so leaving the pre-filled versioned default untouched keeps the DB row empty and
	// the engine keeps tracking the app version across upgrades (see backup-image.ts).
	let backupImageInitial = $state($appSettings.defaultBackupImage);
	let savingImage = $state(false);
	let imageSavedOk = $state(false);

	$effect(() => {
		const synced = syncBackupImageFromStore(
			backupImage,
			backupImageInitial,
			$appSettings.defaultBackupImage
		);
		backupImage = synced.current;
		backupImageInitial = synced.initial;
	});

	async function saveBackupImage() {
		if (!shouldSaveBackupImage(backupImage, backupImageInitial)) {
			// Unchanged — nothing to persist. Give the same confirmation feedback.
			imageSavedOk = true;
			setTimeout(() => { imageSavedOk = false; }, 2000);
			return;
		}
		savingImage = true;
		try {
			const res = await fetch('/api/settings/general', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ defaultBackupImage: backupImage })
			});
			if (res.ok) {
				await appSettings.refresh();
				backupImage = $appSettings.defaultBackupImage;
				backupImageInitial = backupImage;
				imageSavedOk = true;
				setTimeout(() => { imageSavedOk = false; }, 2000);
			}
			else toast.error(m.settings_backups_save_failed());
		} catch { toast.error(m.settings_backups_save_failed()); }
		finally { savingImage = false; }
	}

	// Backup helper container network (mirrors the scanner's). A repo reachable only on a
	// user-defined network needs the helper to join it instead of the default bridge.
	let backupNetworkMode = $derived($appSettings.defaultBackupNetworkMode);
	let backupDns = $derived($appSettings.defaultBackupDns);
	// The host's own user-defined networks (e.g. `anton`), so the point of the setting - join
	// a user-defined network - is reachable from the dropdown, not just host/bridge/none. The
	// setting is global, so these come from the current environment as a convenience; the saved
	// value is a plain network name and is kept even when it is not in this host's list.
	let hostNetworks = $state<string[]>([]);
	async function loadHostNetworks() {
		const envId = $currentEnvironment?.id;
		if (envId == null) { hostNetworks = []; return; }
		try {
			const res = await fetch(appendEnvParam('/api/networks', envId));
			if (!res.ok) { hostNetworks = []; return; }
			const nets = (await res.json()) as { name?: string }[];
			// Drop the built-ins already offered as fixed options; keep user-defined names.
			hostNetworks = nets
				.map((n) => n.name)
				.filter((n): n is string => !!n && !['bridge', 'host', 'none'].includes(n));
		} catch {
			hostNetworks = [];
		}
	}
	$effect(() => { void $currentEnvironment?.id; loadHostNetworks(); });
	async function saveBackupNetwork(body: Record<string, unknown>) {
		try {
			const res = await fetch('/api/settings/general', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body)
			});
			if (res.ok) await appSettings.refresh();
			else toast.error(m.settings_backups_save_failed());
		} catch { toast.error(m.settings_backups_save_failed()); }
	}
	function handleBackupNetworkModeChange(value: string | undefined) {
		const next = (value ?? '').trim();
		if (next !== backupNetworkMode) saveBackupNetwork({ defaultBackupNetworkMode: next });
	}
	function handleBackupDnsBlur(e: Event) {
		const cleaned = (e.target as HTMLInputElement).value
			.split(',').map((s) => s.trim()).filter(Boolean);
		const unchanged = cleaned.length === backupDns.length && cleaned.every((v, i) => v === backupDns[i]);
		if (!unchanged) saveBackupNetwork({ defaultBackupDns: cleaned });
	}
	let initializingId = $state<number | null>(null);
	let runningTask = $state<{ destId: number; task: string } | null>(null);

	const REPO_TASK_TITLES: Record<string, string> = {
		unlock: m.settings_backups_task_unlock(),
		prune: m.settings_backups_task_prune(),
		check: m.settings_backups_task_check(),
		'repair-index': m.settings_backups_task_repair_index(),
		'repair-snapshots': m.settings_backups_task_repair_snapshots()
	};

	async function runRepoTask(destId: number, task: string) {
		runningTask = { destId, task };
		// `stats` is a silent read that only populates the cells — no log modal.
		if (task === 'stats') {
			try {
				const res = await fetch(`/api/backup/destinations/${destId}/task`, {
					method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ task })
				});
				const data = await readJobResponse(res) as { success?: boolean; error?: string; stats?: any };
				if (data.success && data.stats) {
					const m = new Map(repoStats);
					m.set(destId, data.stats);
					repoStats = m;
				} else if (!data.success) {
					toast.error(data.error || m.settings_backups_stats_failed());
				}
			} catch (err: any) {
				toast.error(err.message || m.settings_backups_stats_failed());
			} finally {
				runningTask = null;
			}
			return;
		}

		const dest = destinations.find((d) => d.id === destId);
		await streamRepoAction(
			`${REPO_TASK_TITLES[task] || task}${dest ? ` - ${dest.name}` : ''}`,
			`/api/backup/destinations/${destId}/task`,
			{ task },
			dest?.repository
		);
		runningTask = null;
	}

	function verifyDestination(dest: any) {
		streamRepoAction(`${m.settings_backups_task_verify()} - ${dest.name}`, `/api/backup/destinations/${dest.id}/verify`, {}, dest.repository);
	}

	/** Run a restic maintenance action, streaming its output live into the shared
	 *  BackupLogModal (identical UX to backup/restore logs). */
	async function streamRepoAction(title: string, url: string, body: Record<string, unknown>, repository?: string) {
		actionLogTitle = title;
		actionLogIcon = repository ? getRepoTypeIcon(repository) : undefined;
		actionLogStatus = 'running';
		actionLogLogs = [];
		actionLogError = '';
		actionLogOpen = true;
		try {
			const res = await fetch(url, {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
			});
			const data = await res.json();
			if (data.jobId) {
				const result = await watchJob(data.jobId, (line) => {
					const d = line.data as any;
					if (line.event === 'progress' && d?.message) {
						actionLogLogs = [...actionLogLogs, d.message];
					}
				}) as any;
				if (result?.success === false) {
					actionLogStatus = 'error';
					actionLogError = result.error || m.settings_backups_action_failed();
				} else {
					actionLogStatus = 'success';
				}
			} else if (data.error) {
				actionLogStatus = 'error';
				actionLogError = data.error;
			} else {
				// Backward-compat JSON path (Accept negotiated to one-shot): show result.
				actionLogStatus = data.success ? 'success' : 'error';
				if (!data.success) actionLogError = data.error || m.settings_backups_action_failed();
			}
		} catch (err: any) {
			actionLogStatus = 'error';
			actionLogError = err.message || m.settings_backups_action_failed();
		}
	}

	// Browse repository snapshots
	let browseOpen = $state(false);
	let browseDestId = $state(0);
	let browseDestName = $state('');
	let browseDestRepo = $state('');
	let browseSnapshots = $state<any[]>([]);
	let browseLoading = $state(false);
	const browseTitle = splitAtName(m.settings_backups_browse_title);

	// Multi-select bulk delete for the repo browser (shared helper + dialog). All snapshots
	// here belong to the one browsed destination (browseDestId).
	let selectedSnapshots = $state<Set<string>>(new Set());
	let bulkDialogOpen = $state(false);
	let bulkDeleting = $state(false);
	let bulkDeleteErrorOpen = $state(false);
	let bulkDeleteError = $state('');
	let bulkDeleteErrorDeleted = $state(0);
	function toggleSnapshotSel(id: string) {
		const next = new Set(selectedSnapshots);
		if (next.has(id)) next.delete(id); else next.add(id);
		selectedSnapshots = next;
	}
	function toggleGroupAll(snaps: any[]) {
		const all = snaps.length > 0 && snaps.every((s) => selectedSnapshots.has(s.id));
		const next = new Set(selectedSnapshots);
		if (all) for (const s of snaps) next.delete(s.id);
		else for (const s of snaps) next.add(s.id);
		selectedSnapshots = next;
	}
	async function bulkDeleteBrowsed() {
		const targets = browseSnapshots
			.filter((s) => selectedSnapshots.has(s.id))
			.map((s) => ({ id: s.id, _destinationId: browseDestId }));
		if (targets.length === 0) return;
		bulkDeleting = true;
		try {
			const result = await bulkDeleteSnapshots(targets);
			const failure = bulkDeleteFailure(result);
			if (failure) {
				bulkDeleteError = failure.error;
				bulkDeleteErrorDeleted = failure.deleted;
				bulkDeleteErrorOpen = true;
			} else {
				const t = bulkDeleteToast(result);
				toast[t.type](t.message);
			}
			selectedSnapshots = new Set();
			const dest = destinations.find((d) => d.id === browseDestId);
			if (dest) await browseDestination(dest);
		} finally {
			bulkDeleting = false;
			bulkDialogOpen = false;
		}
	}
	const browseSelectedCount = $derived(browseSnapshots.filter((s) => selectedSnapshots.has(s.id)).length);

	function snapName(snap: any): string {
		return (snap.tags || []).find((t: string) => t.startsWith('dockhand:name='))?.replace('dockhand:name=', '') || '';
	}
	function snapType(snap: any): string {
		return (snap.tags || []).find((t: string) => t.startsWith('dockhand:type='))?.replace('dockhand:type=', '') || '';
	}
	// Environment a snapshot belongs to, from its dockhand:envid tag. Returns the
	// resolved env (name + icon) when it still exists, { missing: true } when the
	// env was deleted, or null when the snapshot is unscoped ('local', no envid tag).
	function snapEnv(snap: any): { id: number; name: string; icon: string } | { missing: true } | null {
		const tag = (snap.tags || []).find((t: string) => t.startsWith('dockhand:envid='));
		if (!tag) return null;
		const id = parseInt(tag.replace('dockhand:envid=', ''));
		if (isNaN(id)) return null;
		const env = environments.find((e) => e.id === id);
		return env ? { id: env.id, name: env.name, icon: env.icon || 'globe' } : { missing: true };
	}
	let browseFilterName = $state('');
	let browseFilterEnv = $state('');
	// DataGrid sort + expand state for the repo-snapshots grid.
	let browseGridSort = $state<{ field: string; direction: 'asc' | 'desc' }>({ field: 'latest', direction: 'desc' });
	let browseExpandedKeys = $state<Set<unknown>>(new Set());

	type SnapGroup = {
		key: string; name: string; type: string;
		env: { id: number; name: string; icon: string } | { missing: true } | null;
		envLabel: string; snapshots: any[]; latest: string; count: number;
	};

	// Group the repo's snapshots by owning environment + target name. Source is the
	// snapshot tags (name/type/envid), NOT backup_configs — so this works on a fresh
	// instance with no configs (the restore-on-new-box case). Env is resolved eagerly
	// in-memory from the already-fetched tags + environments list (no per-snapshot I/O).
	const browseGroups = $derived.by(() => {
		const nf = browseFilterName.trim().toLowerCase();
		const ef = browseFilterEnv.trim().toLowerCase();
		const groups = new Map<string, SnapGroup>();
		for (const s of browseSnapshots) {
			const name = snapName(s);
			const e = snapEnv(s);
			const envLabel = e ? ('missing' in e ? 'missing' : e.name) : '';
			if (nf && !name.toLowerCase().includes(nf)) continue;
			if (ef && !envLabel.toLowerCase().includes(ef)) continue;
			const envKey = e ? ('missing' in e ? 'missing' : String(e.id)) : 'local';
			const gkey = `${envKey}:${name}`;
			let g = groups.get(gkey);
			if (!g) { g = { key: gkey, name, type: snapType(s), env: e, envLabel, snapshots: [], latest: '', count: 0 }; groups.set(gkey, g); }
			g.snapshots.push(s);
		}
		const arr = [...groups.values()];
		for (const g of arr) {
			g.snapshots.sort((a, b) => (b.time ?? '').localeCompare(a.time ?? ''));
			g.latest = g.snapshots[0]?.time ?? '';
			g.count = g.snapshots.length;
		}
		const { field, direction } = browseGridSort;
		const key = (g: SnapGroup) =>
			field === 'type' ? g.type :
			field === 'envLabel' ? g.envLabel :
			field === 'latest' ? g.latest :
			field === 'count' ? String(g.count).padStart(6, '0') :
			g.name;
		arr.sort((a, b) => {
			const ka = key(a), kb = key(b);
			const cmp = ka < kb ? -1 : ka > kb ? 1 : 0;
			return direction === 'asc' ? cmp : -cmp;
		});
		return arr;
	});

	function toggleBrowseGroup(g: SnapGroup) {
		const next = new Set(browseExpandedKeys);
		next.has(g.key) ? next.delete(g.key) : next.add(g.key);
		browseExpandedKeys = next;
	}


	// Snapshot file browser
	let snapshotBrowseOpen = $state(false);
	let snapshotBrowseId = $state('');
	let snapshotBrowseDestId = $state(0);
	let snapshotBrowseName = $state('');

	async function browseDestination(dest: Destination) {
		browseDestId = dest.id;
		browseDestName = dest.name;
		browseDestRepo = dest.repository;
		browseSnapshots = [];
		selectedSnapshots = new Set(); // don't carry a prior destination's selection over
		browseOpen = true;
		browseLoading = true;
		try {
			// List all snapshots in this destination (no configId filter). Job-polling so a
			// slow `restic snapshots` behind a proxy isn't aborted at ~15s.
			const res = await fetch(`/api/backup/snapshots?destinationId=${dest.id}`, {
				headers: { Accept: 'text/event-stream' }
			});
			const d = await readJobResponse(res);
			if (d?.error) {
				const errMsg = d.error || m.settings_backups_list_snapshots_failed();
				try { const p = JSON.parse(errMsg); toast.error(p.message || errMsg); } catch { toast.error(errMsg); }
			} else {
				browseSnapshots = d.snapshots ?? d;
			}
		} catch { toast.error(m.settings_backups_list_snapshots_failed()); }
		finally { browseLoading = false; }
	}

	const getTypeIcon = getRepoTypeIcon;
	/**
	 * The repository's type for the grid. Only the two prose labels are translated -
	 * S3, SFTP and the rest are product names. getRepoTypeLabel stays free of i18n so
	 * server code can keep importing it.
	 */
	function getTypeLabel(repository: string): string {
		const raw = getRepoTypeLabel(repository);
		if (raw === 'Local') return m.settings_backups_repo_type_local();
		if (raw === 'Unknown') return m.settings_backups_repo_type_unknown();
		return raw;
	}

	function getUsageCount(destId: number): { containers: number; stacks: number } {
		const related = configs.filter(c => c.destinationId === destId);
		return {
			containers: related.filter(c => c.type === 'container').length,
			stacks: related.filter(c => c.type === 'stack').length
		};
	}

	const filteredDestinations = $derived.by(() => {
		const q = searchQuery.trim().toLowerCase();
		let rows = destinations.filter(d => {
			if (q && !(
				d.name.toLowerCase().includes(q) ||
				d.repository.toLowerCase().includes(q) ||
				getTypeLabel(d.repository).toLowerCase().includes(q)
			)) return false;
			if (statusFilter !== 'all' && (d.lastTestStatus ?? '') !== statusFilter) return false;
			return true;
		});
		// Sort key per column. 'status' orders by a fixed rank so like statuses group.
		const statusRank: Record<string, number> = { success: 0, needs_init: 1, failed: 2, '': 3 };
		const key = (d: Destination) =>
			destSort.field === 'type' ? getTypeLabel(d.repository) :
			destSort.field === 'repository' ? d.repository :
			destSort.field === 'status' ? String(statusRank[d.lastTestStatus ?? ''] ?? 3) :
			d.name;
		rows = [...rows].sort((a, b) => {
			const ka = key(a).toLowerCase(), kb = key(b).toLowerCase();
			const cmp = ka < kb ? -1 : ka > kb ? 1 : 0;
			return destSort.direction === 'asc' ? cmp : -cmp;
		});
		return rows;
	});

	async function fetchData() {
		loading = true;
		repoStats = new Map();
		try {
			const [destRes, configRes, envRes] = await Promise.all([
				fetch('/api/backup/destinations'),
				fetch('/api/backup/configs'),
				fetch('/api/environments')
			]);
			destinations = await destRes.json();
			const configData = await configRes.json();
			configs = Array.isArray(configData) ? configData : [];
			if (envRes.ok) { const envData = await envRes.json(); environments = Array.isArray(envData) ? envData : []; }
		} catch (error) {
			console.error('Failed to fetch backup data:', error);
			toast.error(m.settings_backups_load_failed());
		} finally {
			loading = false;
		}
	}

	async function openModal(dest?: Destination) {
		if (dest) {
			// The LIST endpoint omits envVars (cloud creds) for security.
			// Re-fetch the single destination so the modal can pre-fill the
			// credential fields.
			try {
				const res = await fetch(`/api/backup/destinations/${dest.id}`);
				if (res.ok) {
					editingDest = await res.json();
				} else {
					editingDest = dest; // fall back to what we have
				}
			} catch {
				editingDest = dest;
			}
		} else {
			editingDest = null;
		}
		showModal = true;
	}

	async function testDestination(id: number) {
		testingId = id;
		try {
			const res = await fetch(`/api/backup/destinations/${id}/test`, { method: 'POST' });
			const data = await res.json();
			if (data.success) {
				toast.success(m.settings_backups_test_successful());
			} else if (data.status === 'needs_init') {
				toast.warning(data.error || m.settings_backups_repo_needs_init());
			} else {
				toast.error(data.error || m.settings_backups_test_failed());
			}
		} catch { toast.error(m.settings_backups_test_failed()); }
		finally { testingId = null; await fetchData(); }
	}

	async function initDestination(id: number) {
		initializingId = id;
		try {
			const res = await fetch(`/api/backup/destinations/${id}/init`, { method: 'POST' });
			const data = await res.json();
			toast[data.success ? 'success' : 'error'](data.message || data.error || m.settings_backups_init_failed());
		} catch { toast.error(m.settings_backups_init_failed()); }
		finally { initializingId = null; await fetchData(); }
	}

	async function deleteDestination(id: number) {
		try {
			const response = await fetch(`/api/backup/destinations/${id}`, { method: 'DELETE' });
			if (response.ok) {
				await fetchData();
				toast.success(m.settings_backups_deleted());
			} else {
				const data = await response.json();
				toast.error(data.error || m.settings_backups_delete_failed());
			}
		} catch { toast.error(m.settings_backups_delete_failed()); }
	}

	onMount(() => { fetchData(); });
</script>

<div class="space-y-4">
	<!-- Backup helper image -->
	<div class="flex items-center gap-3 p-3 border rounded-md bg-muted/20">
		<Label class="text-xs shrink-0 flex items-center gap-1.5">
			{m.settings_backups_helper_image()}
			<Tooltip.Provider delayDuration={200}>
				<Tooltip.Root>
					<Tooltip.Trigger>
						<CircleHelp class="w-3 h-3 text-muted-foreground/70 cursor-help" />
					</Tooltip.Trigger>
					<Tooltip.Portal>
						<Tooltip.Content side="bottom" sideOffset={4} class="!w-80 text-xs">
							{m.settings_backups_helper_image_hint()}
						</Tooltip.Content>
					</Tooltip.Portal>
				</Tooltip.Root>
			</Tooltip.Provider>
		</Label>
		<Input bind:value={backupImage} class="w-80" />
		<Button variant="outline" size="sm" class="h-8" onclick={saveBackupImage} disabled={savingImage}>
			{#if savingImage}<Loader2 class="w-3.5 h-3.5 animate-spin" />{:else if imageSavedOk}<CheckCircle class="w-3.5 h-3.5 text-green-500" />{:else}<Save class="w-3.5 h-3.5" />{/if}
		</Button>
	</div>

	<!-- Backup helper container network (for repos only reachable on a user-defined network) -->
	<div class="flex items-center gap-3 p-3 border rounded-md bg-muted/20">
		<Label for="backup-network-mode" class="text-xs shrink-0 flex items-center gap-1.5">
			{m.settings_backups_helper_network()}
			<Tooltip.Provider delayDuration={200}>
				<Tooltip.Root>
					<Tooltip.Trigger>
						<CircleHelp class="w-3 h-3 text-muted-foreground/70 cursor-help" />
					</Tooltip.Trigger>
					<Tooltip.Portal>
						<Tooltip.Content side="bottom" sideOffset={4} class="!w-80 text-xs">
							{m.settings_backups_helper_network_hint()}
						</Tooltip.Content>
					</Tooltip.Portal>
				</Tooltip.Root>
			</Tooltip.Provider>
		</Label>
		<Select.Root type="single" value={backupNetworkMode} onValueChange={handleBackupNetworkModeChange}>
			<Select.Trigger id="backup-network-mode" class="w-44">
				<span>{backupNetworkMode || m.settings_backups_helper_network_default()}</span>
			</Select.Trigger>
			<Select.Content>
				<Select.Item value="">{m.settings_backups_helper_network_default()}</Select.Item>
				<Select.Item value="host">host</Select.Item>
				<Select.Item value="bridge">bridge</Select.Item>
				<Select.Item value="none">none</Select.Item>
				{#each hostNetworks as net (net)}
					<Select.Item value={net}>{net}</Select.Item>
				{/each}
				{#if backupNetworkMode && !['host', 'bridge', 'none', ...hostNetworks].includes(backupNetworkMode)}
					<Select.Item value={backupNetworkMode}>{backupNetworkMode}</Select.Item>
				{/if}
			</Select.Content>
		</Select.Root>
		<Label for="backup-dns" class="text-xs shrink-0 flex items-center gap-1.5 ml-2">
			{m.containers_settings_dns_servers()}
			<Tooltip.Provider delayDuration={200}>
				<Tooltip.Root>
					<Tooltip.Trigger>
						<CircleHelp class="w-3 h-3 text-muted-foreground/70 cursor-help" />
					</Tooltip.Trigger>
					<Tooltip.Portal>
						<Tooltip.Content side="bottom" sideOffset={4} class="!w-80 text-xs">
							{m.settings_backups_helper_dns_hint()}
						</Tooltip.Content>
					</Tooltip.Portal>
				</Tooltip.Root>
			</Tooltip.Provider>
		</Label>
		<Input id="backup-dns" value={backupDns.join(', ')} onblur={handleBackupDnsBlur} class="w-64" placeholder="1.1.1.1, 8.8.8.8" />
	</div>

	<div class="flex justify-between items-center">
		<div class="flex items-center gap-3">
			<SearchInput bind:value={searchQuery} placeholder={m.settings_backups_filter_placeholder()} class="h-8 w-64 text-sm" />
			<Select.Root type="single" value={statusFilter} onValueChange={(v) => statusFilter = (v as typeof statusFilter) ?? 'all'}>
				<Select.Trigger class="h-8 w-40 text-sm">
					{statusFilter === 'success' ? m.settings_backups_status_initialized() : statusFilter === 'needs_init' ? m.settings_backups_status_needs_init() : statusFilter === 'failed' ? m.settings_backups_status_failed() : m.settings_backups_filter_all_statuses()}
				</Select.Trigger>
				<Select.Content>
					<Select.Item value="all">{m.settings_backups_filter_all_statuses()}</Select.Item>
					<Select.Item value="success"><CheckCircle class="w-3.5 h-3.5 text-green-500 mr-1.5 inline" />{m.settings_backups_status_initialized()}</Select.Item>
					<Select.Item value="needs_init"><AlertCircle class="w-3.5 h-3.5 text-amber-500 mr-1.5 inline" />{m.settings_backups_status_needs_init()}</Select.Item>
					<Select.Item value="failed"><XCircle class="w-3.5 h-3.5 text-destructive mr-1.5 inline" />{m.settings_backups_status_failed()}</Select.Item>
				</Select.Content>
			</Select.Root>
			<Badge variant="secondary" class="text-xs">{m.settings_backups_destination_count({ count: destinations.length })}</Badge>
		</div>
		<div class="flex gap-2">
			{#if $canAccess('backups', 'manage')}
				<Button size="sm" onclick={() => openModal()}>
					<Plus class="w-4 h-4 mr-1" />
					{m.settings_backups_add_destination()}
				</Button>
			{/if}
			<Button size="sm" variant="outline" onclick={testAllDestinations} disabled={testingAll}>
				{#if testingAll}<Loader2 class="w-3.5 h-3.5 mr-1 animate-spin" />{:else}<Wifi class="w-3.5 h-3.5 mr-1" />{/if}
				{m.settings_backups_test_all()}
			</Button>
			<Button size="sm" variant="outline" onclick={fetchData}>
				<RefreshCw class="w-3.5 h-3.5" />
			</Button>
		</div>
	</div>

	{#if loading && destinations.length === 0}
		<p class="text-muted-foreground text-sm">{m.settings_backups_loading()}</p>
	{:else if destinations.length === 0}
		<EmptyState
			icon={Archive as unknown as IconComponent}
			title={m.settings_backups_empty_title()}
			description={m.settings_backups_empty_description()}
		/>
	{:else}
		<DataGrid
			data={filteredDestinations}
			keyField="id"
			gridId="backupDestinations"
			loading={loading}
			onRowClick={(dest) => openModal(dest)}
			onSortChange={(s) => destSort = { field: s.field, direction: s.direction }}
			class="border-none"
			wrapperClass="border rounded-lg"
		>
			{#snippet cell(column, dest)}
				{#if column.id === 'type'}
					{@const TypeIcon = getTypeIcon(dest.repository)}
					<div class="flex items-center gap-1.5 min-w-0" title={getTypeLabel(dest.repository)}>
						<TypeIcon class="w-4 h-4 shrink-0 text-muted-foreground" />
						<span class="text-xs text-muted-foreground truncate">{getTypeLabel(dest.repository)}</span>
					</div>
				{:else if column.id === 'name'}
					<span class="font-medium text-sm">{dest.name}</span>
				{:else if column.id === 'repository'}
					<span class="text-xs text-muted-foreground truncate block" title={dest.repository}>
						{dest.repository}
					</span>
				{:else if column.id === 'usage'}
					{@const usage = getUsageCount(dest.id)}
					{#if usage.containers > 0 || usage.stacks > 0}
						<div class="flex items-center gap-1.5">
							{#if usage.containers > 0}
								<span class="flex items-center gap-0.5 text-xs text-muted-foreground" title={m.settings_backups_usage_containers({ count: usage.containers })}><Box class="w-3 h-3" />{usage.containers}</span>
							{/if}
							{#if usage.stacks > 0}
								<span class="flex items-center gap-0.5 text-xs text-muted-foreground" title={m.settings_backups_usage_stacks({ count: usage.stacks })}><Layers class="w-3 h-3" />{usage.stacks}</span>
							{/if}
						</div>
					{:else}
						<span class="text-xs text-muted-foreground/50">—</span>
					{/if}
				{:else if column.id === 'stats'}
					{@const stat = repoStats.get(dest.id)}
					{#if stat}
						<div class="flex items-center gap-2 text-xs text-muted-foreground">
							<span class="flex items-center gap-0.5" title={m.settings_backups_stat_total_size()}><HardDrive class="w-3 h-3" />{formatBytes(stat.totalSize)}</span>
							<span class="flex items-center gap-0.5" title={m.settings_backups_stat_files()}><FileStack class="w-3 h-3" />{stat.totalFiles}</span>
							<span class="flex items-center gap-0.5" title={m.settings_backups_stat_snapshots()}><Camera class="w-3 h-3" />{stat.snapshots}</span>
						</div>
					{:else if loadingStats.has(dest.id)}
						<Loader2 class="w-3 h-3 animate-spin text-muted-foreground" />
					{:else}
						<span class="text-xs text-muted-foreground/50">—</span>
					{/if}
				{:else if column.id === 'status'}
					{#if dest.lastTestStatus === 'success'}
						<div class="flex items-center gap-1.5">
							<CheckCircle class="w-3.5 h-3.5 text-green-500" />
							<span class="text-xs text-green-600 dark:text-green-400">{m.settings_backups_status_initialized()}</span>
						</div>
					{:else if dest.lastTestStatus === 'needs_init'}
						<div class="flex items-center gap-1.5">
							<AlertCircle class="w-3.5 h-3.5 text-amber-500" />
							<span class="text-xs text-amber-600 dark:text-amber-400">{m.settings_backups_status_needs_init()}</span>
						</div>
					{:else if dest.lastTestStatus === 'failed'}
						<Tooltip.Root>
							<Tooltip.Trigger>
								<div class="flex items-center gap-1.5">
									<XCircle class="w-3.5 h-3.5 text-destructive" />
									<span class="text-xs text-destructive">{m.settings_backups_status_failed()}</span>
								</div>
							</Tooltip.Trigger>
							{#if dest.lastTestError}
								<Tooltip.Content class="max-w-sm whitespace-normal text-xs">{dest.lastTestError}</Tooltip.Content>
							{/if}
						</Tooltip.Root>
					{:else if testingAll}
						<div class="flex items-center gap-1.5">
							<Loader2 class="w-3.5 h-3.5 text-muted-foreground animate-spin" />
							<span class="text-xs text-muted-foreground">{m.settings_backups_testing()}</span>
						</div>
					{:else}
						<div class="flex items-center gap-1.5">
							<AlertCircle class="w-3.5 h-3.5 text-muted-foreground" />
							<span class="text-xs text-muted-foreground">{m.settings_backups_not_tested()}</span>
						</div>
					{/if}
				{:else if column.id === 'actions'}
					<!-- svelte-ignore a11y_click_events_have_key_events -->
					<!-- svelte-ignore a11y_no_static_element_interactions -->
					<div class="flex items-center justify-end gap-0.5" onclick={(e) => e.stopPropagation()}>
						{#if dest.lastTestStatus === 'success'}
							<!-- Repo actions (only for initialized repos) -->
							<button type="button" class="p-0.5 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100" onclick={() => browseDestination(dest)} title={m.settings_backups_browse_snapshots()}>
								<FolderOpen class="grid-action-icon grid-action-info text-muted-foreground" />
							</button>
							<button type="button" class="p-0.5 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100" onclick={() => runRepoTask(dest.id, 'stats')} disabled={runningTask?.destId === dest.id} title={m.settings_backups_repo_stats()}>
								{#if runningTask?.destId === dest.id && runningTask.task === 'stats'}<Loader2 class="grid-action-icon text-muted-foreground animate-spin" />{:else}<BarChart3 class="grid-action-icon grid-action-info text-muted-foreground" />{/if}
							</button>
							<button type="button" class="p-0.5 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100" onclick={() => runRepoTask(dest.id, 'check')} disabled={runningTask?.destId === dest.id} title={m.settings_backups_task_check()}>
								{#if runningTask?.destId === dest.id && runningTask.task === 'check'}<Loader2 class="grid-action-icon text-muted-foreground animate-spin" />{:else}<PackageCheck class="grid-action-icon grid-action-info text-muted-foreground" />{/if}
							</button>
							<button type="button" class="p-0.5 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100" onclick={() => verifyDestination(dest)} title={m.settings_backups_task_verify()}>
								<FolderCheck class="grid-action-icon grid-action-info text-muted-foreground" />
							</button>
							<ConfirmPopover
								open={confirmAction?.destId === dest.id && confirmAction.task === 'unlock'}
								localized action={m.settings_backups_confirm_action_unlock()} itemType={m.settings_backups_item_repository()} itemName={dest.name} confirmText={m.settings_backups_unlock()} position="left" title={m.settings_backups_task_unlock()}
								onConfirm={() => { confirmAction = null; runRepoTask(dest.id, 'unlock'); }}
								onOpenChange={(o) => confirmAction = o ? { destId: dest.id, task: 'unlock' } : null}
							>
								{#snippet children({ open })}
									{#if runningTask?.destId === dest.id && runningTask.task === 'unlock'}<Loader2 class="grid-action-icon text-muted-foreground animate-spin" />{:else}<Unlock class="grid-action-icon grid-action-edit text-muted-foreground" />{/if}
								{/snippet}
							</ConfirmPopover>
							<ConfirmPopover
								open={confirmAction?.destId === dest.id && confirmAction.task === 'prune'}
								localized action={m.confirm_action_prune()} itemType={m.settings_backups_item_unused_data_from()} itemName={dest.name} confirmText={m.settings_backups_prune()} variant="destructive" position="left" title={m.settings_backups_task_prune()}
								onConfirm={() => { confirmAction = null; runRepoTask(dest.id, 'prune'); }}
								onOpenChange={(o) => confirmAction = o ? { destId: dest.id, task: 'prune' } : null}
							>
								{#snippet children({ open })}
									{#if runningTask?.destId === dest.id && runningTask.task === 'prune'}<Loader2 class="grid-action-icon text-muted-foreground animate-spin" />{:else}<Eraser class="grid-action-icon grid-action-delete {open ? 'text-destructive' : 'text-muted-foreground'}" />{/if}
								{/snippet}
							</ConfirmPopover>
							<ConfirmPopover
								open={confirmAction?.destId === dest.id && confirmAction.task === 'repair'}
								localized action={m.settings_backups_confirm_action_repair()} itemType={m.settings_backups_item_index_for()} itemName={dest.name} confirmText={m.settings_backups_repair()} variant="destructive" position="left" title={m.settings_backups_task_repair_index()}
								onConfirm={() => { confirmAction = null; runRepoTask(dest.id, 'repair-index'); }}
								onOpenChange={(o) => confirmAction = o ? { destId: dest.id, task: 'repair' } : null}
							>
								{#snippet children({ open })}
									{#if runningTask?.destId === dest.id && runningTask.task === 'repair-index'}<Loader2 class="grid-action-icon text-muted-foreground animate-spin" />{:else}<Wrench class="grid-action-icon grid-action-delete {open ? 'text-destructive' : 'text-muted-foreground'}" />{/if}
								{/snippet}
							</ConfirmPopover>
						{/if}
						<!-- Init (only when needs_init) -->
						{#if dest.lastTestStatus === 'needs_init'}
							<button type="button" class="p-0.5 rounded hover:bg-muted transition-colors text-amber-500 hover:text-amber-600" onclick={() => initDestination(dest.id)} disabled={initializingId === dest.id} title={m.settings_backups_init_repository()}>
								{#if initializingId === dest.id}<Loader2 class="w-3 h-3 animate-spin" />{:else}<Database class="w-3 h-3" />{/if}
							</button>
						{/if}
						<!-- Always visible: test, edit, delete -->
						<button type="button" class="p-0.5 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100" onclick={() => testDestination(dest.id)} disabled={testingId === dest.id} title={m.settings_backups_test_connection()}>
							{#if testingId === dest.id}<RefreshCw class="grid-action-icon text-muted-foreground animate-spin" />{:else}<Wifi class="grid-action-icon grid-action-restart text-muted-foreground" />{/if}
						</button>
						{#if $canAccess('backups', 'manage')}
							<button type="button" class="p-0.5 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100" onclick={() => { rotateDestId = dest.id; rotateDestName = dest.name; rotateModalOpen = true; }} title={m.settings_backups_rotate_title()}>
								<KeyRound class="grid-action-icon grid-action-edit text-muted-foreground" />
							</button>
							<button type="button" class="p-0.5 rounded hover:bg-muted transition-colors opacity-70 hover:opacity-100" onclick={() => openModal(dest)} title={m.settings_backups_edit()}>
								<Pencil class="grid-action-icon grid-action-edit text-muted-foreground" />
							</button>
							<ConfirmPopover
								open={confirmDeleteId === dest.id}
								localized
								action={m.confirm_action_delete()}
								itemType={m.settings_backups_item_destination()}
								itemName={dest.name}
								title={m.settings_backups_remove()}
								position="left"
								onConfirm={() => deleteDestination(dest.id)}
								onOpenChange={(open) => confirmDeleteId = open ? dest.id : null}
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

<DestinationModal
	bind:open={showModal}
	destination={editingDest}
	existingDestinations={destinations}
	onClose={() => { showModal = false; editingDest = null; }}
	onSaved={fetchData}
/>

<Dialog.Root bind:open={browseOpen}>
	<Dialog.Content class="max-w-6xl w-[calc(100vw-4rem)] h-[88vh] flex flex-col overflow-hidden">
		<Dialog.Header>
			<Dialog.Title class="flex items-center gap-2">
				<FolderOpen class="w-5 h-5" />
				{browseTitle[0]}
				<svelte:component this={getRepoTypeIcon(browseDestRepo)} class="w-4 h-4" />
				<span class="text-amber-600 dark:text-amber-400">{browseDestName}</span>
				{browseTitle[1]}
			</Dialog.Title>
		</Dialog.Header>
		{#if !browseLoading && browseSnapshots.length > 0}
			<div class="flex items-center gap-2 pb-3 flex-shrink-0">
				<Input bind:value={browseFilterName} placeholder={m.settings_backups_filter_by_name()} class="h-8 max-w-xs" />
				<Input bind:value={browseFilterEnv} placeholder={m.settings_backups_filter_by_env()} class="h-8 max-w-xs" />
				{#if browseSelectedCount > 0}
					<button type="button" class="ml-auto inline-flex items-center gap-1.5 rounded-md border border-destructive/40 px-2.5 py-1 text-xs text-destructive transition-colors hover:bg-destructive/10" onclick={() => (bulkDialogOpen = true)}>
						<Trash2 class="h-3 w-3" /> {m.settings_backups_delete_selected({ count: browseSelectedCount })}
					</button>
				{/if}
			</div>
		{/if}
		<div class="flex-1 min-h-0">
			{#if browseLoading}
				<LoadingState class="h-full" label={m.settings_backups_loading_snapshots()} />
			{:else if browseSnapshots.length === 0}
				<div class="flex h-full items-center justify-center"><p class="text-sm text-muted-foreground">{m.settings_backups_no_snapshots()}</p></div>
			{:else}
				<DataGrid
					data={browseGroups}
					keyField="key"
					gridId="repoSnapshots"
					rowHeight={36}
					sortState={{ field: browseGridSort.field, direction: browseGridSort.direction }}
					onSortChange={(s) => browseGridSort = { field: s.field, direction: s.direction }}
					expandable
					bind:expandedKeys={browseExpandedKeys}
					onRowClick={(g) => toggleBrowseGroup(g)}
					class="border-none"
					wrapperClass="border rounded-lg h-full"
				>
					{#snippet cell(column, group, rowState)}
						{#if column.id === 'expand'}
							<button type="button" class="p-0.5 hover:bg-muted rounded transition-colors" onclick={(e) => { e.stopPropagation(); toggleBrowseGroup(group); }}>
								{#if rowState.isExpanded}<ChevronDown class="w-3 h-3" />{:else}<ChevronRight class="w-3 h-3" />{/if}
							</button>
						{:else if column.id === 'name'}
							<span class="inline-flex items-center gap-1.5 min-w-0">
								<span class="text-xs font-medium truncate">{group.name}</span>
								<span class="shrink-0 rounded-full bg-primary/15 px-1.5 text-2xs text-primary">{group.count}</span>
							</span>
						{:else if column.id === 'type'}
							<div class="flex justify-center">
								{#if group.type === 'stack'}
									<Layers class="w-3.5 h-3.5 text-purple-500" />
								{:else}
									<Box class="w-3.5 h-3.5 text-blue-500" />
								{/if}
							</div>
						{:else if column.id === 'environment'}
							{#if group.env && !('missing' in group.env)}
								<span class="inline-flex items-center gap-1.5 text-xs truncate">
									<EnvironmentIcon icon={group.env.icon} envId={group.env.id} class="w-3.5 h-3.5 text-muted-foreground shrink-0" />
									<span class="truncate">{group.env.name}</span>
								</span>
							{:else if group.env}
								<Badge variant="secondary" class="text-2xs font-normal text-muted-foreground">{m.settings_backups_env_missing()}</Badge>
							{:else}
								<span class="text-xs text-muted-foreground">—</span>
							{/if}
						{:else if column.id === 'latest'}
							{#if group.latest}
								<span class="text-xs text-muted-foreground">{formatDateTime(group.latest)} <span class="opacity-60">({formatRelativeTime(group.latest)})</span></span>
							{:else}
								<span class="text-xs text-muted-foreground">—</span>
							{/if}
						{:else if column.id === 'snapshots'}
							<span class="text-xs text-muted-foreground">{group.count}</span>
						{/if}
					{/snippet}

					{#snippet expandedRow(group)}
						<div class="px-8 py-2">
							<div class="max-h-64 overflow-y-auto pr-2 rounded-md border bg-muted/20">
								<Table.Root>
									<Table.Header class="sticky top-0 z-10 bg-background">
										<Table.Row>
											<Table.Head class="w-8 py-1.5" style="padding-left:8px">
												<Checkbox
													checked={group.snapshots.length > 0 && group.snapshots.every((s) => selectedSnapshots.has(s.id))}
													indeterminate={group.snapshots.some((s) => selectedSnapshots.has(s.id)) && !group.snapshots.every((s) => selectedSnapshots.has(s.id))}
													onCheckedChange={() => toggleGroupAll(group.snapshots)}
													aria-label={m.containers_snapshot_select_all()}
												/>
											</Table.Head>
											<Table.Head class="w-28 py-1.5 text-xs" style="padding-left:8px">{m.backups_snapshot_col_id()}</Table.Head>
											<Table.Head class="py-1.5 text-xs" style="padding-left:8px">{m.backups_snapshot_col_created()}</Table.Head>
											<Table.Head class="w-16 py-1.5 text-xs text-right" style="padding-right:8px">{m.settings_backups_col_browse()}</Table.Head>
										</Table.Row>
									</Table.Header>
									<Table.Body>
										{#each group.snapshots as snap}
											<Table.Row class="hover:bg-muted/50 {selectedSnapshots.has(snap.id) ? 'bg-primary/5' : ''}">
												<Table.Cell class="py-1" style="padding-left:8px" onclick={(e) => e.stopPropagation()}>
													<Checkbox checked={selectedSnapshots.has(snap.id)} onCheckedChange={() => toggleSnapshotSel(snap.id)} aria-label={m.containers_snapshot_select({ id: snap.shortId })} />
												</Table.Cell>
												<Table.Cell class="cursor-pointer font-mono text-xs text-muted-foreground py-1" style="padding-left:8px" onclick={() => { snapshotBrowseDestId = browseDestId; snapshotBrowseId = snap.id; snapshotBrowseName = group.name; snapshotBrowseOpen = true; }}>{snap.shortId}</Table.Cell>
												<Table.Cell class="text-xs py-1" style="padding-left:8px">{formatDateTime(snap.time)} <span class="text-muted-foreground opacity-60">({formatRelativeTime(snap.time)})</span></Table.Cell>
												<Table.Cell class="text-right py-1">
													<button type="button" class="inline-flex p-1 rounded hover:bg-muted transition-colors text-muted-foreground" title={m.settings_backups_browse_snapshot_content()} onclick={(e) => { e.stopPropagation(); snapshotBrowseDestId = browseDestId; snapshotBrowseId = snap.id; snapshotBrowseName = group.name; snapshotBrowseOpen = true; }}>
														<FolderOpen class="w-3.5 h-3.5" />
													</button>
												</Table.Cell>
											</Table.Row>
										{/each}
									</Table.Body>
								</Table.Root>
							</div>
						</div>
					{/snippet}
				</DataGrid>
			{/if}
		</div>
		<Dialog.Footer class="pt-4">
			<Button variant="outline" onclick={() => browseOpen = false}>{m.ui_close()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<BulkDeleteSnapshotsDialog bind:open={bulkDialogOpen} count={browseSelectedCount} busy={bulkDeleting} onConfirm={bulkDeleteBrowsed} />
<BulkDeleteErrorDialog bind:open={bulkDeleteErrorOpen} error={bulkDeleteError} deleted={bulkDeleteErrorDeleted} />

<SnapshotBrowser
	bind:open={snapshotBrowseOpen}
	destinationId={snapshotBrowseDestId}
	snapshotId={snapshotBrowseId}
	targetName={snapshotBrowseName}
/>

<BackupLogModal
	bind:open={actionLogOpen}
	title={actionLogTitle}
	icon={actionLogIcon}
	status={actionLogStatus}
	logs={actionLogLogs}
	error={actionLogError}
/>

<RotatePasswordModal
	bind:open={rotateModalOpen}
	destinationId={rotateDestId}
	destinationName={rotateDestName}
/>
