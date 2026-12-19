<script lang="ts">
	import * as Tooltip from '$lib/components/ui/tooltip';
	import { m } from '$lib/paraglide/messages.js';
	import type { CveBuckets } from '$lib/server/dhi-attestations-core';

	interface Props {
		cves: CveBuckets;
	}
	let { cves }: Props = $props();

	// Severity segments left-to-right, Docker Hub order. A zero count renders as a plain
	// greyed number; a non-zero count renders as a coloured, width-proportional segment
	// (unknown is grey hatched). Colours match the app's severity scheme (red/orange/amber).
	const segments = $derived([
		{ key: 'critical', count: cves.critical, label: m.dhi_cve_critical({ count: cves.critical }), bg: 'bg-red-500 text-white', hatch: false },
		{ key: 'high', count: cves.high, label: m.dhi_cve_high({ count: cves.high }), bg: 'bg-orange-500 text-white', hatch: false },
		{ key: 'medium', count: cves.medium, label: m.dhi_cve_medium({ count: cves.medium }), bg: 'bg-amber-400 text-amber-950', hatch: false },
		{ key: 'low', count: cves.low, label: m.dhi_cve_low({ count: cves.low }), bg: 'bg-amber-200 text-amber-950', hatch: false },
		{ key: 'unknown', count: cves.unknown, label: m.dhi_cve_unknown({ count: cves.unknown }), bg: 'bg-muted text-muted-foreground', hatch: true },
	]);
</script>

<div class="inline-flex items-stretch gap-0 overflow-hidden rounded border text-xs font-medium h-6">
	{#each segments as seg (seg.key)}
		<Tooltip.Root>
			<Tooltip.Trigger
				class="inline-flex min-w-7 items-center justify-center px-2 cursor-default {seg.count > 0
					? seg.bg
					: 'bg-transparent text-muted-foreground/60'} {seg.hatch && seg.count > 0 ? 'dhi-hatch' : ''}"
				style={seg.count > 0 ? `flex: ${seg.count} 1 0%` : ''}
			>
				{seg.count}
			</Tooltip.Trigger>
			<Tooltip.Content side="top" class="text-xs">{seg.label}</Tooltip.Content>
		</Tooltip.Root>
	{/each}
</div>

<style>
	/* Diagonal hatch for the "unknown severity" segment, matching Docker Hub's look. */
	:global(.dhi-hatch) {
		background-image: repeating-linear-gradient(
			45deg,
			transparent,
			transparent 4px,
			rgba(0, 0, 0, 0.12) 4px,
			rgba(0, 0, 0, 0.12) 8px
		);
	}
</style>
