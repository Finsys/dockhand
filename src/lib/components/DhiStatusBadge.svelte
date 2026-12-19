<script lang="ts">
	import { ShieldCheck, ShieldAlert, ShieldX } from 'lucide-svelte';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import DhiInfoPanel from '$lib/components/DhiInfoPanel.svelte';
	import type { DhiInfo, DhiStatus } from '$lib/utils/dhi-core';

	interface Props {
		/** The worst DHI status across the row's tags; 'not_hardened' renders nothing. */
		status: DhiStatus;
		/** The DHI info backing the status; when present the hover shows the full metadata panel. */
		info?: DhiInfo | null;
	}

	let { status, info = null }: Props = $props();

	// not_hardened shows no badge (the row is simply not a hardened image).
	const iconColor = $derived(
		status === 'end_of_life'
			? { icon: ShieldX, color: 'text-red-500 hover:text-red-400' }
			: status === 'ending_soon'
				? { icon: ShieldAlert, color: 'text-amber-500 hover:text-amber-400' }
				: status === 'hardened'
					? { icon: ShieldCheck, color: 'text-emerald-500 hover:text-emerald-400' }
					: null
	);
</script>

{#if iconColor}
	{@const Icon = iconColor.icon}
	<Tooltip.Root>
		<Tooltip.Trigger class="shrink-0 inline-flex items-center self-center cursor-default {iconColor.color} transition-colors">
			<Icon class="w-3.5 h-3.5 shrink-0" />
		</Tooltip.Trigger>
		<Tooltip.Content side="right" align="center" collisionPadding={16} avoidCollisions={true} class="w-96 p-0 bg-popover max-h-[80vh] overflow-y-auto">
			{#if info}
				<DhiInfoPanel {info} />
			{/if}
		</Tooltip.Content>
	</Tooltip.Root>
{/if}
