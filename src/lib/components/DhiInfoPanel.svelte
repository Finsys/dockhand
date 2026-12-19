<script lang="ts">
	import { ShieldCheck, ShieldAlert, ShieldX, ExternalLink } from 'lucide-svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { m } from '$lib/paraglide/messages.js';
	import { formatCalendarDate } from '$lib/stores/settings';
	import type { DhiInfo } from '$lib/utils/dhi-core';

	interface Props {
		info: DhiInfo;
	}
	let { info }: Props = $props();

	const header = $derived(
		info.status === 'end_of_life'
			? { icon: ShieldX, color: 'text-red-500' }
			: info.status === 'ending_soon'
				? { icon: ShieldAlert, color: 'text-amber-500' }
				: { icon: ShieldCheck, color: 'text-emerald-500' }
	);
	const HeaderIcon = $derived(header.icon);

	// The eol/release labels are bare calendar dates - format them without a timezone so the
	// shown day never shifts.
	const eol = $derived(formatCalendarDate(info.endOfLifeDate));
	const released = $derived(formatCalendarDate(info.releaseDate));
	// The url comes from an image label the image author controls; only render an http(s)
	// link so a crafted javascript:/data: label cannot become a clickable target.
	const safeUrl = $derived(/^https?:\/\//i.test(info.url) ? info.url : '');
	// "no shell" (label present, empty) reads differently from an unknown shell (absent).
	const shellText = $derived(info.shell ? info.shell : info.hasShellLabel ? m.dhi_none() : '');
	const pkgText = $derived(info.packageManager ? info.packageManager : info.hasPackageManagerLabel ? m.dhi_none() : '');
</script>

{#snippet row(label: string, value: string)}
	{#if value}
		<div class="flex gap-2 text-xs">
			<span class="text-muted-foreground w-28 shrink-0">{label}</span>
			<span class="font-medium">{value}</span>
		</div>
	{/if}
{/snippet}

<div class="rounded-lg border bg-muted/30 p-3 space-y-2">
	<div class="flex items-center gap-2">
		<HeaderIcon class="w-4 h-4 shrink-0 {header.color}" />
		<span class="font-medium text-sm">{m.dhi_label()}</span>
	</div>

	{#if info.title || info.name}
		<p class="text-xs">
			<code class="rounded bg-muted px-1 py-0.5 font-mono">{info.name}{info.version ? `:${info.version}` : ''}</code>
			{#if info.title}<span class="text-muted-foreground ml-1">{info.title}</span>{/if}
		</p>
	{/if}

	<div class="grid gap-1 pt-1">
		{@render row(m.dhi_field_support_ends(), eol)}
		{@render row(m.dhi_field_released(), released)}
		{@render row(m.dhi_field_distro(), info.distro)}
		{@render row(m.dhi_field_variant(), info.variant)}
		{@render row(m.dhi_field_flavor(), info.flavor)}
		{@render row(m.dhi_field_shell(), shellText)}
		{@render row(m.dhi_field_package_manager(), pkgText)}
		{@render row(m.dhi_field_definition(), info.definition)}
	</div>

	{#if info.entitlement}
		<div class="flex items-center gap-1.5 pt-1">
			<span class="text-muted-foreground text-xs w-28 shrink-0">{m.dhi_field_entitlement()}</span>
			<Badge
				variant="outline"
				class="text-2xs px-1.5 py-0 {info.entitlement.toLowerCase() === 'public'
					? 'border-emerald-500/50 text-emerald-600 dark:text-emerald-400'
					: 'border-indigo-500/50 text-indigo-600 dark:text-indigo-400'}"
			>
				{info.entitlement}
			</Badge>
		</div>
	{/if}

	{#if info.compliance.length > 0}
		<div class="flex items-center gap-1.5 flex-wrap pt-1">
			<span class="text-muted-foreground text-xs w-28 shrink-0">{m.dhi_field_compliance()}</span>
			{#each info.compliance as tag}
				<Badge variant="outline" class="text-2xs px-1.5 py-0">{tag}</Badge>
			{/each}
		</div>
	{/if}

	{#if safeUrl}
		<a
			href={safeUrl}
			target="_blank"
			rel="noopener noreferrer"
			class="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline pt-1"
		>
			<ExternalLink class="w-3 h-3" />
			{m.dhi_view_on_docker()}
		</a>
	{/if}
</div>
