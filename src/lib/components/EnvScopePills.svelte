<script lang="ts">
	import EnvironmentIcon from '$lib/components/EnvironmentIcon.svelte';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import HostDetailsCard from '$lib/components/HostDetailsCard.svelte';
	import type { Environment } from '$lib/stores/environment';

	// The selected environments to show as pills, already in display order. The strip fits
	// as many as its width allows and collapses the rest into a "+N" pill whose tooltip
	// lists them. Clicking anywhere on the strip calls onopen (to open the scope dropdown).
	let { envs, onopen }: { envs: Environment[]; onopen?: () => void } = $props();

	// A single shared details card follows whichever pill is hovered. One card, driven by
	// hoveredEnv, so two can never show at once however fast the mouse moves between pills
	// (per-pill popovers each with their own open/close timing overlapped on a fast sweep).
	let hoveredEnv = $state<Environment | null>(null);
	let cardX = $state(0);
	let cardY = $state(0);
	function showCard(env: Environment, pill: HTMLElement) {
		const r = pill.getBoundingClientRect();
		cardX = r.left;
		cardY = r.bottom + 6;
		hoveredEnv = env;
	}

	let stripEl = $state<HTMLElement | null>(null);
	let measureEl = $state<HTMLElement | null>(null);
	// Start by showing every pill; the first measure trims down. Seeding this to 0 would
	// render a bare "+N" with no pills for the pre-measure frame.
	let visibleCount = $state(envs.length);
	const hidden = $derived(envs.slice(visibleCount));

	// Fit as many pills as the strip's width allows. Pills are measured from a hidden
	// measuring row that always holds every pill at full size, so turning the last visible
	// pill into "+N" cannot change the measurements under us. Room is reserved for the
	// "+N" pill except when everything fits.
	$effect(() => {
		void envs.length;
		const strip = stripEl;
		if (!strip) return;
		const measure = () => {
			if (!stripEl || !measureEl) return;
			const pills = [...measureEl.querySelectorAll<HTMLElement>('[data-pill]')];
			if (pills.length === 0) { visibleCount = 0; return; }
			const avail = stripEl.clientWidth;
			const gap = 6; // gap-1.5
			const overflowReserve = 48; // room for a "+N" pill
			let used = 0;
			let fit = 0;
			for (let i = 0; i < pills.length; i++) {
				const w = pills[i].offsetWidth + (i > 0 ? gap : 0);
				// Every pill but the last must leave room for a trailing "+N" pill.
				const reserve = i < pills.length - 1 ? overflowReserve + gap : 0;
				if (used + w + reserve <= avail) { used += w; fit++; } else break;
			}
			visibleCount = Math.max(1, fit); // always show at least one pill
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(strip);
		return () => ro.disconnect();
	});
</script>

<!-- The visible strip. Clicking it opens the scope dropdown owned by the parent. -->
<div
	bind:this={stripEl}
	class="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden cursor-pointer"
	role="button"
	tabindex="0"
	onclick={() => onopen?.()}
	onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onopen?.(); } }}
>
	{#each envs.slice(0, visibleCount) as env (env.id)}
		<span
			data-pill
			role="button"
			tabindex="0"
			onmouseenter={(e) => showCard(env, e.currentTarget as HTMLElement)}
			onmouseleave={() => (hoveredEnv = null)}
			class="inline-flex items-center gap-1 rounded-full bg-muted px-2 h-6 text-xs text-foreground whitespace-nowrap shrink-0"
		>
			<EnvironmentIcon icon={env.icon || 'globe'} envId={env.id} class="w-3.5 h-3.5 shrink-0" />
			<span class="truncate max-w-[9rem]">{env.name}</span>
		</span>
	{/each}

	{#if hidden.length > 0}
		<Tooltip.Root>
			<Tooltip.Trigger>
				<span
					class="inline-flex items-center rounded-full bg-muted px-2 h-6 text-xs font-semibold text-muted-foreground whitespace-nowrap shrink-0 tabular-nums cursor-help"
				>
					+{hidden.length}
				</span>
			</Tooltip.Trigger>
			<Tooltip.Content side="bottom" class="w-auto p-2">
				<div class="flex flex-col gap-1">
					{#each hidden as env (env.id)}
						<span class="inline-flex items-center gap-1.5 text-xs whitespace-nowrap">
							<EnvironmentIcon icon={env.icon || 'globe'} envId={env.id} class="w-3.5 h-3.5 shrink-0" />
							{env.name}
						</span>
					{/each}
				</div>
			</Tooltip.Content>
		</Tooltip.Root>
	{/if}
</div>

<!-- Hidden measuring row: every pill at its natural size, used only to measure. The
     zero-size clipping box keeps its full width from widening the page. -->
<div aria-hidden="true" class="absolute left-0 top-0 w-0 h-0 overflow-hidden pointer-events-none">
	<div bind:this={measureEl} class="invisible flex w-max items-center gap-1.5">
		{#each envs as env (env.id)}
			<span
				data-pill
				class="inline-flex items-center gap-1 rounded-full px-2 h-6 text-xs whitespace-nowrap"
			>
				<EnvironmentIcon icon={env.icon || 'globe'} envId={env.id} class="w-3.5 h-3.5 shrink-0" />
				<span class="max-w-[9rem] truncate">{env.name}</span>
			</span>
		{/each}
	</div>
</div>

<!-- One shared details card, positioned under the hovered pill. Fixed + pointer-events-none
     so it appears instantly, never overlaps another, and never captures the hover itself. -->
{#if hoveredEnv}
	<div
		class="fixed z-[200] w-64 rounded-md border bg-popover p-3 text-popover-foreground shadow-md pointer-events-none"
		style="left: {cardX}px; top: {cardY}px;"
	>
		<HostDetailsCard env={hoveredEnv} />
	</div>
{/if}
