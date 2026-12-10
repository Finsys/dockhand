<script lang="ts">
	import { Server, Box } from 'lucide-svelte';

	interface Props {
		/** Position in a multi-env run; with envCount 1 or 0 the env part is not shown. */
		envIndex: number;
		envCount: number;
		/** Containers checked so far in the current environment (0 with total 0 before its first tick). */
		checked: number;
		total: number;
		/** Digits reserved per side of the container counter, so its width holds for the whole run. */
		digits: number;
	}

	let { envIndex, envCount, checked, total, digits }: Props = $props();

	// Digit-wide space (U+2007): pads without shifting tabular digits.
	const pad = (n: number, width: number) => String(n).padStart(width, '\u2007');
</script>

<span class="inline-flex items-center gap-1 tabular-nums">
	{#if envCount > 1}
		<Server class="w-3 h-3 text-muted-foreground" />{pad(envIndex, String(envCount).length)}/{envCount}
	{/if}
	<Box class="w-3 h-3 {envCount > 1 ? 'ml-1' : ''} text-muted-foreground" />
	<span class="inline-block text-left" style="min-width: {digits * 2 + 1}ch">{#if total > 0}{pad(checked, String(total).length)}/{total}{:else}<span class="text-muted-foreground/30">{'-'.repeat(digits)}/{'-'.repeat(digits)}</span>{/if}</span>
</span>
