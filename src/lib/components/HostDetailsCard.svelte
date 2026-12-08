<script module lang="ts">
	interface HostInfo {
		hostname: string;
		ipAddress: string;
		platform: string;
		arch: string;
		cpus: number;
		totalMemory: number;
		uptime: number;
		dockerVersion: string;
		environment?: { connectionType?: string; hawserVersion?: string };
	}
	interface DiskUsage { LayersSize?: number; Volumes?: { UsageData?: { Size?: number } }[] }
	interface Loaded { host: HostInfo | null; disk: number | null; failed: boolean }

	// Module scope so the result survives the card unmounting on mouseleave: one in-flight
	// or settled promise per env id, shared across every mount. The promise is both the
	// single-flight guard and the cache - re-hovering an env awaits the settled promise, so
	// it shows instantly and never re-hits the daemon.
	const loads = new Map<number, Promise<Loaded>>();

	function loadHost(id: number): Promise<Loaded> {
		const existing = loads.get(id);
		if (existing) return existing;
		const p = (async (): Promise<Loaded> => {
			try {
				const [hRes, dRes] = await Promise.all([
					fetch(`/api/host?env=${id}`),
					fetch(`/api/system/disk?env=${id}`)
				]);
				const h: HostInfo | null = hRes.ok ? await hRes.json() : null;
				let disk: number | null = null;
				if (dRes.ok) {
					const d: { diskUsage?: DiskUsage } = await dRes.json();
					const du = d.diskUsage;
					disk = du ? (du.LayersSize || 0) + (du.Volumes?.reduce((s, v) => s + (v.UsageData?.Size || 0), 0) || 0) : 0;
				}
				return { host: h, disk, failed: !h };
			} catch {
				// Drop the rejected entry so a later hover can retry.
				loads.delete(id);
				return { host: null, disk: null, failed: true };
			}
		})();
		loads.set(id, p);
		return p;
	}
</script>

<script lang="ts">
	import { Server, Monitor, Box, Route, UndoDot, Icon, Cpu, MemoryStick, HardDrive, Clock, Loader2 } from 'lucide-svelte';
	import { whale } from '@lucide/lab';
	import EnvironmentIcon from '$lib/components/EnvironmentIcon.svelte';
	import { formatBytes } from '$lib/utils/format';
	import { m } from '$lib/paraglide/messages.js';
	import type { Environment } from '$lib/stores/environment';

	// The details card for one scoped environment's pill, shown on hover. Host details are
	// fetched per env on first hover (loadHost) and cached in module scope for the session.
	let { env }: { env: Environment } = $props();

	let host = $state<HostInfo | null>(null);
	let diskBytes = $state<number | null>(null);
	let loading = $state(true);
	let failed = $state(false);

	function isMeaningful(v: string | undefined | null): v is string {
		return !!v && v.trim() !== '' && v.trim().toLowerCase() !== 'unknown';
	}
	const hostLabel = $derived.by(() => {
		if (!host) return '';
		const h = isMeaningful(host.hostname) ? host.hostname.trim() : '';
		const ip = isMeaningful(host.ipAddress) ? host.ipAddress.trim() : '';
		if (h && ip && h !== ip) return `${h} (${ip})`;
		return h || ip;
	});

	function formatUptime(seconds: number): string {
		const days = Math.floor(seconds / 86400);
		const hours = Math.floor((seconds % 86400) / 3600);
		return days > 0 ? `${days}d ${hours}h` : `${hours}h`;
	}

	$effect(() => {
		const id = env.id;
		let active = true;
		loading = true;
		failed = false;
		host = null;
		diskBytes = null;
		loadHost(id).then((r) => {
			if (!active) return; // the card closed / switched env before the fetch resolved
			host = r.host;
			diskBytes = r.disk;
			failed = r.failed;
			loading = false;
		});
		return () => { active = false; };
	});
</script>

<div class="space-y-2 text-xs">
	<div class="flex items-center gap-2 font-medium text-foreground">
		<EnvironmentIcon icon={env.icon || 'globe'} envId={env.id} class="w-4 h-4 shrink-0" />
		<span class="truncate">{env.name}</span>
	</div>

	{#if loading}
		<div class="flex items-center gap-2 text-muted-foreground py-1">
			<Loader2 class="w-3.5 h-3.5 animate-spin" />
			<span>{m.hostinfo_details_loading()}</span>
		</div>
	{:else if failed || !host}
		<div class="text-muted-foreground py-1">{m.hostinfo_details_unavailable()}</div>
	{:else}
		<div class="h-px bg-border"></div>
		<div class="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1.5 text-muted-foreground">
			{#if hostLabel}
				<Server class="w-3.5 h-3.5 mt-0.5 shrink-0" />
				<span class="text-foreground break-all">{hostLabel}</span>
			{/if}

			{#if isMeaningful(host.platform)}
				<Monitor class="w-3.5 h-3.5 mt-0.5 shrink-0" />
				<span class="text-foreground">{host.platform} {host.arch}</span>
			{/if}

			{#if isMeaningful(host.dockerVersion)}
				<Box class="w-3.5 h-3.5 mt-0.5 shrink-0" />
				<span class="text-foreground">Docker {host.dockerVersion}</span>
			{/if}

			<div class="mt-0.5">
				{#if host.environment?.connectionType === 'hawser-standard'}
					<Route class="w-3.5 h-3.5 shrink-0" />
				{:else if host.environment?.connectionType === 'hawser-edge'}
					<UndoDot class="w-3.5 h-3.5 shrink-0" />
				{:else}
					<Icon iconNode={whale} class="w-3.5 h-3.5 shrink-0" />
				{/if}
			</div>
			<span class="text-foreground">
				{#if host.environment?.connectionType === 'hawser-standard'}
					Hawser (standard){host.environment.hawserVersion ? ` ${host.environment.hawserVersion}` : ''}
				{:else if host.environment?.connectionType === 'hawser-edge'}
					Hawser (edge){host.environment.hawserVersion ? ` ${host.environment.hawserVersion}` : ''}
				{:else}
					Socket
				{/if}
			</span>

			{#if host.cpus > 0}
				<Cpu class="w-3.5 h-3.5 mt-0.5 shrink-0" />
				<span class="text-foreground">{m.hostinfo_cpu_cores({ count: host.cpus })}</span>
			{/if}

			{#if host.totalMemory > 0}
				<MemoryStick class="w-3.5 h-3.5 mt-0.5 shrink-0" />
				<span class="text-foreground">{formatBytes(host.totalMemory)} RAM</span>
			{/if}

			{#if diskBytes !== null}
				<HardDrive class="w-3.5 h-3.5 mt-0.5 shrink-0" />
				<span class="text-foreground">{formatBytes(diskBytes)}</span>
			{/if}

			{#if host.uptime > 0}
				<Clock class="w-3.5 h-3.5 mt-0.5 shrink-0" />
				<span class="text-foreground">{formatUptime(host.uptime)}</span>
			{/if}
		</div>
	{/if}
</div>
