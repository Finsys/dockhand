<script lang="ts">
	import HeaderEnvPicker from '$lib/components/HeaderEnvPicker.svelte';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import { Layers } from 'lucide-svelte';
	import ImageLayersView from './ImageLayersView.svelte';
	import DhiInfoPanel from '$lib/components/DhiInfoPanel.svelte';
	import { m } from '$lib/paraglide/messages.js';
	import { splitAtName } from '$lib/i18n/split';
	import type { DhiInfo } from '$lib/utils/dhi-core';

	interface Props {
		open: boolean;
		imageId: string;
		imageName?: string;
		/** The environment the image lives in; falls back to the current one. */
		envId?: number | null;
		/** Docker Hardened Image metadata for this image, when it is a DHI (else null). */
		dhi?: DhiInfo | null;
	}

	let { open = $bindable(), imageId, imageName, envId = null, dhi = null }: Props = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="max-w-5xl max-h-[90vh] flex flex-col min-h-[400px] !animate-none">
		<Dialog.Header>
			<Dialog.Title class="flex items-center gap-2">
				<Layers class="w-5 h-5" />
				{splitAtName(m.images_list_layers_title)[0]}<span class="text-muted-foreground font-normal">{imageName || imageId.slice(7, 19)}</span>{splitAtName(m.images_list_layers_title)[1]}
				<HeaderEnvPicker value={envId} />
			</Dialog.Title>
		</Dialog.Header>

		<div class="flex-1 overflow-auto space-y-4 pr-2">
			{#if dhi}
				<DhiInfoPanel info={dhi} />
			{/if}
			<ImageLayersView
				imageId={imageId}
				imageName={imageName}
				{envId}
				visible={open}
			/>
		</div>

		<Dialog.Footer>
			<Button variant="outline" onclick={() => (open = false)}>{m.ui_close()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
