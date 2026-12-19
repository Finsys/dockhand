<script lang="ts">
	import { onMount } from 'svelte';
	import { Badge } from '$lib/components/ui/badge';
	import {
		Package, Download, Play, Copy,
		Star, BadgeCheck, ShieldCheck, Loader2, Tag, Lock, ExternalLink
	} from 'lucide-svelte';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import { m } from '$lib/paraglide/messages.js';
	import { DataGrid } from '$lib/components/data-grid';
	import DhiCveBar from './DhiCveBar.svelte';
	import { getCachedCatalog, setCachedCatalog } from './dhi-catalog-cache';
	import * as Select from '$lib/components/ui/select';
	import { filterTags, type TagFilter } from '$lib/utils/dhi-tag-variants';
	import type { DhiCatalogImage } from '$lib/utils/dhi-catalog-core';

	interface Included {
		cves: { critical: number; high: number; medium: number; low: number; unknown: number; total: number };
		vex: { affected: number; fixed: number; notAffected: number; underInvestigation: number };
		sbom: { cyclonedx: boolean; spdx: boolean };
		slsaLevel: number;
		scans: { secrets: boolean; virus: boolean };
		changelog: boolean;
		sources: boolean;
	}

	interface Props {
		registryId: number;
		hasCredentials: boolean;
		/** Open the shared pull modal for a dhi.io image (bare repo + tag). */
		onPull: (image: string, tag: string) => void;
		onRun: (image: string, tag: string) => void;
		onCopy?: (image: string, tag: string) => void;
		canCopy?: boolean;
		// Filter state is bindable so the page can render the filter bar on the dropdown row.
		filter?: string;
		/** Selected compliance/tier facets: any of 'fips' | 'stig' | 'els'. */
		facets?: string[];
		category?: string;
		total?: number;
		loading?: boolean;
	}
	let {
		registryId, hasCredentials, onPull, onRun, onCopy, canCopy = false,
		filter = $bindable(''), facets = [], category = $bindable(''), total = $bindable(0), loading = $bindable(false),
	}: Props = $props();

	let images = $state<DhiCatalogImage[]>([]);
	let errorMessage = $state('');

	let expandedKeys = $state<Set<unknown>>(new Set());
	// per-repo tag list (loaded on expand, reusing the shared registry tags endpoint)
	let tagsByRepo = $state<Record<string, { loading: boolean; error?: string; tags: string[] }>>({});
	// per "repo\u0000tag" What's included summary
	let included = $state<Record<string, { loading: boolean; error?: string; data?: Included }>>({});
	let selectedTag = $state<Record<string, string>>({});
	// per-repo tag filter (OS / compliance / version), applied client-side to the tag list
	let tagFilters = $state<Record<string, TagFilter>>({});
	const tagFilterFor = (repo: string): TagFilter => tagFilters[repo] ?? { os: '', compliance: '', version: '' };
	function setTagFilter(repo: string, patch: Partial<TagFilter>) {
		tagFilters = { ...tagFilters, [repo]: { ...tagFilterFor(repo), ...patch } };
	}

	const incKey = (repo: string, tag: string) => `${repo}\u0000${tag}`;

	let debounce: ReturnType<typeof setTimeout> | undefined;
	const SIZE = 100;
	// Hub returns ~10 per request regardless of size, so "load more" keeps fetching by offset.
	let loadingMore = $state(false);

	// True while no server-side filter is active (the plain full browse list, which we cache).
	const isUnfiltered = $derived(!filter.trim() && !category);

	async function load(query: string, cat: string, from: number, append: boolean) {
		if (append) loadingMore = true;
		else loading = true;
		errorMessage = '';
		try {
			const params = new URLSearchParams({ registry: String(registryId), from: String(from), size: String(SIZE) });
			if (query.trim()) params.set('query', query.trim());
			if (cat) params.set('category', cat);
			const res = await fetch(`/api/registry/dhi/catalog?${params}`);
			if (!res.ok) {
				const d = await res.json().catch(() => ({}));
				errorMessage = d.error || `Failed to load catalog (${res.status})`;
				if (!append) images = [];
				return;
			}
			const page = await res.json();
			const results = page.results ?? [];
			images = append ? [...images, ...results] : results;
			total = page.total ?? images.length;
			// Cache only the unfiltered browse list (the full catalog), so returning to the
			// view restores it without re-fetching.
			if (!query.trim() && !cat) setCachedCatalog(registryId, images, total);
		} catch {
			errorMessage = 'Could not load the Docker Hardened Images catalog';
			if (!append) images = [];
		} finally {
			loading = false;
			loadingMore = false;
		}
	}

	// Fetch one catalog page without touching component state (used by the parallel sweep).
	// Returns the normalized results, or null on any error so the sweep can stop.
	async function fetchPage(query: string, cat: string, from: number): Promise<DhiCatalogImage[] | null> {
		try {
			const params = new URLSearchParams({ registry: String(registryId), from: String(from), size: String(SIZE) });
			if (query.trim()) params.set('query', query.trim());
			if (cat) params.set('category', cat);
			const res = await fetch(`/api/registry/dhi/catalog?${params}`);
			if (!res.ok) return null;
			return (await res.json()).results ?? [];
		} catch {
			return null;
		}
	}

	// After the first page, fetch the remaining pages in parallel BATCHES (DataGrid
	// virtualizes rows, so the full ~915 is fine). A token cancels an in-flight sweep on a
	// query/category change. The sweep stops on an error or when a batch makes no progress,
	// so a transient upstream failure or an over-reported total can never spin forever.
	const BATCH = 4;
	let loadToken = 0;
	async function loadAll(query: string, cat: string) {
		const myToken = ++loadToken;
		let next = images.length;
		while (next < total && loadToken === myToken) {
			const offsets: number[] = [];
			for (let i = 0; i < BATCH && next + i * SIZE < total; i++) offsets.push(next + i * SIZE);
			loadingMore = true;
			const pages = await Promise.all(offsets.map((from) => fetchPage(query, cat, from)));
			if (loadToken !== myToken) return; // a newer sweep took over
			const fresh = pages.filter((p): p is DhiCatalogImage[] => p !== null).flat();
			if (fresh.length === 0) break; // error or no more usable rows: stop, don't spin
			images = [...images, ...fresh];
			if (!query.trim() && !cat) setCachedCatalog(registryId, images, total);
			next = images.length;
		}
		loadingMore = false;
	}

	// Load the first page then sweep the rest in the background.
	async function loadFull(query: string, cat: string) {
		await load(query, cat, 0, false);
		if (!errorMessage) await loadAll(query, cat);
	}

	// Restore the cached full list on mount so returning to the view does not re-fetch.
	let restoredFromCache = false;
	onMount(() => {
		const cached = getCachedCatalog(registryId);
		if (cached) {
			images = cached.images;
			total = cached.total;
			restoredFromCache = cached.images.length >= cached.total; // only skip when complete
		}
	});

	// Reload (debounced) when the query or category changes. On the first run, skip the
	// fetch if the cache already restored the complete unfiltered list.
	let firstRun = true;
	$effect(() => {
		const q = filter;
		const cat = category;
		if (firstRun) {
			firstRun = false;
			if (restoredFromCache && !q.trim() && !cat) return; // cache covers this
		}
		clearTimeout(debounce);
		debounce = setTimeout(() => loadFull(q, cat), 300);
	});

	// facet filtering (client-side on the loaded page) + sorting for the DataGrid.
	let sortState = $state<{ field: string; direction: 'asc' | 'desc' } | null>(null);
	const filtered = $derived(
		images.filter(
			(img) =>
				(!facets.includes('fips') || img.facets.fips) &&
				(!facets.includes('stig') || img.facets.stig) &&
				(!facets.includes('els') || img.facets.enterprise)
		)
	);
	const shown = $derived.by(() => {
		const rows = [...filtered];
		const s = sortState;
		if (!s) return rows;
		const dir = s.direction === 'asc' ? 1 : -1;
		rows.sort((a, b) => {
			let av: number | string, bv: number | string;
			switch (s.field) {
				case 'name': av = a.name.toLowerCase(); bv = b.name.toLowerCase(); break;
				case 'pulls': av = a.rawPullCount; bv = b.rawPullCount; break;
				case 'fips': av = a.facets.fips ? 1 : 0; bv = b.facets.fips ? 1 : 0; break;
				case 'stig': av = a.facets.stig ? 1 : 0; bv = b.facets.stig ? 1 : 0; break;
				case 'els': av = a.facets.enterprise ? 1 : 0; bv = b.facets.enterprise ? 1 : 0; break;
				default: return 0;
			}
			return av < bv ? -dir : av > bv ? dir : 0;
		});
		return rows;
	});

	function onExpandChange(key: unknown, isExpanded: boolean) {
		const repo = String(key);
		if (isExpanded && hasCredentials && !tagsByRepo[repo]) loadTags(repo);
	}

	async function loadTags(repo: string) {
		tagsByRepo = { ...tagsByRepo, [repo]: { loading: true, tags: [] } };
		try {
			const params = new URLSearchParams({ image: repo, registry: String(registryId), pageSize: '100' });
			const res = await fetch(`/api/registry/tags?${params}`);
			if (!res.ok) {
				const d = await res.json().catch(() => ({}));
				tagsByRepo = { ...tagsByRepo, [repo]: { loading: false, error: d.error || `Failed (${res.status})`, tags: [] } };
				return;
			}
			const d = await res.json();
			const tags: string[] = (d.tags ?? []).map((t: { name: string }) => t.name);
			tagsByRepo = { ...tagsByRepo, [repo]: { loading: false, tags } };
			// auto-select + load attestations for the first tag (usually the major version)
			if (tags.length > 0) selectTag(repo, tags[0]);
		} catch {
			tagsByRepo = { ...tagsByRepo, [repo]: { loading: false, error: 'fetch failed', tags: [] } };
		}
	}

	function selectTag(repo: string, tag: string) {
		selectedTag = { ...selectedTag, [repo]: tag };
		if (hasCredentials && !included[incKey(repo, tag)]) loadIncluded(repo, tag);
	}

	async function loadIncluded(repo: string, tag: string) {
		const key = incKey(repo, tag);
		included = { ...included, [key]: { loading: true } };
		try {
			const params = new URLSearchParams({ registry: String(registryId), repo, tag });
			const res = await fetch(`/api/registry/dhi/included?${params}`);
			if (!res.ok) {
				const d = await res.json().catch(() => ({}));
				included = { ...included, [key]: { loading: false, error: d.error || `(${res.status})` } };
				return;
			}
			included = { ...included, [key]: { loading: false, data: await res.json() } };
		} catch {
			included = { ...included, [key]: { loading: false, error: 'fetch failed' } };
		}
	}
</script>

{#if errorMessage}
	<p class="text-red-600 dark:text-red-400 text-sm">{errorMessage}</p>
{:else}
	<div class="flex-1 min-h-0 flex flex-col">
		<DataGrid
			data={shown}
			keyField="repo"
			gridId="dhiCatalog"
			{loading}
			expandable
			bind:expandedKeys
			{onExpandChange}
			{sortState}
			onSortChange={(s) => (sortState = s)}
			wrapperClass="border rounded-lg"
			class="border-none"
		>
			{#snippet cell(column, img)}
				{#if column.id === 'image'}
					<div class="flex items-center gap-2 min-w-0">
						{#if img.logoUrl}
							<img src={img.logoUrl} alt="" class="w-5 h-5 rounded object-contain shrink-0" loading="lazy" />
						{:else}
							<Package class="w-5 h-5 text-muted-foreground shrink-0" />
						{/if}
						<ShieldCheck class="w-3.5 h-3.5 text-emerald-500 shrink-0" />
						<code class="text-xs font-medium truncate">{img.repo}</code>
					</div>
				{:else if column.id === 'description'}
					<span class="text-xs text-muted-foreground line-clamp-1" title={img.description}>{img.description}</span>
				{:else if column.id === 'fips'}
					{#if img.facets.fips}<Tooltip.Root><Tooltip.Trigger><Badge variant="outline" class="text-2xs px-1 py-0 border-emerald-500/50 text-emerald-600 dark:text-emerald-400">FIPS</Badge></Tooltip.Trigger><Tooltip.Content>{m.dhi_facet_fips_desc()}</Tooltip.Content></Tooltip.Root>{:else}<span class="text-muted-foreground/40 text-xs">-</span>{/if}
				{:else if column.id === 'stig'}
					{#if img.facets.stig}<Tooltip.Root><Tooltip.Trigger><Badge variant="outline" class="text-2xs px-1 py-0 border-emerald-500/50 text-emerald-600 dark:text-emerald-400">STIG</Badge></Tooltip.Trigger><Tooltip.Content>{m.dhi_facet_stig_desc()}</Tooltip.Content></Tooltip.Root>{:else}<span class="text-muted-foreground/40 text-xs">-</span>{/if}
				{:else if column.id === 'els'}
					{#if img.facets.enterprise}<Tooltip.Root><Tooltip.Trigger><Badge variant="outline" class="text-2xs px-1 py-0 border-indigo-500/50 text-indigo-600 dark:text-indigo-400">ELS</Badge></Tooltip.Trigger><Tooltip.Content>{m.dhi_facet_enterprise_desc()}</Tooltip.Content></Tooltip.Root>{:else}<span class="text-muted-foreground/40 text-xs">-</span>{/if}
				{:else if column.id === 'pulls'}
					<span class="inline-flex items-center gap-1 text-xs text-muted-foreground"><Star class="w-3 h-3 text-yellow-500" />{img.pullCount || '-'}</span>
				{/if}
			{/snippet}

			{#snippet expandedRow(img)}
				{@const repoTags = tagsByRepo[img.repo]}
				{@const curTag = selectedTag[img.repo] ?? ''}
				{@const inc = curTag ? included[incKey(img.repo, curTag)] : undefined}
				<div class="p-4 pl-12 bg-background isolate sticky left-0 max-w-[calc(100vw-18rem)]">
					{@render dhiExpanded(img, repoTags, curTag, inc)}
				</div>
			{/snippet}

			{#snippet emptyState()}
				<div class="py-6 text-center text-sm text-muted-foreground">{m.registry_no_images_in_registry()}</div>
			{/snippet}
		</DataGrid>
		{#if loadingMore && isUnfiltered}
			<!-- Background sweep of the remaining pages. -->
			<div class="flex items-center justify-center py-2 text-xs text-muted-foreground border-t">
				<Loader2 class="w-3.5 h-3.5 animate-spin mr-2" />
				{m.dhi_catalog_loading_more({ shown: images.length, total })}
			</div>
		{/if}
	</div>
{/if}

{#snippet dhiExpanded(img: DhiCatalogImage, repoTags: { loading: boolean; error?: string; tags: string[] } | undefined, curTag: string, inc: { loading: boolean; error?: string; data?: Included } | undefined)}
	<div class="flex items-stretch gap-4 {hasCredentials ? 'h-96' : ''}">
		<!-- Tag list: filters on top (fixed), the scrollable list fills the rest. With credentials
		     the row has a fixed height so the tag list and the panel are equal and neither overflows. -->
		<div class="{hasCredentials ? 'w-96 shrink-0' : 'flex-1'} flex flex-col gap-1.5 min-h-0">
			{#if !hasCredentials}
				<div class="flex items-center gap-1.5 text-xs text-muted-foreground"><Lock class="w-3 h-3 shrink-0" />{m.dhi_catalog_tags_need_auth()}</div>
				<p class="text-xs text-muted-foreground">{m.dhi_catalog_auth_hint()}</p>
			{:else if repoTags?.loading}
				<div class="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 class="w-3.5 h-3.5 animate-spin" />{m.registry_loading_tags()}</div>
			{:else if repoTags?.error}
				<p class="text-xs text-muted-foreground">{repoTags.error}</p>
			{:else if repoTags?.tags.length}
				{@const tf = tagFilterFor(img.repo)}
				{@const visibleTags = filterTags(repoTags.tags, tf)}
				<div class="flex items-center gap-1.5 shrink-0">
					<Select.Root type="single" value={tf.os} onValueChange={(v) => setTagFilter(img.repo, { os: (v ?? '') as TagFilter['os'] })}>
						<Select.Trigger class="h-7 flex-1 text-2xs"><span class="truncate">{tf.os ? (tf.os === 'alpine' ? 'Alpine' : 'Debian') : m.dhi_tagfilter_os()}</span></Select.Trigger>
						<Select.Content>
							<Select.Item value="" label={m.dhi_tagfilter_os_all()}>{m.dhi_tagfilter_os_all()}</Select.Item>
							<Select.Item value="alpine" label="Alpine">Alpine</Select.Item>
							<Select.Item value="debian" label="Debian">Debian</Select.Item>
						</Select.Content>
					</Select.Root>
					<Select.Root type="single" value={tf.compliance} onValueChange={(v) => setTagFilter(img.repo, { compliance: (v ?? '') as TagFilter['compliance'] })}>
						<Select.Trigger class="h-7 flex-1 text-2xs"><span class="truncate">{tf.compliance ? tf.compliance.toUpperCase() : m.dhi_tagfilter_compliance()}</span></Select.Trigger>
						<Select.Content>
							<Select.Item value="" label={m.dhi_tagfilter_compliance_all()}>{m.dhi_tagfilter_compliance_all()}</Select.Item>
							<Select.Item value="fips" label="FIPS">FIPS</Select.Item>
							<Select.Item value="stig" label="STIG">STIG</Select.Item>
						</Select.Content>
					</Select.Root>
					<Select.Root type="single" value={tf.version} onValueChange={(v) => setTagFilter(img.repo, { version: (v ?? '') as TagFilter['version'] })}>
						<Select.Trigger class="h-7 flex-1 text-2xs"><span class="truncate">{tf.version === 'ent' ? 'ELS' : m.dhi_tagfilter_version()}</span></Select.Trigger>
						<Select.Content>
							<Select.Item value="" label={m.dhi_tagfilter_version_all()}>{m.dhi_tagfilter_version_all()}</Select.Item>
							<Select.Item value="ent" label="ELS">{m.dhi_tagfilter_version_els()}</Select.Item>
						</Select.Content>
					</Select.Root>
				</div>
				{#if visibleTags.length === 0}
					<p class="text-xs text-muted-foreground px-2 py-1">{m.dhi_tagfilter_none()}</p>
				{:else}
					<div class="flex-1 min-h-0 overflow-y-auto overscroll-contain rounded border divide-y bg-background">
						{#each visibleTags as tag (tag)}
							<div class="flex items-center justify-between gap-2 px-2 py-1 text-xs {curTag === tag ? 'bg-muted' : 'hover:bg-muted/50'}">
								<button type="button" class="inline-flex items-center gap-1.5 flex-1 min-w-0 text-left" onclick={() => selectTag(img.repo, tag)}>
									<Tag class="w-3 h-3 text-muted-foreground shrink-0" />
									<code class="font-medium truncate">{tag}</code>
								</button>
								<div class="flex items-center gap-0.5 shrink-0">
									<button onclick={() => onPull(img.repo, tag)} title={m.registry_pull()} class="p-1 rounded hover:bg-background transition-colors"><Download class="w-3 h-3 text-muted-foreground" /></button>
									<button onclick={() => onRun(img.repo, tag)} title={m.registry_run_container_title()} class="p-1 rounded hover:bg-background transition-colors"><Play class="w-3 h-3 text-muted-foreground" /></button>
									{#if canCopy && onCopy}
										<button onclick={() => onCopy?.(img.repo, tag)} title={m.registry_copy_to_other_title()} class="p-1 rounded hover:bg-background transition-colors"><Copy class="w-3 h-3 text-muted-foreground" /></button>
									{/if}
								</div>
							</div>
						{/each}
					</div>
				{/if}
			{/if}
		</div>

		<!-- What's included (for the selected tag), only with credentials. Header always shown;
		     body is data, skeleton while loading, or an error line. flex-col + h-full so the
		     panel fills the row height and matches the tag list. -->
		{#if hasCredentials}
		<div class="flex-1 min-w-64 max-w-xl flex flex-col min-h-0">
			{#if !repoTags || repoTags.loading}
				<!-- The panel only appears once the tag list is loaded; keep the space reserved. -->
				<div class="flex-1"></div>
			{:else}
				{@const d = inc?.data}
				{@const isLoading = inc?.loading || (!inc && !!repoTags?.tags.length)}
				<div class="rounded-lg border divide-y text-xs bg-background flex-1 overflow-auto">
					<p class="px-3 py-1.5 font-medium text-sm">{m.dhi_included_title()}</p>
					{#if inc?.error}
						<p class="px-3 py-2 text-muted-foreground">{inc.error}</p>
					{:else if isLoading}
						<div class="relative">
							{#each Array(8) as _}
								<div class="flex items-center justify-between px-3 py-1.5 border-b last:border-b-0">
									<div class="h-3 w-24 rounded bg-muted animate-pulse"></div>
									<div class="h-3 w-16 rounded bg-muted animate-pulse"></div>
								</div>
							{/each}
							<div class="absolute inset-0 flex items-center justify-center">
								<span class="inline-flex items-center gap-2 text-xs text-muted-foreground bg-popover/80 px-3 py-1 rounded"><Loader2 class="w-3.5 h-3.5 animate-spin" />{m.dhi_included_loading()}</span>
							</div>
						</div>
					{:else if d}
						<div class="flex items-center justify-between px-3 py-1.5"><span class="text-muted-foreground uppercase tracking-wide text-2xs">{m.dhi_included_slsa()}</span>{#if d.slsaLevel > 0}<span class="text-emerald-600 dark:text-emerald-400 font-medium">{m.dhi_included_slsa_level({ level: d.slsaLevel })}</span>{:else}<span class="text-muted-foreground">-</span>{/if}</div>
						<div class="flex items-center justify-between px-3 py-1.5"><span class="text-muted-foreground uppercase tracking-wide text-2xs">{m.dhi_included_sbom()}</span><span class="font-medium">{[d.sbom.cyclonedx ? 'CycloneDX' : '', d.sbom.spdx ? 'SPDX' : ''].filter(Boolean).join(' + ') || '-'}</span></div>
						<div class="flex items-center justify-between px-3 py-1.5"><span class="text-muted-foreground uppercase tracking-wide text-2xs">{m.dhi_included_vex()}</span><BadgeCheck class="w-4 h-4 text-emerald-500" /></div>
						<div class="flex items-center justify-between px-3 py-1.5"><span class="text-muted-foreground uppercase tracking-wide text-2xs">{m.dhi_included_sources()}</span>{#if d.sources}<span class="text-emerald-600 dark:text-emerald-400 font-medium">{m.dhi_included_available()}</span>{:else}<span class="text-muted-foreground">-</span>{/if}</div>
						<div class="flex items-center justify-between px-3 py-1.5"><span class="text-muted-foreground uppercase tracking-wide text-2xs">{m.dhi_included_cves()}</span><DhiCveBar cves={d.cves} /></div>
						<div class="flex items-center justify-between px-3 py-1.5"><span class="text-muted-foreground uppercase tracking-wide text-2xs">{m.dhi_included_changelog()}</span>{#if d.changelog}<BadgeCheck class="w-4 h-4 text-emerald-500" />{:else}<span class="text-muted-foreground">-</span>{/if}</div>
						<div class="flex items-center justify-between px-3 py-1.5"><span class="text-muted-foreground uppercase tracking-wide text-2xs">{m.dhi_included_secrets_scan()}</span>{#if d.scans.secrets}<BadgeCheck class="w-4 h-4 text-emerald-500" />{:else}<span class="text-muted-foreground">-</span>{/if}</div>
						<div class="flex items-center justify-between px-3 py-1.5"><span class="text-muted-foreground uppercase tracking-wide text-2xs">{m.dhi_included_virus_scan()}</span>{#if d.scans.virus}<BadgeCheck class="w-4 h-4 text-emerald-500" />{:else}<span class="text-muted-foreground">-</span>{/if}</div>
						<a href="https://dhi.io/catalog/{img.repo}" target="_blank" rel="noopener noreferrer" class="flex items-center gap-1.5 px-3 py-1.5 text-blue-600 dark:text-blue-400 hover:underline">
							<ExternalLink class="w-3.5 h-3.5" />
							{m.dhi_included_view_on_dhi()}
						</a>
					{/if}
				</div>
			{/if}
		</div>
		{/if}
	</div>
{/snippet}
