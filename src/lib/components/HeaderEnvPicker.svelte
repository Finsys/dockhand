<script lang="ts">
	import * as Select from '$lib/components/ui/select';
	import EnvironmentIcon from '$lib/components/EnvironmentIcon.svelte';
	import { environments } from '$lib/stores/environment';
	import { fallbackEnv } from '$lib/stores/environment-scope';
	import { m } from '$lib/paraglide/messages.js';

	// The amber "on <env>" shown in a create-modal header. With two or more choices it is
	// a dropdown so the target environment is picked right there (matching the container
	// create flow); with one (or none) it renders the single env, static. The env icon
	// always precedes the name.
	let {
		value = $bindable(),
		choices = undefined
	}: {
		/** The chosen environment id; bind it from the modal. */
		value: number | null;
		/** The environments to choose from. Omit (or length < 2) to render static. */
		choices?: { id: number; name: string }[];
	} = $props();

	const list = $derived(choices ?? []);
	const pickable = $derived(list.length > 1);
	const selectedId = $derived(value ?? $fallbackEnv?.id ?? null);
	const selectedRow = $derived($environments.find((e) => e.id === selectedId) ?? null);
	const selectedName = $derived(selectedRow?.name ?? $fallbackEnv?.name ?? '');
</script>

{#if selectedName}
	{#if pickable}
		<span class="font-semibold">{m.modalheader_on_env()}</span>
		<Select.Root type="single" value={selectedId != null ? String(selectedId) : ''} onValueChange={(v) => (value = v ? Number(v) : null)}>
			<Select.Trigger size="sm" class="inline-flex h-7 w-auto min-w-28 text-amber-600 dark:text-amber-400 font-semibold">
				<span class="flex items-center gap-1.5">
					{#if selectedRow}<EnvironmentIcon icon={selectedRow.icon || 'globe'} envId={selectedRow.id} class="w-4 h-4" />{/if}
					<span class="truncate">{selectedName}</span>
				</span>
			</Select.Trigger>
			<Select.Content>
				{#each list as env (env.id)}
					{@const envRow = $environments.find((e) => e.id === env.id)}
					<Select.Item value={String(env.id)} label={env.name}>
						<span class="flex items-center gap-2">
							{#if envRow}<EnvironmentIcon icon={envRow.icon || 'globe'} envId={envRow.id} class="w-4 h-4 text-muted-foreground" />{/if}
							<span class="truncate">{env.name}</span>
						</span>
					</Select.Item>
				{/each}
			</Select.Content>
		</Select.Root>
	{:else}
		<span class="font-semibold inline-flex items-center gap-1">
			{m.modalheader_on_env()}
			{#if selectedRow}<EnvironmentIcon icon={selectedRow.icon || 'globe'} envId={selectedRow.id} class="w-4 h-4 text-amber-600 dark:text-amber-400" />{/if}
			<span class="text-amber-600 dark:text-amber-400">{selectedName}</span>
		</span>
	{/if}
{/if}
