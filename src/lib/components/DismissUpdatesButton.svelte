<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { CircleArrowUp, Clock, Tag, Pin } from 'lucide-svelte';
	import { scale } from 'svelte/transition';
	import { backOut } from 'svelte/easing';
	import { m } from '$lib/paraglide/messages.js';

	interface Props {
		/** Whether any update indicator is present (digest, newer-version, or failed check).
		 *  The chip owns this condition so its transition stays local: a global one would
		 *  hold the whole page on screen while it plays out on navigation. */
		show: boolean;
		/** Keeps the chip's space but hides it, e.g. while a check is running. */
		hidden?: boolean;
		/** Number of items with a digest update - shows the up-arrow icon + count. */
		digestCount: number;
		/** Number of items with a newer-version tag - shows the tag icon + count. */
		newerVersionCount: number;
		/** Number of items whose update is held by the minimum image age. Muted, not
		 *  amber: there is nothing to act on until the image is old enough. */
		coolingDownCount?: number;
		/** Number of items whose pinned digest moved - shows the pin icon + count. Amber:
		 *  a newer image exists, but applying it is an edit to the compose file. */
		pinnedCount?: number;
		onDismiss: () => void;
	}

	let { show, hidden = false, digestCount, newerVersionCount, coolingDownCount = 0, pinnedCount = 0, onDismiss }: Props = $props();
</script>

{#if show}
	<div transition:scale={{ duration: 220, start: 0.85, opacity: 0, easing: backOut }} class="flex {hidden ? 'invisible' : ''}">
	<Button
		size="sm"
		variant="outline"
		onclick={onDismiss}
		class="gap-1.5 border-amber-500/40 text-amber-600 hover:bg-amber-500/10 hover:border-amber-500"
		title={m.updates_dismiss_all_title()}
	>
		{#if digestCount > 0}
			<span class="flex items-center gap-0.5">
				<CircleArrowUp class="w-3.5 h-3.5" />
				<span class="text-xs font-medium tabular-nums">{digestCount}</span>
			</span>
		{/if}
		{#if newerVersionCount > 0}
			<span class="flex items-center gap-0.5">
				<Tag class="w-2.5 h-2.5" />
				<span class="text-xs font-medium tabular-nums">{newerVersionCount}</span>
			</span>
		{/if}
		{#if coolingDownCount > 0}
			<span class="flex items-center gap-0.5" title={m.updates_cooling_down_title({ count: coolingDownCount })}>
				<Clock class="w-3 h-3" />
				<span class="text-xs font-medium tabular-nums">{coolingDownCount}</span>
			</span>
		{/if}
		{#if pinnedCount > 0}
			<span class="flex items-center gap-0.5" title={m.containers_list_pinned_digest_heading()}>
				<Pin class="w-3 h-3" />
				<span class="text-xs font-medium tabular-nums">{pinnedCount}</span>
			</span>
		{/if}
		{#if digestCount === 0 && newerVersionCount === 0 && coolingDownCount === 0 && pinnedCount === 0}
			<!-- only failed checks remain - fall back to the update icon -->
			<CircleArrowUp class="w-3.5 h-3.5" />
		{/if}
		<span class="text-base leading-none opacity-50">×</span>
	</Button>
	</div>
{/if}
