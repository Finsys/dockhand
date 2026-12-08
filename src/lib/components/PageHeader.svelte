<script lang="ts">
	import { themeStore, type FontSize } from '$lib/stores/theme';
	import { liveStatus } from '$lib/stores/live-status';
	import { page } from '$app/stores';
	import { m } from '$lib/paraglide/messages.js';
	import { Badge } from '$lib/components/ui/badge';
	import { Wifi } from 'lucide-svelte';
	import type { IconComponent } from '$lib/types';
	import { isEnvIndependentRoute } from '$lib/utils/header-routes';
	import { headerCount } from '$lib/utils/header-count';
	import { pageTitle } from '$lib/stores/page-title';
	import { onDestroy } from 'svelte';

	interface Props {
		icon: IconComponent;
		title: string;
		count?: number | string;
		total?: number;
		showConnection?: boolean;
		class?: string;
		iconClass?: string;
		countClass?: string;
		children?: import('svelte').Snippet;
	}

	let {
		icon: Icon,
		title,
		count,
		total,
		showConnection = true,
		class: className = '',
		iconClass = '',
		countClass = 'min-w-12',
		children
	}: Props = $props();

	// On env-independent views the top header bar has no env picker, so the title moves up
	// there: publish it (and the slot actions) to the store and drop this component's own
	// row entirely. On env-dependent views nothing changes.
	const titleInHeader = $derived(isEnvIndependentRoute($page.url.pathname));
	$effect(() => {
		if (titleInHeader) pageTitle.set({ icon: Icon, title, count, total, iconClass, actions: children });
		else pageTitle.set(null);
	});
	onDestroy(() => pageTitle.set(null));

	// Font size scaling for page header
	const fontSize = $derived<FontSize>($themeStore.fontSize);

	// Page header text size - shifted smaller (normal = what was small)
	const headerTextClass = $derived(() => {
		switch (fontSize) {
			case 'small': return 'text-lg';
			case 'normal': return 'text-xl';
			case 'medium': return 'text-2xl';
			case 'large': return 'text-2xl';
			case 'xlarge': return 'text-3xl';
			default: return 'text-xl';
		}
	});

	// Page header icon size - shifted smaller (normal = what was small)
	const headerIconClass = $derived(() => {
		switch (fontSize) {
			case 'small': return 'w-4 h-4';
			case 'normal': return 'w-5 h-5';
			case 'medium': return 'w-6 h-6';
			case 'large': return 'w-6 h-6';
			case 'xlarge': return 'w-7 h-7';
			default: return 'w-5 h-5';
		}
	});

	// Format count display. With a total, show "shown / total" via the shared localized
	// message - but only when they differ, so an unfiltered list shows just the total.
	// `count` may be a range string ("1-50"), which always differs from the total.
	const countDisplay = $derived(() => {
		const countStr = count === undefined ? undefined : typeof count === 'number' ? count.toLocaleString() : count;
		const hc = headerCount(countStr, total?.toLocaleString());
		if (hc === null) return null;
		return hc.kind === 'ratio' ? m.pageheader_count_of({ count: hc.count, total: hc.total }) : hc.text;
	});
</script>

{#if !titleInHeader}
	<div class="flex items-center gap-3 {className}">
		<Icon class="{headerIconClass()} {iconClass}" />
		<h1 class="{headerTextClass()} font-bold">{title}</h1>
		{#if countDisplay()}
			<Badge variant="secondary" class="text-xs tabular-nums {countClass} justify-center">
				{countDisplay()}
			</Badge>
		{/if}
		{#if showConnection && $liveStatus !== 'idle'}
			<span title={$liveStatus === 'live' ? m.pageheader_live_active() : m.pageheader_live_connecting()}>
				<Wifi class="w-3.5 h-3.5 {$liveStatus === 'live' ? 'text-emerald-500' : 'text-muted-foreground'}" />
			</span>
		{/if}
		{@render children?.()}
	</div>
{/if}
