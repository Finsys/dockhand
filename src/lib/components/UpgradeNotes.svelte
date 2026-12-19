<script lang="ts">
	import { TriangleAlert, ChevronDown, ChevronRight } from 'lucide-svelte';
	import { renderMarkdown } from '$lib/utils/markdown';
	import { linkKind, type UpgradeNote } from '$lib/utils/upgrade-notes-core';

	let { notes, title, showVersion = false, defaultOpen = true }: { notes: UpgradeNote[]; title: string; showVersion?: boolean; defaultOpen?: boolean } = $props();

	// svelte-ignore state_referenced_locally
	let open = $state(defaultOpen);

	// Links open beside the app instead of replacing it.
	const html = (md: string) => renderMarkdown(md, { newTab: true });

	// Fixed icon markup, the same glyphs as the website's notes page.
	const ICONS = {
		github: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z"/></svg>',
		docs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>',
		external: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>'
	};
	const iconEl = (name: keyof typeof ICONS, cls: string) => {
		const span = document.createElement('span');
		span.className = cls;
		span.innerHTML = ICONS[name];
		return span;
	};

	// Decorates the rendered links in the DOM, after sanitizing, without editing the HTML string.
	function decorateLinks(node: HTMLElement) {
		for (const a of node.querySelectorAll('a')) {
			const kind = linkKind(a.getAttribute('href') ?? '');
			if (kind === 'issue') {
				a.classList.add('notes-ref');
				a.prepend(iconEl('github', 'notes-icon-before'));
			} else if (kind === 'docs') {
				a.prepend(iconEl('docs', 'notes-icon-before'));
				a.append(iconEl('external', 'notes-icon-after'));
			} else if (kind === 'external') {
				a.append(iconEl('external', 'notes-icon-after'));
			}
		}
	}
</script>

{#if notes.length > 0}
	<div class="rounded-lg border border-amber-500/40 bg-amber-500/5">
		<button
			type="button"
			class="flex w-full items-center gap-1.5 px-3 py-2 text-left text-xs font-medium text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 rounded-lg {open ? 'border-b border-amber-500/30 rounded-b-none' : ''}"
			aria-expanded={open}
			onclick={(e) => { e.stopPropagation(); open = !open; }}
		>
			{#if open}
				<ChevronDown class="w-3.5 h-3.5 shrink-0" />
			{:else}
				<ChevronRight class="w-3.5 h-3.5 shrink-0" />
			{/if}
			<TriangleAlert class="w-3.5 h-3.5 shrink-0" />
			{title}
		</button>
		{#if open}
		{#each notes as note (note.version)}
			<div class="markdown-body px-3 py-2 text-xs text-foreground/90">
				{#if showVersion}
					<div class="font-semibold text-sm mt-1">v{note.version}</div>
				{/if}
				<div use:decorateLinks>{@html html(note.markdown)}</div>
			</div>
		{/each}
		{/if}
	</div>
{/if}

<style>
	.markdown-body :global(h1),
	.markdown-body :global(h2),
	.markdown-body :global(h3) {
		font-weight: 600;
		margin: 0.75rem 0 0.3rem;
		line-height: 1.3;
	}
	.markdown-body :global(h1) { font-size: 0.95rem; }
	.markdown-body :global(h2) { font-size: 0.9rem; }
	.markdown-body :global(h3) { font-size: 0.85rem; }
	.markdown-body :global(p) { margin: 0.35rem 0; }
	.markdown-body :global(ul),
	.markdown-body :global(ol) { margin: 0.35rem 0; padding-left: 1.4rem; }
	.markdown-body :global(li) { margin: 0.15rem 0; }
	.markdown-body :global(ul) { list-style: disc; }
	.markdown-body :global(ol) { list-style: decimal; }
	.markdown-body :global(a) { color: hsl(var(--primary)); text-decoration: underline; }
	.markdown-body :global(a.notes-ref) { text-decoration: none; white-space: nowrap; }
	.markdown-body :global(a.notes-ref:hover) { text-decoration: underline; }
	.markdown-body :global(.notes-icon-before),
	.markdown-body :global(.notes-icon-after) { display: inline-block; width: 0.9em; height: 0.9em; vertical-align: -0.12em; }
	.markdown-body :global(.notes-icon-before) { margin-right: 0.2em; }
	.markdown-body :global(.notes-icon-after) { margin-left: 0.15em; width: 0.8em; height: 0.8em; }
	.markdown-body :global(.notes-icon-before svg),
	.markdown-body :global(.notes-icon-after svg) { width: 100%; height: 100%; }
	.markdown-body :global(code) {
		font-family: ui-monospace, 'SF Mono', Menlo, monospace;
		font-size: 0.9em;
		background: hsl(var(--muted));
		border-radius: 4px;
		padding: 0.1em 0.35em;
	}
</style>
