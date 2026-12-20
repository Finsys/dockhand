<script lang="ts">
	import { base } from '$app/paths';
	import { onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import * as Dialog from '$lib/components/ui/dialog';
	import * as Tabs from '$lib/components/ui/tabs';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Loader2, Box, Info, Layers, Cpu, MemoryStick, HardDrive, Network, Shield, Settings2, Code, Copy, Check, XCircle, Activity, Wifi, Pencil, RefreshCw, X, Folder, FolderOpen, Moon, Tags, ExternalLink, Gpu, Globe, Link, Unlink, Play, Square as SquareIcon, RotateCw, Trash2, CircleArrowUp, Clock, Terminal } from 'lucide-svelte';
	import ConfirmPopover from '$lib/components/ConfirmPopover.svelte';
	import ContainerIcon from '$lib/components/ContainerIcon.svelte';
	import * as Select from '$lib/components/ui/select';
	import { toast } from 'svelte-sonner';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { displayContainerUser } from '$lib/utils/effective-container-user';
	import { parseCustomUrl } from '$lib/utils/custom-url';
	import { shellPathFromLabel } from '$lib/utils/shell-detection';
	import { formatBytes } from '$lib/utils/format';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { appendEnvParam, environments } from '$lib/stores/environment';
	import { fallbackEnv, multiScope } from '$lib/stores/environment-scope';
	import { canAccess } from '$lib/stores/auth';
	import ImageLayersView from '../images/ImageLayersView.svelte';
	import ContainerComposeTab from './ContainerComposeTab.svelte';
	import LogsPanel from '../logs/LogsPanel.svelte';
	import TerminalPanel from '../terminal/TerminalPanel.svelte';
	import ShellUserPicker from '../terminal/ShellUserPicker.svelte';
	import FileBrowserPanel from './FileBrowserPanel.svelte';
	import { fileBrowserStartPath } from '$lib/utils/file-browser-start';
	import { formatDateTime, appSettings } from '$lib/stores/settings';
	import { formatHostPortUrl } from '$lib/utils/url';
	import { containerStore } from '$lib/stores/containers';
	import { containerScope } from '$lib/stores/container-scope';
	import { m } from '$lib/paraglide/messages.js';
	import CooldownNotesModal from '$lib/components/CooldownNotesModal.svelte';

	interface Props {
		open: boolean;
		containerId: string;
		containerName?: string;
		onRename?: (newName: string) => void;
		// Lifecycle handlers from the parent (#461). Non-destructive actions
		// return a promise so the modal can refresh inspect data afterwards;
		// onRemove and onEdit close the modal themselves.
		onStart?: (id: string) => Promise<void> | void;
		onStop?: (id: string) => Promise<void> | void;
		onRestart?: (id: string) => Promise<void> | void;
		onRemove?: (id: string) => Promise<void> | void;
		onEdit?: (id: string) => void;
		/** Runs the image update. The parent owns the update modal, so this closes ours. */
		onUpdate?: (id: string, name: string) => void;
		/** The container's environment; defaults to the current one. */
		envId?: number | null;
	}

	let { open = $bindable(), containerId, containerName, onRename, onStart, onStop, onRestart, onRemove, onEdit, onUpdate, envId: envIdProp = null }: Props = $props();

	// The environment this container lives in: the caller's, else the current one.
	const targetEnv = $derived(
		envIdProp != null
			? { id: envIdProp, name: $environments.find((e) => e.id === envIdProp)?.name ?? String(envIdProp) }
			: $fallbackEnv
	);

	// Whether this container has a newer image waiting, from the same store the list reads.
	// In the multi view the list reads the merged per-env stores, so the modal does too.
	const updateState = $derived($multiScope ? $containerScope : $containerStore);
	const hasImageUpdate = $derived(updateState.pendingUpdateIds.includes(containerId));
	// Hours left on a held update. An update exists, but the image is too young to
	// apply, so it is shown as waiting rather than offered.
	const cooldownHours = $derived(updateState.coolingDown.get(containerId) ?? null);

	function doUpdate() {
		if (!onUpdate) return;
		// The update recreates the container, so this view's data is about to go stale.
		open = false;
		onUpdate(containerId, displayName || containerId.slice(0, 12));
	}

	// Confirmation-popover open state for the destructive actions in the header.
	let confirmUpdateOpen = $state(false);
	let confirmUpdateImageOpen = $state(false);
	let confirmStopOpen = $state(false);
	let confirmRestartOpen = $state(false);
	let confirmRemoveOpen = $state(false);

	// Per-action in-flight flags so the corresponding icon can spin/pulse.
	let starting = $state(false);
	let stopping = $state(false);
	let restarting = $state(false);

	async function doStart() {
		if (!onStart) return;
		starting = true;
		try {
			await onStart(containerId);
			await fetchContainerInspect();
		} finally {
			starting = false;
		}
	}
	async function doStop() {
		if (!onStop) return;
		stopping = true;
		try {
			await onStop(containerId);
			await fetchContainerInspect();
		} finally {
			stopping = false;
		}
	}
	async function doRestart() {
		if (!onRestart) return;
		restarting = true;
		try {
			await onRestart(containerId);
			await fetchContainerInspect();
		} finally {
			restarting = false;
		}
	}
	async function doRemove() {
		if (!onRemove) return;
		try {
			await onRemove(containerId);
		} finally {
			// Always close: the container is either gone or the parent toasted an error.
			open = false;
		}
	}
	function doEdit() {
		if (!onEdit) return;
		// Close the inspect modal first so EditContainerModal isn't stacked on top.
		open = false;
		onEdit(containerId);
	}
	function doTerminal() {
		// Open the terminal as a tab inside this modal rather than closing it: the
		// session lives in the modal and switching tabs leaves it running.
		terminalStarted = true;
		showLogs = false;
		activeTab = 'terminal';
	}

	// Shell/user selection for the terminal tab, owned by the shared ShellUserPicker
	// (same component the full terminal page uses). The panel re-keys on these, so a
	// change reconnects the session.
	let terminalShell = $state('/bin/sh');
	let terminalUser = $state('root');
	// The container's dockhand.shell default (if any), handed to the picker.
	const preferredShell = $derived(shellPathFromLabel(containerData?.Config?.Labels?.['dockhand.shell']));

	// Rename state
	let isEditing = $state(false);
	let editName = $state('');
	let renaming = $state(false);
	let displayName = $state('');

	let loading = $state(true);
	let error = $state('');
	let containerData = $state<any>(null);
	// Peer containers in the current env — used to resolve "container:<sha>" mode to a friendly name
	let peerContainers = $state<Array<{ id: string; name: string }>>([]);

	const networkModeLabel = $derived.by(() => {
		const raw = containerData?.HostConfig?.NetworkMode || 'default';
		if (!raw.startsWith('container:')) return raw;
		const ref = raw.slice('container:'.length);
		const match = peerContainers.find(c => c.id === ref || c.id.startsWith(ref));
		return match ? `container:${match.name}` : raw;
	});

	// Docker rejects attaching extra networks when the container shares another
	// namespace (host / none / container:X / service:X). Hide join controls then.
	const isSharedNetworkMode = $derived.by(() => {
		const mode = containerData?.HostConfig?.NetworkMode || '';
		return mode === 'host' || mode === 'none' || mode.startsWith('container:') || mode.startsWith('service:');
	});

	// Active tab state for layers visibility
	let activeTab = $state('overview');

	// Logs panel state
	let showLogs = $state(false);

	// Terminal tab: mounted lazily on first open so its WebSocket is not created until
	// wanted, then kept mounted while the modal lives so switching tabs never kills the
	// session. Reset when the modal closes, which tears the terminal down with it.
	let terminalStarted = $state(false);

	// Raw JSON modal state
	let showRawJson = $state(false);

	// Release notes for the held update. Opening it closes the inspect view so the
	// dialogs are not stacked, matching the raw-JSON pattern below.
	let cooldownNotesContainer = $state<{ id: string; name: string; image: string } | null>(null);
	function openCooldownNotes() {
		cooldownNotesContainer = {
			id: containerId,
			name: displayName || containerId.slice(0, 12),
			image: containerData?.Config?.Image ?? ''
		};
		open = false;
	}
	let jsonCopied = $state<'ok' | 'error' | null>(null);

	// Label copy state
	let copiedLabel = $state<string | null>(null);
	let copyLabelFailed = $state(false);
	let labelFilter = $state('');
	let copiedAllLabels = $state(false);

	async function copyLabel(key: string, value: string) {
		const ok = await copyToClipboard(`${key}=${value}`);
		if (ok) {
			copiedLabel = key;
			setTimeout(() => copiedLabel = null, 2000);
		} else {
			copyLabelFailed = true;
			setTimeout(() => copyLabelFailed = false, 2000);
		}
	}

	async function copyAllLabels(entries: [string, string][]) {
		if (entries.length === 0) return;
		const text = entries.map(([k, v]) => `${k}=${v}`).join('\n');
		const ok = await copyToClipboard(text);
		if (ok) {
			copiedAllLabels = true;
			setTimeout(() => copiedAllLabels = false, 2000);
		} else {
			copyLabelFailed = true;
			setTimeout(() => copyLabelFailed = false, 2000);
		}
	}

	// Processes state
	interface ProcessesData {
		Titles: string[];
		Processes: string[][];
	}
	let processesData = $state<ProcessesData | null>(null);
	let processesLoading = $state(false);
	let processesError = $state('');
	let processesInterval: ReturnType<typeof setInterval> | null = null;
	let processesAutoRefresh = $state(true);

	// Stats state
	interface ContainerStat {
		cpuPercent: number;
		memoryUsage: number;
		memoryLimit: number;
		memoryPercent: number;
		networkRx: number;
		networkTx: number;
		blockRead: number;
		blockWrite: number;
		timestamp: number;
	}
	let currentStats = $state<ContainerStat | null>(null);
	let cpuHistory = $state<number[]>([]);
	let memoryHistory = $state<number[]>([]);
	let statsInterval: ReturnType<typeof setInterval> | null = null;
	const MAX_HISTORY = 30;
	let lastStatsUpdate = $state<number>(0);
	let isLiveConnected = $state(false);

	let editInputRef: HTMLInputElement | null = null;

	// Network attach/detach state
	interface NetworkListItem {
		id: string;
		name: string;
		driver: string;
	}
	let availableNetworks = $state<NetworkListItem[]>([]);
	let selectedNetwork = $state<string | undefined>(undefined);
	let networkConnecting = $state(false);
	let networkDisconnecting = $state<string | null>(null);
	let networksLoading = $state(false);

	const connectedNetworkNames = $derived(
		containerData?.NetworkSettings?.Networks
			? new Set(Object.keys(containerData.NetworkSettings.Networks))
			: new Set<string>()
	);

	const unconnectedNetworks = $derived(
		availableNetworks.filter(n => !connectedNetworkNames.has(n.name))
	);

	async function fetchNetworks() {
		networksLoading = true;
		try {
			const envId = targetEnv?.id ?? null;
			const response = await fetch(appendEnvParam('/api/networks', envId));
			if (response.ok) {
				availableNetworks = await response.json();
			}
		} catch (err) {
			console.error('Failed to fetch networks:', err);
		} finally {
			networksLoading = false;
		}
	}

	async function connectToNetwork() {
		if (!selectedNetwork || !containerId) return;
		networkConnecting = true;
		try {
			const envId = targetEnv?.id ?? null;
			const response = await fetch(appendEnvParam(`/api/networks/${selectedNetwork}/connect`, envId), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ containerId, containerName: displayName })
			});
			if (response.ok) {
				const net = availableNetworks.find(n => n.id === selectedNetwork);
				toast.success(net?.name ? m.containers_inspect_network_connected({ network: net.name }) : m.containers_inspect_network_connected_generic());
				selectedNetwork = undefined;
				await fetchContainerInspect();
			} else {
				const data = await response.json();
				toast.error(data.details || m.containers_inspect_network_connect_failed());
			}
		} catch (err) {
			toast.error(m.containers_inspect_network_connect_failed());
		} finally {
			networkConnecting = false;
		}
	}

	async function disconnectFromNetwork(networkId: string, networkName: string) {
		networkDisconnecting = networkName;
		try {
			const envId = targetEnv?.id ?? null;
			const response = await fetch(appendEnvParam(`/api/networks/${networkId}/disconnect`, envId), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ containerId, containerName: displayName })
			});
			if (response.ok) {
				toast.success(m.containers_inspect_network_disconnected({ network: networkName }));
				await fetchContainerInspect();
			} else {
				const data = await response.json();
				toast.error(data.details || m.containers_inspect_network_disconnect_failed());
			}
		} catch (err) {
			toast.error(m.containers_inspect_network_disconnect_failed());
		} finally {
			networkDisconnecting = null;
		}
	}

	// Current environment details for port URL generation
	const currentEnvDetails = $derived($environments.find(e => e.id === targetEnv?.id) ?? null);

	function extractHostFromUrl(urlString: string): string | null {
		if (!urlString) return null;
		// Handle tcp:// URLs (Docker remote)
		const tcpMatch = urlString.match(/^tcp:\/\/([^:\/]+)/);
		if (tcpMatch) return tcpMatch[1];
		// Handle http:// or https:// URLs
		const httpMatch = urlString.match(/^https?:\/\/([^:\/]+)/);
		if (httpMatch) return httpMatch[1];
		// Handle host:port format
		const hostPortMatch = urlString.match(/^([^:\/]+):\d+/);
		if (hostPortMatch) return hostPortMatch[1];
		// Just a hostname
		return urlString;
	}

	function getPortUrl(publicPort: number): string | null {
		const env = currentEnvDetails;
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

	function startEditing() {
		editName = displayName;
		isEditing = true;
		// Focus after DOM updates
		setTimeout(() => {
			editInputRef?.focus();
			editInputRef?.select();
		}, 0);
	}

	function cancelEditing() {
		isEditing = false;
		editName = '';
	}

	async function saveRename() {
		if (!editName.trim() || editName === displayName) {
			cancelEditing();
			return;
		}
		renaming = true;
		try {
			const envId = targetEnv?.id ?? null;
			const response = await fetch(appendEnvParam(`/api/containers/${containerId}/rename`, envId), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: editName.trim() })
			});
			if (response.ok) {
				displayName = editName.trim();
				isEditing = false;
				if (onRename) {
					onRename(editName.trim());
				}
			} else {
				const data = await response.json();
				console.error('Failed to rename container:', data.error);
			}
		} catch (error) {
			console.error('Failed to rename container:', error);
		} finally {
			renaming = false;
		}
	}

	// Track previous containerId to avoid re-fetching
	let lastFetchedId = $state('');

	// Fetch container data when modal opens
	$effect(() => {
		if (open && containerId && containerId !== lastFetchedId) {
			lastFetchedId = containerId;
			fetchContainerInspect();
		}
	});

	// Start/stop stats collection based on container state (separate effect)
	$effect(() => {
		if (open && containerData?.State?.Running) {
			startStatsCollection();
			// One-shot fetch so the Overview's process count tile renders
			// immediately, even if the user never opens the Processes tab.
			if (!processesData) fetchProcesses();
		} else {
			stopStatsCollection();
		}
	});

	// Initialize displayName when modal opens
	$effect(() => {
		if (open) {
			displayName = containerName || containerId.slice(0, 12);
		}
	});

	// Fetch available networks when network tab is selected
	$effect(() => {
		if (open && activeTab === 'network') {
			fetchNetworks();
		}
	});

	// Reset when modal closes
	$effect(() => {
		if (!open) {
			showLogs = false;
			terminalStarted = false;
			activeTab = 'overview';
			stopStatsCollection();
			stopProcessesCollection();
			cpuHistory = [];
			memoryHistory = [];
			currentStats = null;
			processesData = null;
			containerData = null;
			loading = true;
			error = '';
			lastFetchedId = '';
			isLiveConnected = false;
			lastStatsUpdate = 0;
			labelFilter = '';
			displayName = '';
			isEditing = false;
			editName = '';
			availableNetworks = [];
			selectedNetwork = undefined;
		}
	});

	async function fetchContainerInspect() {
		loading = true;
		error = '';
		try {
			const envId = targetEnv?.id ?? null;
			const response = await fetch(appendEnvParam(`/api/containers/${containerId}/inspect`, envId));
			if (!response.ok) {
				throw new Error(m.containers_inspect_fetch_details_failed());
			}
			containerData = await response.json();
			// Fetch peers only when this container shares another container's namespace —
			// keeps the dialog snappy when the network mode is bridge/host/none/custom.
			if (containerData?.HostConfig?.NetworkMode?.startsWith('container:')) {
				try {
					const peersRes = await fetch(appendEnvParam('/api/containers', envId));
					if (peersRes.ok) {
						const list = await peersRes.json();
						peerContainers = list.map((c: any) => ({ id: c.id, name: c.name }));
					}
				} catch {
					// Non-fatal — falls back to the raw SHA
				}
			}
		} catch (err: any) {
			error = err.message || m.containers_inspect_load_details_failed();
			console.error('Failed to fetch container inspect:', err);
		} finally {
			loading = false;
		}
	}

	async function fetchStats() {
		if (!containerId || !containerData?.State?.Running) return;
		try {
			const envId = targetEnv?.id ?? null;
			const response = await fetch(appendEnvParam(`/api/containers/${containerId}/stats`, envId));
			if (response.ok) {
				const stats = await response.json();
				if (!stats.error) {
					currentStats = stats;
					cpuHistory = [...cpuHistory.slice(-(MAX_HISTORY - 1)), stats.cpuPercent];
					memoryHistory = [...memoryHistory.slice(-(MAX_HISTORY - 1)), stats.memoryPercent];
					lastStatsUpdate = Date.now();
					isLiveConnected = true;
				} else {
					isLiveConnected = false;
				}
			} else {
				isLiveConnected = false;
			}
		} catch (err) {
			isLiveConnected = false;
		}
	}

	function startStatsCollection() {
		if (statsInterval) return;
		fetchStats();
		statsInterval = setInterval(fetchStats, 2000);
	}

	function stopStatsCollection() {
		if (statsInterval) {
			clearInterval(statsInterval);
			statsInterval = null;
		}
	}

	async function fetchProcesses() {
		if (!containerId || !containerData?.State?.Running) return;
		// Only show loading spinner on first fetch
		if (!processesData) {
			processesLoading = true;
		}
		processesError = '';
		try {
			const envId = targetEnv?.id ?? null;
			const response = await fetch(appendEnvParam(`/api/containers/${containerId}/top`, envId));
			if (response.ok) {
				const data = await response.json();
				if (!data.error) {
					processesData = data;
				} else {
					processesError = data.error;
				}
			} else {
				processesError = m.containers_inspect_processes_fetch_failed();
			}
		} catch (err: any) {
			processesError = err.message || m.containers_inspect_processes_fetch_failed();
		} finally {
			processesLoading = false;
		}
	}

	function startProcessesCollection() {
		if (processesInterval) return;
		fetchProcesses();
		processesInterval = setInterval(fetchProcesses, 2000);
	}

	function stopProcessesCollection() {
		if (processesInterval) {
			clearInterval(processesInterval);
			processesInterval = null;
		}
	}

	function toggleProcessesAutoRefresh() {
		processesAutoRefresh = !processesAutoRefresh;
		if (processesAutoRefresh) {
			startProcessesCollection();
		} else {
			stopProcessesCollection();
		}
	}

	onDestroy(() => {
		stopStatsCollection();
		stopProcessesCollection();
	});

	function formatDate(dateString: string): string {
		if (!dateString) return m.containers_inspect_not_available();
		return formatDateTime(dateString);
	}

	function formatMemory(bytes: number): string {
		if (!bytes) return m.containers_inspect_unlimited();
		const mb = bytes / (1024 * 1024);
		if (mb < 1024) return `${mb.toFixed(0)} MB`;
		return `${(mb / 1024).toFixed(2)} GB`;
	}

	function getStateColor(state: string): 'default' | 'secondary' | 'destructive' | 'outline' {
		switch (state.toLowerCase()) {
			case 'running': return 'default';
			case 'paused': return 'secondary';
			case 'exited': return 'destructive';
			default: return 'outline';
		}
	}

	// Sparkline path generator
	function generateSparklinePath(data: number[], width: number, height: number): string {
		if (data.length < 2) return '';
		const max = Math.max(...data, 1);
		const min = 0;
		const range = max - min || 1;
		const stepX = width / (data.length - 1);
		const points = data.map((value, i) => {
			const x = i * stepX;
			const y = height - ((value - min) / range) * height;
			return `${x},${y}`;
		});
		return `M ${points.join(' L ')}`;
	}

	function generateAreaPath(data: number[], width: number, height: number): string {
		if (data.length < 2) return '';
		const max = Math.max(...data, 1);
		const min = 0;
		const range = max - min || 1;
		const stepX = width / (data.length - 1);
		const points = data.map((value, i) => {
			const x = i * stepX;
			const y = height - ((value - min) / range) * height;
			return `${x},${y}`;
		});
		return `M 0,${height} L ${points.join(' L ')} L ${width},${height} Z`;
	}

	async function copyJson() {
		if (containerData) {
			const ok = await copyToClipboard(JSON.stringify(containerData, null, 2));
			jsonCopied = ok ? 'ok' : 'error';
			setTimeout(() => jsonCopied = null, 2000);
		}
	}

	function syntaxHighlight(json: string): string {
		return json
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g, (match) => {
				let cls = 'text-orange-500'; // number
				if (/^"/.test(match)) {
					if (/:$/.test(match)) {
						cls = 'text-blue-500'; // key
					} else {
						cls = 'text-green-500'; // string
					}
				} else if (/true|false/.test(match)) {
					cls = 'text-purple-500'; // boolean
				} else if (/null/.test(match)) {
					cls = 'text-red-500'; // null
				}
				return `<span class="${cls}">${match}</span>`;
			});
	}

	const formattedJson = $derived(
		containerData ? syntaxHighlight(JSON.stringify(containerData, null, 2)) : ''
	);

	const jsonLines = $derived(formattedJson.split('\n'));
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="max-w-7xl w-[calc(100%-2rem)] h-[calc(100vh-2rem)] flex flex-col">
		<Dialog.Header class="shrink-0">
			<Dialog.Title class="flex items-center gap-2">
				<ContainerIcon image={containerData?.Config?.Image ?? ''} name={displayName} class="w-5 h-5" fallbackIcon={Box} showFallbackWhenOff />
				{m.containers_inspect_title()}
				{#if isEditing}
					<input
						type="text"
						bind:value={editName}
						bind:this={editInputRef}
						class="text-muted-foreground font-normal bg-muted border border-input rounded px-2 py-0.5 text-sm outline-none focus:ring-1 focus:ring-ring"
						onkeydown={(e) => {
							if (e.key === 'Enter') saveRename();
							if (e.key === 'Escape') cancelEditing();
						}}
						disabled={renaming}
					/>
					<button
						type="button"
						onclick={saveRename}
						title={m.containers_inspect_save()}
						disabled={renaming}
						class="p-1 rounded hover:bg-muted transition-colors"
					>
						{#if renaming}
							<RefreshCw class="w-3.5 h-3.5 text-muted-foreground animate-spin" />
						{:else}
							<Check class="w-3.5 h-3.5 text-green-500 hover:text-green-600" />
						{/if}
					</button>
					<button
						type="button"
						onclick={cancelEditing}
						title={m.containers_inspect_cancel()}
						disabled={renaming}
						class="p-1 rounded hover:bg-muted transition-colors"
					>
						<X class="w-3.5 h-3.5 text-muted-foreground hover:text-foreground" />
					</button>
				{:else}
					<span class="font-semibold">{displayName || containerId.slice(0, 12)}</span>
					<button
						type="button"
						onclick={startEditing}
						title={m.containers_inspect_rename()}
						class="p-0.5 rounded hover:bg-muted transition-colors ml-0.5"
					>
						<Pencil class="w-3 h-3 text-muted-foreground hover:text-foreground" />
					</button>
				{/if}
				{#if targetEnv}
					<span class="font-semibold">{m.modalheader_on_env()} <span class="text-amber-600 dark:text-amber-400">{targetEnv.name}</span></span>
				{/if}
				{@const composeStack = containerData?.Config?.Labels?.['com.docker.compose.project']}
				{#if composeStack && !loading}
					<Tooltip.Root>
						<Tooltip.Trigger>
							<button
								type="button"
								onclick={() => {
									open = false;
									goto(appendEnvParam(`${base}/stacks?search=${encodeURIComponent(composeStack)}`, targetEnv?.id ?? null));
								}}
								class="cursor-pointer inline-flex items-center"
							>
								<Badge variant="outline" class="text-xs py-0 px-1.5 hover:bg-primary/10 hover:border-primary/50 transition-colors gap-1">
									<Layers class="w-3 h-3" />
									{composeStack}
								</Badge>
							</button>
						</Tooltip.Trigger>
						<Tooltip.Content>
							<p class="text-xs whitespace-nowrap">{m.containers_inspect_open_stack({ stack: composeStack })}</p>
						</Tooltip.Content>
					</Tooltip.Root>
				{/if}
				{#if containerData?.State?.Running && !loading}
					<span class="inline-flex items-center gap-1.5 ml-2 text-xs {isLiveConnected ? 'text-emerald-500' : 'text-muted-foreground'}" title={isLiveConnected ? m.containers_inspect_live_receiving() : m.containers_inspect_connection_lost()}>
						<Wifi class="w-3.5 h-3.5 {isLiveConnected ? 'animate-pulse' : ''}" />
						{isLiveConnected ? m.containers_inspect_live() : m.containers_inspect_offline()}
					</span>
				{/if}
				{#if containerData && !loading}
					<div class="ml-auto mr-6 flex items-center gap-1">
						<!-- Lifecycle actions (#461). Mirrors the per-row action set on the containers page;
						     non-destructive actions refresh the inspect data in place, Delete closes the modal. -->
						{#if !hasImageUpdate && cooldownHours}
							<span title={m.containers_inspect_update_held_title({ count: cooldownHours })}>
								<Clock class="w-4 h-4 text-muted-foreground" />
							</span>
						{/if}
						{#if hasImageUpdate && onUpdate}
							<ConfirmPopover
								localized
								open={confirmUpdateOpen}
								action={m.confirm_action_update()}
								itemType={m.containers_item_container()}
								itemName={displayName || containerId.slice(0, 12)}
								title={m.containers_inspect_update_available_title()}
								onConfirm={doUpdate}
								onOpenChange={(o) => confirmUpdateOpen = o}
							>
								{#snippet children({ open })}
									<CircleArrowUp class="w-4 h-4 text-amber-500 {open ? '' : 'hover:text-amber-400'} transition-colors {$appSettings.highlightUpdates ? 'glow-amber' : ''}" />
								{/snippet}
							</ConfirmPopover>
						{/if}
						{#if containerData.State?.Running}
							{#if $canAccess('containers', 'exec')}
								<button
									type="button"
									onclick={doTerminal}
									title={m.containers_inspect_action_terminal()}
									class="p-1 rounded hover:bg-muted transition-colors cursor-pointer"
								>
									<Terminal class="w-4 h-4 text-muted-foreground hover:text-foreground" />
								</button>
							{/if}
							{#if onStop}
								<ConfirmPopover
									localized
									open={confirmStopOpen}
									action={m.confirm_action_stop()}
									itemType={m.containers_item_container()}
									itemName={displayName || containerId.slice(0, 12)}
									title={m.containers_inspect_action_stop()}
									onConfirm={doStop}
									onOpenChange={(o) => confirmStopOpen = o}
								>
									{#snippet children({ open })}
										<SquareIcon class="w-4 h-4 {open ? 'text-destructive' : 'text-muted-foreground hover:text-destructive'} {stopping ? 'animate-pulse text-destructive' : ''}" />
									{/snippet}
								</ConfirmPopover>
							{/if}
							{#if onRestart}
								<ConfirmPopover
									localized
									open={confirmRestartOpen}
									action={m.confirm_action_restart()}
									itemType={m.containers_item_container()}
									itemName={displayName || containerId.slice(0, 12)}
									title={m.containers_inspect_action_restart()}
									variant="secondary"
									onConfirm={doRestart}
									onOpenChange={(o) => confirmRestartOpen = o}
								>
									{#snippet children({ open })}
										<RotateCw class="w-4 h-4 {open ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'} {restarting ? 'animate-spin text-foreground' : ''}" />
									{/snippet}
								</ConfirmPopover>
							{/if}
						{:else}
							{#if onStart}
								<button
									type="button"
									onclick={doStart}
									title={m.containers_inspect_action_start()}
									disabled={starting}
									class="p-1 rounded hover:bg-muted transition-colors cursor-pointer disabled:opacity-50"
								>
									<Play class="w-4 h-4 {starting ? 'animate-pulse text-emerald-500' : 'text-muted-foreground hover:text-emerald-500'}" />
								</button>
							{/if}
						{/if}
						{#if onEdit}
							<button
								type="button"
								onclick={doEdit}
								title={m.containers_inspect_action_edit()}
								class="p-1 rounded hover:bg-muted transition-colors cursor-pointer"
							>
								<Pencil class="w-4 h-4 text-muted-foreground hover:text-foreground" />
							</button>
						{/if}
						{#if onRemove}
							<ConfirmPopover
								localized
								open={confirmRemoveOpen}
								action={m.confirm_action_delete()}
								itemType={m.containers_item_container()}
								itemName={displayName || containerId.slice(0, 12)}
								title={m.containers_inspect_action_delete()}
								variant="destructive"
								onConfirm={doRemove}
								onOpenChange={(o) => confirmRemoveOpen = o}
							>
								{#snippet children({ open })}
									<Trash2 class="w-4 h-4 {open ? 'text-destructive' : 'text-muted-foreground hover:text-destructive'}" />
								{/snippet}
							</ConfirmPopover>
						{/if}
						<Button
							variant="outline"
							size="sm"
							onclick={() => showRawJson = true}
							title={m.containers_inspect_view_raw_title()}
							class="ml-1"
						>
							<Code class="w-4 h-4 mr-1.5" />
							{m.containers_inspect_raw()}
						</Button>
					</div>
				{/if}
			</Dialog.Title>
		</Dialog.Header>

		<div class="flex-1 flex flex-col min-h-[400px]">
			{#if loading}
				<div class="flex items-center justify-center py-8">
					<Loader2 class="w-6 h-6 animate-spin text-muted-foreground" />
				</div>
			{:else if error}
				<div class="text-sm text-red-600 dark:text-red-400 p-3 bg-red-50 dark:bg-red-950 rounded">
					{error}
				</div>
			{:else if containerData}
				<Tabs.Root bind:value={activeTab} class="w-full h-full flex flex-col">
					<Tabs.List class="w-full justify-start shrink-0 flex-wrap h-auto min-h-10 bg-muted rounded-lg">
						<Tabs.Trigger value="overview" onclick={() => showLogs = false}>{m.containers_inspect_tab_overview()}</Tabs.Trigger>
						<Tabs.Trigger value="logs" onclick={() => showLogs = true}>{m.containers_inspect_tab_logs()}</Tabs.Trigger>
						{#if containerData?.State?.Running && $canAccess('containers', 'exec')}
							<Tabs.Trigger value="terminal" onclick={doTerminal}>{m.containers_inspect_tab_terminal()}</Tabs.Trigger>
						{/if}
						<Tabs.Trigger value="layers" onclick={() => showLogs = false}>{m.containers_inspect_tab_layers()}</Tabs.Trigger>
						<Tabs.Trigger value="processes" onclick={() => { showLogs = false; if (processesAutoRefresh) startProcessesCollection(); else fetchProcesses(); }}>{m.containers_inspect_tab_processes()}</Tabs.Trigger>
						<Tabs.Trigger value="network" onclick={() => showLogs = false}>{m.containers_inspect_tab_network()}</Tabs.Trigger>
						<Tabs.Trigger value="mounts" onclick={() => showLogs = false}>{m.containers_inspect_tab_mounts()}</Tabs.Trigger>
						<Tabs.Trigger value="files" onclick={() => showLogs = false}>{m.containers_inspect_tab_files()}</Tabs.Trigger>
						<Tabs.Trigger value="env" onclick={() => showLogs = false}>{m.containers_inspect_tab_environment()}</Tabs.Trigger>
						<Tabs.Trigger value="labels" onclick={() => showLogs = false}>{m.containers_inspect_tab_labels()}</Tabs.Trigger>
						<Tabs.Trigger value="security" onclick={() => showLogs = false}>{m.containers_inspect_tab_security()}</Tabs.Trigger>
						<Tabs.Trigger value="resources" onclick={() => showLogs = false}>{m.containers_inspect_tab_resources()}</Tabs.Trigger>
						<Tabs.Trigger value="health" onclick={() => showLogs = false}>{m.containers_inspect_tab_health()}</Tabs.Trigger>
						<Tabs.Trigger value="compose" onclick={() => showLogs = false}>{m.containers_inspect_tab_compose()}</Tabs.Trigger>
					</Tabs.List>

					<!-- Overview Tab -->
					<Tabs.Content value="overview" class="space-y-4 overflow-auto">
						<!-- Real-time Stats (only for running containers) -->
						{#if containerData.State?.Running}
							<div class="grid grid-cols-2 lg:grid-cols-5 gap-3">
								<!-- CPU -->
								<div class="p-3 border border-border rounded-lg">
									<div class="flex items-center gap-2 mb-2">
										<Cpu class="w-4 h-4 text-blue-500" />
										<span class="text-xs font-medium">CPU</span>
										<span class="ml-auto text-sm font-bold">{currentStats?.cpuPercent?.toFixed(1) ?? '—'}%</span>
									</div>
									{#if cpuHistory.length >= 2}
										<svg class="w-full h-8" viewBox="0 0 120 32" preserveAspectRatio="none">
											<path
												d={generateAreaPath(cpuHistory, 120, 32)}
												fill="rgba(59, 130, 246, 0.2)"
											/>
											<path
												d={generateSparklinePath(cpuHistory, 120, 32)}
												fill="none"
												stroke="rgb(59, 130, 246)"
												stroke-width="1.5"
											/>
										</svg>
									{:else}
										<div class="h-8 flex items-center justify-center text-xs text-muted-foreground">{m.containers_inspect_loading()}</div>
									{/if}
								</div>
								<!-- Memory -->
								<div class="p-3 border border-border rounded-lg">
									<div class="flex items-center gap-2 mb-2">
										<MemoryStick class="w-4 h-4 text-green-500" />
										<span class="text-xs font-medium">{m.containers_inspect_memory()}</span>
										<span class="ml-auto text-sm font-bold">{currentStats?.memoryPercent?.toFixed(1) ?? '—'}%</span>
									</div>
									{#if memoryHistory.length >= 2}
										<svg class="w-full h-8" viewBox="0 0 120 32" preserveAspectRatio="none">
											<path
												d={generateAreaPath(memoryHistory, 120, 32)}
												fill="rgba(34, 197, 94, 0.2)"
											/>
											<path
												d={generateSparklinePath(memoryHistory, 120, 32)}
												fill="none"
												stroke="rgb(34, 197, 94)"
												stroke-width="1.5"
											/>
										</svg>
									{:else}
										<div class="h-8 flex items-center justify-center text-xs text-muted-foreground">{m.containers_inspect_loading()}</div>
									{/if}
									<div class="text-2xs text-muted-foreground mt-1">
										{formatBytes(currentStats?.memoryUsage ?? 0)} / {currentStats?.memoryLimit ? formatBytes(currentStats.memoryLimit) : m.containers_inspect_unlimited()}
									</div>
								</div>
								<!-- Network I/O -->
								<div class="p-3 border border-border rounded-lg">
									<div class="flex items-center gap-2 mb-2">
										<Network class="w-4 h-4 text-purple-500" />
										<span class="text-xs font-medium">{m.containers_inspect_network_io()}</span>
									</div>
									<div class="space-y-1 text-xs">
										<div class="flex justify-between">
											<span class="text-muted-foreground">RX:</span>
											<span class="font-mono">{formatBytes(currentStats?.networkRx ?? 0)}</span>
										</div>
										<div class="flex justify-between">
											<span class="text-muted-foreground">TX:</span>
											<span class="font-mono">{formatBytes(currentStats?.networkTx ?? 0)}</span>
										</div>
									</div>
								</div>
								<!-- Block I/O -->
								<div class="p-3 border border-border rounded-lg">
									<div class="flex items-center gap-2 mb-2">
										<HardDrive class="w-4 h-4 text-orange-500" />
										<span class="text-xs font-medium">{m.containers_inspect_disk_io()}</span>
									</div>
									<div class="space-y-1 text-xs">
										<div class="flex justify-between">
											<span class="text-muted-foreground">{m.containers_inspect_disk_read()}</span>
											<span class="font-mono">{formatBytes(currentStats?.blockRead ?? 0)}</span>
										</div>
										<div class="flex justify-between">
											<span class="text-muted-foreground">{m.containers_inspect_disk_write()}</span>
											<span class="font-mono">{formatBytes(currentStats?.blockWrite ?? 0)}</span>
										</div>
									</div>
								</div>
								<!-- Processes -->
								<div class="p-3 border border-border rounded-lg">
									<div class="flex items-center gap-2 mb-2">
										<Activity class="w-4 h-4 text-pink-500" />
										<span class="text-xs font-medium">{m.containers_inspect_processes()}</span>
										<button
											type="button"
											class="ml-auto text-sm font-bold hover:text-foreground/80 transition-colors"
											onclick={() => activeTab = 'processes'}
											title={m.containers_inspect_view_process_list()}
										>
											{processesData?.Processes?.length ?? '—'}
										</button>
									</div>
									<div class="h-8 flex items-center justify-center text-2xs text-muted-foreground">
										{#if processesData?.Processes?.length}
											{m.containers_inspect_processes_running()}
										{:else if processesLoading}
											<Loader2 class="w-3 h-3 animate-spin" />
										{:else}
											—
										{/if}
									</div>
								</div>
							</div>
						{/if}

						<!-- Status & Basic Info combined -->
						<div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
							<!-- Status -->
							<div class="space-y-3">
								<h3 class="text-sm font-semibold flex items-center gap-2">
									<Info class="w-4 h-4" />
									{m.containers_inspect_status()}
								</h3>
								<div class="grid grid-cols-2 gap-2 text-sm">
									<div>
										<p class="text-muted-foreground text-xs">{m.containers_inspect_state()}</p>
										<Badge variant={getStateColor(containerData.State?.Status || 'unknown')}>
											{containerData.State?.Status || m.containers_inspect_unknown()}
										</Badge>
									</div>
									<div>
										<p class="text-muted-foreground text-xs">{m.containers_inspect_restart_policy()}</p>
										<Badge variant="outline">{containerData.HostConfig?.RestartPolicy?.Name || 'no'}</Badge>
									</div>
									<div>
										<p class="text-muted-foreground text-xs">{m.containers_inspect_exit_code()}</p>
										<code class="text-xs">{containerData.State?.ExitCode ?? m.containers_inspect_not_available()}</code>
									</div>
									<div>
										<p class="text-muted-foreground text-xs">{m.containers_inspect_restart_count()}</p>
										<code class="text-xs">{containerData.RestartCount ?? 0}</code>
									</div>
								</div>
							</div>

							<!-- Basic Info -->
							<div class="space-y-3">
								<h3 class="text-sm font-semibold">{m.containers_inspect_basic_info()}</h3>
								<div class="grid grid-cols-2 gap-2 text-sm">
									<div>
										<p class="text-muted-foreground text-xs">ID</p>
										<code class="text-xs">{containerData.Id?.slice(0, 12)}</code>
									</div>
									<div>
										<p class="text-muted-foreground text-xs">{m.containers_inspect_platform()}</p>
										<p class="text-xs">{containerData.Platform || m.containers_inspect_not_available()}</p>
									</div>
									<div>
										<p class="text-muted-foreground text-xs">{m.containers_inspect_created()}</p>
										<p class="text-xs">{formatDate(containerData.Created)}</p>
									</div>
									<div>
										<p class="text-muted-foreground text-xs">{m.containers_inspect_started()}</p>
										<p class="text-xs">{formatDate(containerData.State?.StartedAt)}</p>
									</div>
								</div>
							</div>
						</div>

						<!-- Image -->
						<div class="space-y-2">
							<h3 class="text-sm font-semibold">{m.containers_inspect_image()}</h3>
							<div class="flex items-center gap-2 p-2 bg-muted rounded">
								<code class="text-xs break-all flex-1">{containerData.Config?.Image || m.containers_inspect_not_available()}</code>
								{#if hasImageUpdate}
									{#if onUpdate}
										<ConfirmPopover
											localized
											open={confirmUpdateImageOpen}
											action={m.confirm_action_update()}
											itemType={m.containers_item_container()}
											itemName={displayName || containerId.slice(0, 12)}
											title={m.containers_inspect_update_available_title()}
											onConfirm={doUpdate}
											onOpenChange={(o) => confirmUpdateImageOpen = o}
										>
											{#snippet children({ open })}
												<span class="flex items-center gap-1 text-xs text-amber-500 {open ? '' : 'hover:text-amber-400'} transition-colors shrink-0">
													<CircleArrowUp class="w-3.5 h-3.5 {$appSettings.highlightUpdates ? 'glow-amber' : ''}" />
													{m.containers_inspect_update_available()}
												</span>
											{/snippet}
										</ConfirmPopover>
									{:else}
										<span title={m.containers_inspect_newer_image_available()} class="flex items-center gap-1 text-xs text-amber-500 shrink-0">
											<CircleArrowUp class="w-3.5 h-3.5 {$appSettings.highlightUpdates ? 'glow-amber' : ''}" />
											{m.containers_inspect_update_available()}
										</span>
									{/if}
								{:else if cooldownHours}
									<button
										type="button"
										onclick={openCooldownNotes}
										title={m.containers_list_cooldown_notes_title()}
										class="flex items-center gap-1 text-xs text-muted-foreground shrink-0 hover:text-foreground transition-colors cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded"
									>
										<Clock class="w-3.5 h-3.5" />
										{m.containers_inspect_update_held_short({ hours: cooldownHours })}
									</button>
								{/if}
							</div>
						</div>

						<!-- Command -->
						{#if containerData.Path || containerData.Args}
							<div class="space-y-2">
								<h3 class="text-sm font-semibold">{m.containers_inspect_command()}</h3>
								<div class="p-2 bg-muted rounded">
									<code class="text-xs break-all">
										{containerData.Path || ''} {containerData.Args?.join(' ') || ''}
									</code>
								</div>
							</div>
						{/if}

					</Tabs.Content>

					<!-- Processes Tab -->
					<Tabs.Content value="processes" class="overflow-auto data-[state=inactive]:hidden">
						{#if !containerData.State?.Running}
							<div class="flex items-center gap-2 text-sm text-muted-foreground py-8 justify-center">
								<Moon class="w-5 h-5" />
								<span>{m.containers_inspect_not_running()}</span>
							</div>
						{:else if processesLoading}
							<div class="flex items-center justify-center py-8">
								<Loader2 class="w-6 h-6 animate-spin text-muted-foreground" />
							</div>
						{:else if processesError}
							<div class="text-sm text-red-600 dark:text-red-400 p-3 bg-red-50 dark:bg-red-950 rounded">
								{processesError}
							</div>
						{:else if processesData && processesData.Processes?.length > 0}
							<div class="border border-border rounded-lg overflow-auto max-h-[60vh]">
								<table class="w-full text-xs">
									<thead class="sticky top-0 bg-muted z-10">
										<tr class="border-b border-border">
											<th class="text-left p-2 font-medium text-muted-foreground">#</th>
											{#each processesData.Titles as title}
												<th class="text-left p-2 font-medium text-muted-foreground">{title}</th>
											{/each}
										</tr>
									</thead>
									<tbody>
										{#each processesData.Processes as process, i}
											<tr class="border-b border-border hover:bg-muted/50">
												<td class="p-2 text-muted-foreground">{i + 1}</td>
												{#each process as cell}
													<td class="p-2 font-mono">{cell}</td>
												{/each}
											</tr>
										{/each}
									</tbody>
								</table>
							</div>
							<div class="text-xs text-muted-foreground pt-2">
								{m.containers_inspect_process_count({ count: processesData.Processes.length })}
							</div>
						{:else}
							<p class="text-sm text-muted-foreground">{m.containers_inspect_no_processes()}</p>
						{/if}
					</Tabs.Content>

					<!-- Logs Tab -->
					<Tabs.Content value="logs" class="flex-1 min-h-0">
						<LogsPanel
							containerId={containerId}
							containerName={containerName || containerId.slice(0, 12)}
							visible={showLogs}
							envId={targetEnv?.id ?? null}
							fillHeight={true}
							showCloseButton={false}
							onClose={() => showLogs = false}
						/>
					</Tabs.Content>

					<!-- Terminal Tab: mounted once started, kept alive while the modal is open
					     (data-[state=inactive]:hidden hides it on other tabs without unmounting,
					     so the session survives tab switches). It closes when the modal closes. -->
					<Tabs.Content value="terminal" class="flex-1 min-h-0 flex flex-col gap-2 data-[state=inactive]:hidden">
						{#if terminalStarted}
							<div class="flex items-center gap-4 flex-wrap shrink-0">
								<ShellUserPicker
									containerId={containerId}
									envId={targetEnv?.id ?? null}
									bind:shell={terminalShell}
									bind:user={terminalUser}
									mode="exec"
									{preferredShell}
								/>
							</div>
							<div class="flex-1 min-h-0">
								<TerminalPanel
									containerId={containerId}
									containerName={containerName || containerId.slice(0, 12)}
									shell={terminalShell}
									user={terminalUser}
									mode="exec"
									visible={activeTab === 'terminal'}
									envId={targetEnv?.id ?? null}
									fillHeight={true}
									onClose={() => { terminalStarted = false; activeTab = 'overview'; }}
								/>
							</div>
						{/if}
					</Tabs.Content>

					<!-- Layers Tab -->
					<Tabs.Content value="layers" class="overflow-auto">
						{#if containerData?.Image}
							<ImageLayersView
								imageId={containerData.Image}
								imageName={containerData.Config?.Image || containerData.Image}
								envId={targetEnv?.id ?? null}
								visible={activeTab === 'layers'}
							/>
						{:else}
							<p class="text-sm text-muted-foreground py-8 text-center">{m.containers_inspect_no_image_info()}</p>
						{/if}
					</Tabs.Content>

					<!-- Network Tab -->
					<Tabs.Content value="network" class="space-y-4 overflow-auto">
						<!-- Network Mode -->
						<div class="space-y-2">
							<h3 class="text-sm font-semibold">{m.containers_inspect_network_mode()}</h3>
							<Badge variant="outline">{networkModeLabel}</Badge>
						</div>

						<!-- DNS Settings -->
						{#if containerData.HostConfig?.Dns?.length > 0 || containerData.HostConfig?.DnsSearch?.length > 0 || containerData.HostConfig?.DnsOptions?.length > 0}
							<div class="space-y-2">
								<h3 class="text-sm font-semibold">{m.containers_inspect_dns_config()}</h3>
								<div class="grid grid-cols-1 lg:grid-cols-3 gap-3">
									{#if containerData.HostConfig?.Dns?.length > 0}
										<div class="p-2 bg-muted rounded">
											<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_dns_servers()}</p>
											{#each containerData.HostConfig.Dns as dns}
												<code class="text-xs block">{dns}</code>
											{/each}
										</div>
									{/if}
									{#if containerData.HostConfig?.DnsSearch?.length > 0}
										<div class="p-2 bg-muted rounded">
											<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_dns_search()}</p>
											{#each containerData.HostConfig.DnsSearch as search}
												<code class="text-xs block">{search}</code>
											{/each}
										</div>
									{/if}
									{#if containerData.HostConfig?.DnsOptions?.length > 0}
										<div class="p-2 bg-muted rounded">
											<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_dns_options()}</p>
											{#each containerData.HostConfig.DnsOptions as opt}
												<code class="text-xs block">{opt}</code>
											{/each}
										</div>
									{/if}
								</div>
							</div>
						{/if}

						<!-- Extra Hosts -->
						{#if containerData.HostConfig?.ExtraHosts?.length > 0}
							<div class="space-y-2">
								<h3 class="text-sm font-semibold">{m.containers_inspect_extra_hosts()}</h3>
								<div class="space-y-1">
									{#each containerData.HostConfig.ExtraHosts as host}
										<div class="text-xs p-2 bg-muted rounded">
											<code>{host}</code>
										</div>
									{/each}
								</div>
							</div>
						{/if}

						<!-- Networks -->
						<div class="space-y-2">
							<h3 class="text-sm font-semibold">{m.containers_inspect_connected_networks()}</h3>
							{#if isSharedNetworkMode}
								<p class="text-xs text-muted-foreground">
									{m.containers_inspect_shared_namespace_before()} <code class="px-1 py-0.5 rounded bg-muted">{containerData.HostConfig?.NetworkMode}</code> {m.containers_inspect_shared_namespace_after()}
								</p>
							{:else if containerData.NetworkSettings?.Networks && Object.keys(containerData.NetworkSettings.Networks).length > 0}
								<div class="space-y-2">
									{#each Object.entries(containerData.NetworkSettings.Networks) as [networkName, networkData]}
									{@const netData = networkData as any}
										<div class="p-3 border border-border rounded-lg space-y-2">
											<div class="flex items-center justify-between">
												<div class="flex items-center gap-2">
													<span class="font-medium text-sm">{networkName}</span>
													<Badge variant="secondary" class="text-xs">{netData.NetworkID?.slice(0, 12)}</Badge>
												</div>
												{#if containerData.State?.Running}
													<Button
														variant="ghost"
														size="sm"
														class="h-6 px-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
														disabled={networkDisconnecting === networkName}
														onclick={() => disconnectFromNetwork(netData.NetworkID, networkName)}
													>
														{#if networkDisconnecting === networkName}
															<Loader2 class="w-3 h-3 mr-1 animate-spin" />
														{:else}
															<Unlink class="w-3 h-3 mr-1" />
														{/if}
														{m.containers_inspect_network_leave()}
													</Button>
												{/if}
											</div>
											<div class="grid grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
												{#if networkData.IPAddress}
													<div>
														<p class="text-muted-foreground">IPv4</p>
														<code>{networkData.IPAddress}</code>
													</div>
												{/if}
												{#if networkData.GlobalIPv6Address}
													<div>
														<p class="text-muted-foreground">IPv6</p>
														<code>{networkData.GlobalIPv6Address}</code>
													</div>
												{/if}
												{#if networkData.MacAddress}
													<div>
														<p class="text-muted-foreground">MAC</p>
														<code>{networkData.MacAddress}</code>
													</div>
												{/if}
												{#if networkData.Gateway}
													<div>
														<p class="text-muted-foreground">{m.containers_inspect_gateway()}</p>
														<code>{networkData.Gateway}</code>
													</div>
												{/if}
												{#if networkData.Aliases?.length > 0}
													<div class="col-span-2">
														<p class="text-muted-foreground">{m.containers_inspect_aliases()}</p>
														<code>{networkData.Aliases.join(', ')}</code>
													</div>
												{/if}
											</div>
										</div>
									{/each}
								</div>
							{:else}
								<p class="text-xs text-muted-foreground">{m.containers_inspect_no_networks_connected()}</p>
							{/if}

							<!-- Join network dropdown -->
							{#if containerData.State?.Running && !isSharedNetworkMode}
								<div class="flex items-center gap-2 pt-1">
									<Select.Root type="single" bind:value={selectedNetwork}>
										<Select.Trigger class="flex-1 h-8 text-xs">
											{#if selectedNetwork}
												{@const net = unconnectedNetworks.find(n => n.id === selectedNetwork)}
												<span class="flex items-center gap-2">
													<Network class="w-3 h-3 text-muted-foreground" />
													{net?.name || m.containers_inspect_network_unknown()}
													<Badge variant="outline" class="text-[10px] px-1 py-0">{net?.driver}</Badge>
												</span>
											{:else}
												<span class="text-muted-foreground">
													{networksLoading ? m.containers_inspect_networks_loading() : unconnectedNetworks.length > 0 ? m.containers_inspect_network_join_placeholder() : m.containers_inspect_no_networks_available()}
												</span>
											{/if}
										</Select.Trigger>
										<Select.Content>
											{#each unconnectedNetworks as network}
												<Select.Item value={network.id}>
													<span class="flex items-center gap-2">
														<Network class="w-3 h-3 text-muted-foreground" />
														{network.name}
														<Badge variant="outline" class="text-[10px] px-1 py-0 ml-auto">{network.driver}</Badge>
													</span>
												</Select.Item>
											{/each}
										</Select.Content>
									</Select.Root>
									<Button
										size="sm"
										class="h-8"
										disabled={!selectedNetwork || networkConnecting}
										onclick={connectToNetwork}
									>
										{#if networkConnecting}
											<Loader2 class="w-3.5 h-3.5 mr-1 animate-spin" />
										{:else}
											<Link class="w-3.5 h-3.5 mr-1" />
										{/if}
										{m.containers_inspect_network_join()}
									</Button>
								</div>
							{/if}
						</div>

						<!-- Ports -->
						{#if containerData.NetworkSettings?.Ports && Object.keys(containerData.NetworkSettings.Ports).length > 0}
							{@const inspectParsedUrl = parseCustomUrl(containerData.Config?.Labels?.['dockhand.url'])}
							<div class="space-y-2">
								<h3 class="text-sm font-semibold">{m.containers_inspect_port_mappings()}</h3>
								<div class="flex flex-wrap gap-2">
									{#if inspectParsedUrl}
										<div class="flex items-center gap-2 text-xs p-2 bg-primary/10 rounded">
											<a
												href={inspectParsedUrl.url}
												target="_blank"
												rel="noopener noreferrer"
												class="inline-flex items-center gap-1 text-primary hover:underline"
												title={m.containers_inspect_open_url({ url: inspectParsedUrl.url })}
											>
												<Globe class="w-3 h-3" />
												<span>{inspectParsedUrl.name || inspectParsedUrl.url.replace(/^https?:\/\//, '')}</span>
												<ExternalLink class="w-3 h-3 opacity-60" />
											</a>
										</div>
									{/if}
									{#each Object.entries(containerData.NetworkSettings.Ports) as [containerPort, hostBindings]}
										{#if hostBindings && hostBindings.length > 0}
											{#each hostBindings as binding}
												{@const portParsedOverride = parseCustomUrl(containerData.Config?.Labels?.[`dockhand.port.${binding.HostPort}.url`])}
												{@const url = portParsedOverride?.url || getPortUrl(parseInt(binding.HostPort))}
												<div class="flex items-center gap-2 text-xs p-2 bg-muted rounded">
													{#if url}
														<a
															href={url}
															target="_blank"
															rel="noopener noreferrer"
															class="inline-flex items-center gap-1 text-primary hover:underline"
															title={m.containers_inspect_open_url({ url })}
														>
															<code>{portParsedOverride?.name ?? `${binding.HostIp || '0.0.0.0'}:${binding.HostPort}`}</code>
															<ExternalLink class="w-3 h-3" />
														</a>
													{:else}
														<code>{binding.HostIp || '0.0.0.0'}:{binding.HostPort}</code>
													{/if}
													<span class="text-muted-foreground">→</span>
													<code>{containerPort}</code>
												</div>
											{/each}
										{:else}
											<div class="flex items-center gap-2 text-xs p-2 bg-amber-500/10 border border-amber-500/20 rounded">
												<code class="text-amber-600 dark:text-amber-400">exposed</code>
												<code class="text-amber-600 dark:text-amber-400">{containerPort}</code>
											</div>
										{/if}
									{/each}
								</div>
							</div>
						{/if}
					</Tabs.Content>

					<!-- Mounts Tab -->
					<Tabs.Content value="mounts" class="space-y-4 overflow-auto">
						{#if containerData.Mounts && containerData.Mounts.length > 0}
							<div class="space-y-2">
								{#each containerData.Mounts as mount}
									<div class="p-3 border border-border rounded-lg space-y-2">
										<div class="flex items-center justify-between">
											<!-- Typed mount chip, consistent with the backup picker/log (amber Folder
											     for bind, sky HardDrive for volume). -->
											{#if mount.Type === 'bind'}
												<span class="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-600 dark:text-amber-400"><Folder class="h-3 w-3" />bind</span>
											{:else if mount.Type === 'volume'}
												<span class="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-600 dark:text-sky-400"><HardDrive class="h-3 w-3" />volume</span>
											{:else}
												<Badge variant="outline" class="text-xs">{mount.Type}</Badge>
											{/if}
											<Badge variant={mount.RW ? 'default' : 'secondary'} class="text-xs">
												{mount.RW ? m.containers_inspect_mount_read_write() : m.containers_inspect_mount_read_only()}
											</Badge>
										</div>
										<div class="grid grid-cols-1 lg:grid-cols-2 gap-2 text-xs">
											<div>
												<p class="text-muted-foreground">{m.containers_inspect_mount_source()}</p>
												<code class="break-all">{mount.Source || mount.Name || m.containers_inspect_not_available()}</code>
											</div>
											<div>
												<p class="text-muted-foreground">{m.containers_inspect_mount_destination()}</p>
												<code class="break-all">{mount.Destination}</code>
											</div>
											{#if mount.Driver}
												<div>
													<p class="text-muted-foreground">{m.containers_inspect_driver()}</p>
													<code>{mount.Driver}</code>
												</div>
											{/if}
											{#if mount.Propagation}
												<div>
													<p class="text-muted-foreground">{m.containers_inspect_mount_propagation()}</p>
													<code>{mount.Propagation}</code>
												</div>
											{/if}
										</div>
									</div>
								{/each}
							</div>
						{:else}
							<p class="text-sm text-muted-foreground">{m.containers_inspect_no_mounts()}</p>
						{/if}
					</Tabs.Content>

					<!-- Files Tab -->
					<Tabs.Content value="files" class="flex-1 min-h-0">
						{#if containerData.State?.Running && !containerData.State?.Paused}
							<FileBrowserPanel
								containerId={containerId}
								envId={targetEnv?.id ?? undefined}
								initialPath={fileBrowserStartPath(containerData.Config?.WorkingDir)}
							/>
						{:else if containerData.State?.Paused}
							<div class="flex items-center gap-2 text-sm text-muted-foreground py-8 justify-center">
								<Moon class="w-5 h-5" />
								<span>{m.containers_inspect_paused()}</span>
							</div>
						{:else}
							<div class="flex items-center gap-2 text-sm text-muted-foreground py-8 justify-center">
								<Moon class="w-5 h-5" />
								<span>{m.containers_inspect_not_running()}</span>
							</div>
						{/if}
					</Tabs.Content>

					<!-- Environment Tab -->
					<Tabs.Content value="env" class="space-y-4 overflow-auto">
						{#if containerData.divergence?.env?.length > 0}
							<div class="flex items-start gap-2 text-xs p-2.5 rounded border border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-300">
								<Info class="w-3.5 h-3.5 shrink-0 mt-0.5" />
								<div class="min-w-0">
									{m.containers_inspect_env_diverge({ count: containerData.divergence.env.length })}
									<span class="font-mono">{containerData.divergence.env.join(', ')}</span>.
									{m.containers_inspect_divergence_note()}
								</div>
							</div>
						{/if}
						{#if containerData.Config?.Env && containerData.Config.Env.length > 0}
							<div class="space-y-1">
								{#each [...containerData.Config.Env].sort((a, b) => a.split('=')[0].localeCompare(b.split('=')[0])) as envVar}
									{@const [key, ...valueParts] = envVar.split('=')}
									{@const value = valueParts.join('=')}
									{@const diverges = containerData.divergence?.env?.includes(key)}
									<div class="text-xs p-2 rounded {diverges ? 'bg-amber-500/10 border border-amber-500/30' : 'bg-muted'}">
										<code class="text-muted-foreground font-medium">{key}</code>
										<code class="text-muted-foreground">=</code>
										<code class="break-all">{value}</code>
									</div>
								{/each}
							</div>
						{:else}
							<p class="text-sm text-muted-foreground">{m.containers_inspect_no_env()}</p>
						{/if}
					</Tabs.Content>

					<!-- Labels Tab -->
					<Tabs.Content value="labels" class="space-y-3 overflow-auto">
						{#if containerData.divergence?.labels?.length > 0}
							<div class="flex items-start gap-2 text-xs p-2.5 rounded border border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-300">
								<Info class="w-3.5 h-3.5 shrink-0 mt-0.5" />
								<div class="min-w-0">
									{m.containers_inspect_labels_diverge({ count: containerData.divergence.labels.length })}
									<span class="font-mono">{containerData.divergence.labels.join(', ')}</span>.
									{m.containers_inspect_divergence_note()}
								</div>
							</div>
						{/if}
						{#if containerData.Config?.Labels && Object.keys(containerData.Config.Labels).length > 0}
							{@const allLabels = Object.entries(containerData.Config.Labels).sort((a, b) => a[0].localeCompare(b[0]))}
							{@const filter = labelFilter.trim().toLowerCase()}
							{@const visibleLabels = filter
								? allLabels.filter(([k, v]) => k.toLowerCase().includes(filter) || String(v).toLowerCase().includes(filter))
								: allLabels}
							<div class="flex items-center gap-2">
								<Input
									type="search"
									placeholder={m.containers_inspect_filter_labels()}
									bind:value={labelFilter}
									class="h-8 text-xs flex-1"
								/>
								<span class="text-xs text-muted-foreground shrink-0">
									{visibleLabels.length === allLabels.length
										? m.containers_inspect_label_count({ count: allLabels.length })
										: m.containers_inspect_label_count_filtered({ visible: visibleLabels.length, total: allLabels.length })}
								</span>
								<Button
									variant="outline"
									size="sm"
									onclick={() => copyAllLabels(visibleLabels)}
									disabled={visibleLabels.length === 0}
									title={copiedAllLabels ? m.containers_inspect_copied() : m.containers_inspect_copy_visible_labels()}
								>
									{#if copiedAllLabels}
										<Check class="w-3 h-3 mr-1.5 text-green-500" />
										{m.containers_inspect_copied_short()}
									{:else}
										<Copy class="w-3 h-3 mr-1.5" />
										{m.containers_inspect_copy_all()}
									{/if}
								</Button>
							</div>
							{#if visibleLabels.length > 0}
								<div class="space-y-1">
									{#each visibleLabels as [key, value]}
										{@const diverges = containerData.divergence?.labels?.includes(key)}
										<div class="text-xs p-2 rounded flex items-start gap-2 group {diverges ? 'bg-amber-500/10 border border-amber-500/30' : 'bg-muted'}">
											<div class="flex-1 min-w-0">
												<code class="text-muted-foreground font-medium">{key}</code>
												<code class="text-muted-foreground">=</code>
												<code class="break-all">{value}</code>
											</div>
											<button
												type="button"
												onclick={() => copyLabel(key, value)}
												class="shrink-0 p-1 rounded hover:bg-background/50 transition-colors opacity-0 group-hover:opacity-100 {copiedLabel === key ? '!opacity-100' : ''}"
												title={copiedLabel === key ? m.containers_inspect_copied() : m.containers_inspect_copy_label()}
											>
												{#if copiedLabel === key}
													<Check class="w-3 h-3 text-green-500" />
												{:else}
													<Copy class="w-3 h-3 text-muted-foreground" />
												{/if}
											</button>
										</div>
									{/each}
								</div>
							{:else}
								<p class="text-sm text-muted-foreground">{m.containers_inspect_no_labels_match({ filter: labelFilter })}</p>
							{/if}
						{:else}
							<p class="text-sm text-muted-foreground">{m.containers_inspect_no_labels()}</p>
						{/if}
					</Tabs.Content>

					<!-- Security Tab -->
					<Tabs.Content value="security" class="space-y-4 overflow-auto">
						<!-- Privileged & User -->
						<div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
							<div class="p-3 border border-border rounded-lg">
								<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_privileged()}</p>
								<Badge variant={containerData.HostConfig?.Privileged ? 'destructive' : 'secondary'}>
									{containerData.HostConfig?.Privileged ? m.containers_inspect_yes() : m.containers_inspect_no()}
								</Badge>
							</div>
							<div class="p-3 border border-border rounded-lg">
								<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_readonly_root()}</p>
								<Badge variant={containerData.HostConfig?.ReadonlyRootfs ? 'default' : 'outline'}>
									{containerData.HostConfig?.ReadonlyRootfs ? m.containers_inspect_yes() : m.containers_inspect_no()}
								</Badge>
							</div>
							<div class="p-3 border border-border rounded-lg">
								<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_user()}</p>
								<code class="text-xs">{displayContainerUser(containerData.Config?.User, processesData)}</code>
							</div>
							<div class="p-3 border border-border rounded-lg">
								<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_user_namespace()}</p>
								<code class="text-xs">{containerData.HostConfig?.UsernsMode || 'host'}</code>
							</div>
						</div>

						<!-- Security Options -->
						{#if containerData.HostConfig?.SecurityOpt?.length > 0}
							<div class="space-y-2">
								<h3 class="text-sm font-semibold">{m.containers_inspect_security_options()}</h3>
								<div class="space-y-1">
									{#each containerData.HostConfig.SecurityOpt as opt}
										<div class="text-xs p-2 bg-muted rounded">
											<code>{opt}</code>
										</div>
									{/each}
								</div>
							</div>
						{/if}

						<!-- AppArmor / Seccomp -->
						<div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
							{#if containerData.AppArmorProfile !== undefined}
								<div class="p-3 border border-border rounded-lg">
									<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_apparmor_profile()}</p>
									<code class="text-xs">{containerData.AppArmorProfile || 'unconfined'}</code>
								</div>
							{/if}
							{#if containerData.HostConfig?.SecurityOpt?.some((o: string) => o.startsWith('seccomp'))}
								<div class="p-3 border border-border rounded-lg">
									<p class="text-xs text-muted-foreground mb-1">Seccomp</p>
									<code class="text-xs">
										{containerData.HostConfig.SecurityOpt.find((o: string) => o.startsWith('seccomp'))?.split('=')[1] || m.containers_inspect_default()}
									</code>
								</div>
							{/if}
						</div>

						<!-- Capabilities -->
						<div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
							{#if containerData.HostConfig?.CapAdd?.length > 0}
								<div class="space-y-2">
									<h3 class="text-sm font-semibold text-green-600 dark:text-green-400">{m.containers_inspect_added_capabilities()}</h3>
									<div class="flex flex-wrap gap-1">
										{#each containerData.HostConfig.CapAdd as cap}
											<Badge variant="outline" class="text-xs bg-green-500/10">{cap}</Badge>
										{/each}
									</div>
								</div>
							{/if}
							{#if containerData.HostConfig?.CapDrop?.length > 0}
								<div class="space-y-2">
									<h3 class="text-sm font-semibold text-red-600 dark:text-red-400">{m.containers_inspect_dropped_capabilities()}</h3>
									<div class="flex flex-wrap gap-1">
										{#each containerData.HostConfig.CapDrop as cap}
											<Badge variant="outline" class="text-xs bg-red-500/10">{cap}</Badge>
										{/each}
									</div>
								</div>
							{/if}
						</div>

						{#if !containerData.HostConfig?.CapAdd?.length && !containerData.HostConfig?.CapDrop?.length && !containerData.HostConfig?.SecurityOpt?.length}
							<p class="text-sm text-muted-foreground">{m.containers_inspect_default_security()}</p>
						{/if}
					</Tabs.Content>

					<!-- Resources Tab -->
					<Tabs.Content value="resources" class="space-y-4 overflow-auto">
						<!-- CPU & Memory Limits -->
						<div class="space-y-2">
							<h3 class="text-sm font-semibold flex items-center gap-2">
								<Settings2 class="w-4 h-4" />
								{m.containers_inspect_resource_limits()}
							</h3>
							<div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
								<div class="p-3 border border-border rounded-lg">
									<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_cpu_shares()}</p>
									<code class="text-sm">{containerData.HostConfig?.CpuShares || m.containers_inspect_default()}</code>
								</div>
								<div class="p-3 border border-border rounded-lg">
									<p class="text-xs text-muted-foreground mb-1">CPUs</p>
									<code class="text-sm">{containerData.HostConfig?.NanoCpus ? (containerData.HostConfig.NanoCpus / 1e9).toFixed(2) : m.containers_inspect_unlimited()}</code>
								</div>
								<div class="p-3 border border-border rounded-lg">
									<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_memory()}</p>
									<code class="text-sm">{formatMemory(containerData.HostConfig?.Memory)}</code>
								</div>
								<div class="p-3 border border-border rounded-lg">
									<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_memory_swap()}</p>
									<code class="text-sm">{formatMemory(containerData.HostConfig?.MemorySwap)}</code>
								</div>
								<div class="p-3 border border-border rounded-lg">
									<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_memory_reservation()}</p>
									<code class="text-sm">{formatMemory(containerData.HostConfig?.MemoryReservation)}</code>
								</div>
								<div class="p-3 border border-border rounded-lg">
									<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_pids_limit()}</p>
									<code class="text-sm">{containerData.HostConfig?.PidsLimit ?? m.containers_inspect_unlimited()}</code>
								</div>
								<div class="p-3 border border-border rounded-lg">
									<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_oom_kill()}</p>
									<Badge variant={containerData.HostConfig?.OomKillDisable ? 'destructive' : 'default'}>
										{containerData.HostConfig?.OomKillDisable ? m.containers_inspect_disabled() : m.containers_inspect_enabled()}
									</Badge>
								</div>
								<div class="p-3 border border-border rounded-lg">
									<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_cpu_period_quota()}</p>
									<code class="text-sm">
										{containerData.HostConfig?.CpuPeriod || 0}/{containerData.HostConfig?.CpuQuota || 0}
									</code>
								</div>
							</div>
						</div>

						<!-- Ulimits -->
						{#if containerData.HostConfig?.Ulimits?.length > 0}
							<div class="space-y-2">
								<h3 class="text-sm font-semibold">Ulimits</h3>
								<div class="grid grid-cols-1 lg:grid-cols-2 gap-2">
									{#each containerData.HostConfig.Ulimits as ulimit}
										<div class="flex justify-between text-xs p-2 bg-muted rounded">
											<code class="text-muted-foreground">{ulimit.Name}</code>
											<code>soft={ulimit.Soft} hard={ulimit.Hard}</code>
										</div>
									{/each}
								</div>
							</div>
						{/if}

						<!-- Devices -->
						{#if containerData.HostConfig?.Devices?.length > 0}
							<div class="space-y-2">
								<h3 class="text-sm font-semibold">{m.containers_inspect_devices()}</h3>
								<div class="space-y-1">
									{#each containerData.HostConfig.Devices as device}
										<div class="text-xs p-2 bg-muted rounded flex gap-2">
											<code class="text-muted-foreground">{device.PathOnHost}</code>
											<span class="text-muted-foreground">→</span>
											<code>{device.PathInContainer}</code>
											{#if device.CgroupPermissions}
												<Badge variant="outline" class="text-2xs">{device.CgroupPermissions}</Badge>
											{/if}
										</div>
									{/each}
								</div>
							</div>
						{/if}

						<!-- GPU / Device Requests -->
						{#if containerData.HostConfig?.DeviceRequests?.length > 0 || (containerData.HostConfig?.Runtime && containerData.HostConfig.Runtime !== 'runc')}
							<div class="space-y-2">
								<h3 class="text-sm font-semibold flex items-center gap-2">
									<Gpu class="w-4 h-4" />
									GPU
								</h3>
								<div class="grid grid-cols-2 lg:grid-cols-3 gap-3">
									{#if containerData.HostConfig?.Runtime}
										<div class="p-3 border border-border rounded-lg">
											<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_runtime()}</p>
											<code class="text-sm">{containerData.HostConfig.Runtime}</code>
										</div>
									{/if}
									{#if containerData.HostConfig?.DeviceRequests?.length > 0}
										{@const req = containerData.HostConfig.DeviceRequests[0]}
										<div class="p-3 border border-border rounded-lg">
											<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_gpu_count()}</p>
											<code class="text-sm">{req.Count === -1 ? m.containers_inspect_gpu_all() : req.Count}</code>
										</div>
										{#if req.Driver}
											<div class="p-3 border border-border rounded-lg">
												<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_driver()}</p>
												<code class="text-sm">{req.Driver}</code>
											</div>
										{/if}
										{#if req.DeviceIDs?.length > 0}
											<div class="p-3 border border-border rounded-lg col-span-full">
												<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_device_ids()}</p>
												<div class="flex flex-wrap gap-1.5">
													{#each req.DeviceIDs as id}
														<Badge variant="secondary" class="text-2xs">{id}</Badge>
													{/each}
												</div>
											</div>
										{/if}
										{#if req.Capabilities?.length > 0}
											<div class="p-3 border border-border rounded-lg col-span-full">
												<p class="text-xs text-muted-foreground mb-1">{m.containers_inspect_capabilities()}</p>
												<div class="flex flex-wrap gap-1.5">
													{#each req.Capabilities.flat() as cap}
														<Badge variant="outline" class="text-2xs bg-violet-50 text-violet-700 dark:bg-violet-900/30 dark:text-violet-400">{cap}</Badge>
													{/each}
												</div>
											</div>
										{/if}
									{/if}
								</div>
							</div>
						{/if}

						<!-- Cgroup -->
						<div class="space-y-2">
							<h3 class="text-sm font-semibold">{m.containers_inspect_cgroup_settings()}</h3>
							<div class="grid grid-cols-2 lg:grid-cols-3 gap-3">
								<div class="p-2 bg-muted rounded">
									<p class="text-xs text-muted-foreground">Cgroup</p>
									<code class="text-xs">{containerData.HostConfig?.Cgroup || m.containers_inspect_default()}</code>
								</div>
								<div class="p-2 bg-muted rounded">
									<p class="text-xs text-muted-foreground">{m.containers_inspect_cgroup_parent()}</p>
									<code class="text-xs">{containerData.HostConfig?.CgroupParent || m.containers_inspect_default()}</code>
								</div>
								<div class="p-2 bg-muted rounded">
									<p class="text-xs text-muted-foreground">{m.containers_inspect_cgroupns_mode()}</p>
									<code class="text-xs">{containerData.HostConfig?.CgroupnsMode || 'host'}</code>
								</div>
							</div>
						</div>
					</Tabs.Content>

					<!-- Health Tab -->
					<Tabs.Content value="health" class="flex flex-col overflow-hidden">
						{@const healthConfig = containerData.Config?.Healthcheck}
						{@const healthState = containerData.State?.Health}
						{@const formatNs = (ns: number) => ns ? `${ns / 1e9}s` : '-'}
						{#if healthConfig || healthState}
							<div class="flex flex-col flex-1 min-h-0 gap-4">
								<!-- Healthcheck Configuration -->
								{#if healthConfig && healthConfig.Test && healthConfig.Test.length > 0}
									<div class="shrink-0">
										<h3 class="text-sm font-semibold mb-2">{m.containers_inspect_health_configuration()}</h3>
										<div class="grid grid-cols-2 gap-3 text-sm">
											<div class="col-span-2">
												<p class="text-muted-foreground">{m.containers_inspect_command()}</p>
												<code class="text-xs break-all">{healthConfig.Test.join(' ')}</code>
											</div>
											<div>
												<p class="text-muted-foreground">{m.containers_inspect_health_interval()}</p>
												<code class="text-xs">{formatNs(healthConfig.Interval)}</code>
											</div>
											<div>
												<p class="text-muted-foreground">{m.containers_inspect_health_timeout()}</p>
												<code class="text-xs">{formatNs(healthConfig.Timeout)}</code>
											</div>
											<div>
												<p class="text-muted-foreground">{m.containers_inspect_health_retries()}</p>
												<code class="text-xs">{healthConfig.Retries || '-'}</code>
											</div>
											<div>
												<p class="text-muted-foreground">{m.containers_inspect_health_start_period()}</p>
												<code class="text-xs">{formatNs(healthConfig.StartPeriod)}</code>
											</div>
										</div>
									</div>
								{/if}

								<!-- Runtime Status -->
								{#if healthState}
									<div class="shrink-0">
										<h3 class="text-sm font-semibold mb-2">{m.containers_inspect_status()}</h3>
										<div class="grid grid-cols-2 gap-3 text-sm">
											<div>
												<p class="text-muted-foreground">{m.containers_inspect_health_current_status()}</p>
												<Badge variant={healthState.Status === 'healthy' ? 'default' : healthState.Status === 'starting' ? 'secondary' : 'destructive'}>
													{healthState.Status}
												</Badge>
											</div>
											<div>
												<p class="text-muted-foreground">{m.containers_inspect_health_failing_streak()}</p>
												<code class="text-xs">{healthState.FailingStreak || 0}</code>
											</div>
										</div>
									</div>

									{#if healthState.Log && healthState.Log.length > 0}
										<div class="flex flex-col flex-1 min-h-0">
											<h3 class="text-sm font-semibold mb-2 shrink-0">{m.containers_inspect_health_log()}</h3>
											<div class="space-y-1 overflow-y-auto flex-1">
												{#each healthState.Log.slice(-5) as log}
													<div class="p-2 border border-border rounded text-xs space-y-1">
														<div class="flex justify-between items-center">
															<Badge variant={log.ExitCode === 0 ? 'default' : 'destructive'} class="text-xs">
																{m.containers_inspect_health_exit({ code: log.ExitCode })}
															</Badge>
															<span class="text-muted-foreground">{formatDate(log.End)}</span>
														</div>
														{#if log.Output}
															<code class="block text-xs bg-muted p-1 rounded break-all">{log.Output.trim()}</code>
														{/if}
													</div>
												{/each}
											</div>
										</div>
									{/if}
								{:else if healthConfig}
									<p class="text-sm text-muted-foreground">{m.containers_inspect_health_waiting()}</p>
								{/if}
							</div>
						{:else}
							<p class="text-sm text-muted-foreground">{m.containers_inspect_no_health_check()}</p>
						{/if}
					</Tabs.Content>

					<!-- Compose Tab (last) -->
					<Tabs.Content value="compose" class="flex-1 min-h-0">
						{#if activeTab === 'compose'}
							<ContainerComposeTab
								{containerId}
								containerName={containerName || containerId.slice(0, 12)}
								envId={targetEnv?.id ?? null}
							/>
						{/if}
					</Tabs.Content>
				</Tabs.Root>
			{/if}
		</div>

		<Dialog.Footer class="shrink-0">
			<Button variant="outline" onclick={() => (open = false)}>{m.ui_close()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<!-- Inspect (raw) modal -->
<CooldownNotesModal
	bind:container={cooldownNotesContainer}
	{cooldownHours}
	envId={targetEnv?.id ?? null}
	onUpdateNow={onUpdate ? (id, name) => onUpdate(id, name) : undefined}
/>

<Dialog.Root bind:open={showRawJson}>
	<Dialog.Content class="max-w-4xl max-h-[90vh] sm:max-h-[80vh] flex flex-col">
		<Dialog.Header class="shrink-0">
			<Dialog.Title class="flex items-center gap-2">
				<Code class="w-5 h-5" />
				{m.containers_inspect_raw()}
				<Button
					variant="outline"
					size="sm"
					onclick={copyJson}
					title={jsonCopied === 'ok' ? m.containers_inspect_copied() : m.containers_inspect_copy_to_clipboard()}
				>
					{#if jsonCopied === 'error'}
						<Tooltip.Root open>
							<Tooltip.Trigger>
								<XCircle class="w-4 h-4 mr-1.5 text-red-500" />
							</Tooltip.Trigger>
							<Tooltip.Content>{m.containers_inspect_copy_requires_https()}</Tooltip.Content>
						</Tooltip.Root>
						<span class="text-red-500">{m.containers_inspect_copy_failed()}</span>
					{:else if jsonCopied === 'ok'}
						<Check class="w-4 h-4 mr-1.5 text-green-500" />
						<span class="text-green-500">{m.containers_inspect_copied()}</span>
					{:else}
						<Copy class="w-4 h-4 mr-1.5" />
						{m.containers_inspect_copy()}
					{/if}
				</Button>
			</Dialog.Title>
		</Dialog.Header>
		<div class="flex-1 overflow-auto min-h-0">
			<div class="bg-gray-100 dark:bg-zinc-900 rounded-lg text-xs font-mono overflow-auto h-full">
				<table class="w-full">
					<tbody>
						{#each jsonLines as line, i}
							<tr class="hover:bg-gray-200/50 dark:hover:bg-zinc-800/50">
								<td class="text-right text-gray-400 dark:text-zinc-500 select-none px-3 py-0 border-r border-gray-300 dark:border-zinc-700 sticky left-0 bg-gray-100 dark:bg-zinc-900">{i + 1}</td>
								<td class="px-3 py-0 whitespace-pre text-gray-900 dark:text-gray-100">{@html line || ' '}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</div>
		<Dialog.Footer class="shrink-0">
			<Button variant="outline" onclick={() => showRawJson = false}>{m.ui_close()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

