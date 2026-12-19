<script lang="ts">
	import { onDestroy } from 'svelte';
	import { EditorState, type Extension } from '@codemirror/state';
	import { EditorView, lineNumbers } from '@codemirror/view';
	import { MergeView, unifiedMergeView } from '@codemirror/merge';
	import { syntaxHighlighting, defaultHighlightStyle, StreamLanguage } from '@codemirror/language';
	import { oneDarkHighlightStyle } from '@codemirror/theme-one-dark';
	import { yaml } from '@codemirror/lang-yaml';
	import { json } from '@codemirror/lang-json';
	import { shell } from '@codemirror/legacy-modes/mode/shell';
	import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
	import { toml } from '@codemirror/legacy-modes/mode/toml';
	import { properties } from '@codemirror/legacy-modes/mode/properties';
	import { get } from 'svelte/store';
	import { themeStore } from '$lib/stores/theme';
	import { getEditorThemeExtension } from '$lib/utils/editor-theme-extensions';
	import type { DiffLanguage } from '$lib/utils/diff-core';
	import { staticLintMarkers, type LintMarker } from '$lib/utils/lint-markers';

	interface Props {
		/** Width of the left (old) side in split layout, in percent. */
		splitPercent?: number;
		oldText: string;
		newText: string;
		language?: DiffLanguage;
		/** 'split' = side by side, 'unified' = one column with removed lines inline. */
		layout?: 'split' | 'unified';
		theme?: 'light' | 'dark';
		/** Fold long runs of unchanged lines, keeping a few lines of context. */
		collapseUnchanged?: boolean;
		/** Compose Validate findings on the new version's lines. */
		lintMarkers?: LintMarker[];
		onLintClick?: (line: number) => void;
		class?: string;
	}

	let { oldText, newText, language = 'plain', layout = 'split', theme = 'dark', collapseUnchanged = true, lintMarkers = [], onLintClick, splitPercent = 50, class: className = '' }: Props = $props();

	/** Scrolls the new version to a 1-based line. */
	export function scrollToLine(line: number) {
		const view = merge?.b ?? single;
		if (!view || line < 1 || line > view.state.doc.lines) return;
		const pos = view.state.doc.line(line).from;
		view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
	}

	let container = $state<HTMLDivElement | null>(null);
	let merge: MergeView | null = null;
	let single: EditorView | null = null;

	function languageExtension(lang: DiffLanguage): Extension {
		switch (lang) {
			case 'yaml':
				return yaml();
			case 'json':
				return json();
			case 'shell':
				return StreamLanguage.define(shell);
			case 'dockerfile':
				return StreamLanguage.define(dockerFile);
			case 'toml':
				return StreamLanguage.define(toml);
			case 'ini':
			case 'dotenv':
				return StreamLanguage.define(properties);
			default:
				return [];
		}
	}

	// Diff colours follow VS Code's diff editor: a soft line background, a stronger one for
	// the exact characters that changed.
	function diffTheme(dark: boolean): Extension {
		const ins = dark ? 'rgba(46, 160, 67, 0.16)' : 'rgba(46, 160, 67, 0.13)';
		const insText = dark ? 'rgba(46, 160, 67, 0.45)' : 'rgba(46, 160, 67, 0.35)';
		const del = dark ? 'rgba(248, 81, 73, 0.16)' : 'rgba(248, 81, 73, 0.12)';
		const delText = dark ? 'rgba(248, 81, 73, 0.45)' : 'rgba(248, 81, 73, 0.32)';
		return EditorView.theme(
			{
				'&': { height: '100%', fontSize: '12.5px' },
				'.cm-scroller': { fontFamily: 'var(--font-editor, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace)', lineHeight: '1.55' },
				'.cm-gutters': { borderRight: '1px solid rgba(128, 128, 128, 0.25)' },
				// Side by side: left (a) is the deployed version, right (b) the new one.
				'&.cm-merge-a .cm-changedLine': { backgroundColor: del },
				'&.cm-merge-a .cm-changedText': { background: delText, borderRadius: '2px' },
				'&.cm-merge-b .cm-changedLine, .cm-inlineChangedLine': { backgroundColor: ins },
				'&.cm-merge-b .cm-changedText': { background: insText, borderRadius: '2px' },
				'&.cm-merge-a .cm-changedLineGutter, .cm-deletedLineGutter': { background: dark ? '#f85149' : '#cf222e' },
				'&.cm-merge-b .cm-changedLineGutter, .cm-inlineChangedLineGutter': { background: dark ? '#3fb950' : '#1a7f37' },
				// Unified: the removed block sits above the inserted lines.
				'.cm-deletedChunk': { backgroundColor: del },
				'.cm-deletedChunk .cm-deletedText, &.cm-merge-b .cm-deletedText': { background: delText, borderRadius: '2px' },
				'.cm-collapsedLines': {
					padding: '4px 10px',
					fontSize: '11.5px',
					color: dark ? '#8b949e' : '#57606a',
					background: dark ? 'rgba(110, 118, 129, 0.12)' : 'rgba(175, 184, 193, 0.2)',
					borderTop: '1px solid rgba(128, 128, 128, 0.2)',
					borderBottom: '1px solid rgba(128, 128, 128, 0.2)'
				},
				'.cm-collapsedLines:hover': { background: dark ? 'rgba(110, 118, 129, 0.22)' : 'rgba(175, 184, 193, 0.35)' }
			},
			{ dark }
		);
	}

	function baseExtensions(): Extension[] {
		const dark = theme === 'dark';
		const picked = getEditorThemeExtension(get(themeStore).editorTheme);
		const look = picked
			? [picked]
			: [
					EditorView.theme({ '&': { backgroundColor: dark ? '#1a1a1a' : '#ffffff', color: dark ? '#d4d4d4' : '#1f2328' }, '.cm-gutters': { backgroundColor: dark ? '#202020' : '#f6f8fa', color: dark ? '#6e7681' : '#8c959f' } }, { dark }),
					syntaxHighlighting(dark ? oneDarkHighlightStyle : defaultHighlightStyle)
				];
		return [lineNumbers(), languageExtension(language), ...look, diffTheme(dark), EditorState.readOnly.of(true), EditorView.editable.of(false), EditorState.tabSize.of(2)];
	}

	function destroy() {
		merge?.destroy();
		merge = null;
		single?.destroy();
		single = null;
	}

	function render() {
		if (!container) return;
		destroy();
		const collapse = collapseUnchanged ? { margin: 3, minSize: 6 } : undefined;
		if (layout === 'split') {
			merge = new MergeView({
				a: { doc: oldText, extensions: baseExtensions() },
				b: { doc: newText, extensions: [...baseExtensions(), staticLintMarkers(lintMarkers, onLintClick)] },
				parent: container,
				highlightChanges: true,
				gutter: true,
				collapseUnchanged: collapse
			});
		} else {
			single = new EditorView({
				parent: container,
				state: EditorState.create({
					doc: newText,
					extensions: [...baseExtensions(), staticLintMarkers(lintMarkers, onLintClick), unifiedMergeView({ original: oldText, mergeControls: false, highlightChanges: true, gutter: true, collapseUnchanged: collapse })]
				})
			});
		}
	}

	// Rebuild when the content or the presentation changes.
	$effect(() => {
		void [oldText, newText, language, layout, theme, collapseUnchanged, lintMarkers, container];
		render();
	});

	onDestroy(destroy);
</script>

<div bind:this={container} class="diff-viewer h-full min-h-0 overflow-hidden {className}" style="--diff-split: {splitPercent}%"></div>

<style>
	.diff-viewer :global(.cm-mergeView) {
		height: 100%;
		overflow: auto;
	}
	.diff-viewer :global(.cm-mergeViewEditors) {
		min-height: 100%;
	}
	.diff-viewer :global(.cm-mergeViewEditor) {
		min-width: 0;
	}
	.diff-viewer :global(.cm-mergeViewEditor:first-child) {
		flex: 0 0 var(--diff-split, 50%);
	}
	.diff-viewer :global(.cm-mergeViewEditor + .cm-mergeViewEditor) {
		border-left: 1px solid rgba(128, 128, 128, 0.3);
	}
	.diff-viewer > :global(.cm-editor) {
		height: 100%;
	}
</style>
