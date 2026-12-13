<script lang="ts">
	import { cn } from "$lib/utils.js";
	import { Popover as PopoverPrimitive } from "bits-ui";

	let {
		ref = $bindable(null),
		class: className,
		sideOffset = 4,
		align = "center",
		// A trigger scrolled out of its list takes the popover with it instead of pinning it to the window edge.
		hideWhenDetached = true,
		collisionBoundary,
		portalProps,
		...restProps
	}: PopoverPrimitive.ContentProps & {
		portalProps?: PopoverPrimitive.PortalProps;
	} = $props();

	// A popover opened from a grid row stays inside that grid, so it neither covers the page
	// header nor stays behind when the row scrolls away. Other popovers keep the viewport.
	let listBoundary = $state<Element | undefined>(undefined);
	$effect(() => {
		if (!ref) return;
		listBoundary = document.querySelector('[data-grid-scroll] [data-slot="popover-trigger"][aria-expanded="true"]')?.closest('[data-grid-scroll]') ?? undefined;
	});
</script>

<PopoverPrimitive.Portal {...portalProps}>
	<PopoverPrimitive.Content
		bind:ref
		data-slot="popover-content"
		{sideOffset}
		{align}
		{hideWhenDetached}
		collisionBoundary={collisionBoundary ?? listBoundary}
		class={cn(
			"bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-end-2 data-[side=right]:slide-in-from-start-2 data-[side=top]:slide-in-from-bottom-2 origin-(--bits-popover-content-transform-origin) outline-hidden z-[200] w-72 rounded-md border p-4 shadow-md",
			className
		)}
		{...restProps}
	/>
</PopoverPrimitive.Portal>
