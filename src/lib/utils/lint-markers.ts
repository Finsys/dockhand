// Compose Validate findings drawn on CodeMirror lines: a gutter icon per line (worst
// severity wins) and a faint line tint. Shared by the compose editor and the diff view.
import { RangeSet, type Extension, type Text } from '@codemirror/state';
import { EditorView, GutterMarker, Decoration, gutter, type DecorationSet } from '@codemirror/view';

/** A Compose Validate finding placed on a source line (IDE-style lint marker). */
export interface LintMarker {
	line: number; // 1-based
	severity: 'error' | 'warn' | 'info';
	ruleId: string;
	message: string;
}

type Severity = LintMarker['severity'];

// Inner SVG paths of the lucide icons circle-x / triangle-alert / info. Inline because a
// GutterMarker cannot mount a Svelte component; currentColor follows the severity class.
const LINT_ICON_SVG = {
	error: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
	warn: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
	info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'
} as const;

export class LintGutterMarker extends GutterMarker {
	constructor(
		readonly severity: Severity,
		readonly line: number,
		readonly tooltip: string,
		readonly onClick?: (line: number) => void
	) {
		super();
	}
	// Reuse the DOM while the marker is unchanged, so typing does not rebuild the icons.
	eq(other: LintGutterMarker) {
		return this.severity === other.severity && this.line === other.line && this.tooltip === other.tooltip;
	}
	toDOM() {
		const el = document.createElement('span');
		el.className = `cm-lint-marker cm-lint-${this.severity}`;
		el.title = this.tooltip;
		el.setAttribute('role', 'button');
		el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round">${LINT_ICON_SVG[this.severity]}</svg>`;
		el.addEventListener('mousedown', (e) => {
			e.preventDefault();
			e.stopPropagation();
			this.onClick?.(this.line);
		});
		return el;
	}
}

/** Highest severity per line; it drives the gutter icon and the line tint. */
export function worstBySeverityPerLine(markers: LintMarker[]): Map<number, Severity> {
	const rank = { error: 0, warn: 1, info: 2 } as const;
	const worst = new Map<number, Severity>();
	for (const f of markers) {
		const prev = worst.get(f.line);
		if (!prev || rank[f.severity] < rank[prev]) worst.set(f.line, f.severity);
	}
	return worst;
}

/** All finding messages on a line, for the hover tooltip. */
export function messagesForLine(markers: LintMarker[], line: number): string {
	return markers.filter((m) => m.line === line).map((m) => m.message).join('\n');
}

export function buildLintGutter(doc: Text, markers: LintMarker[], onClick?: (line: number) => void): RangeSet<GutterMarker> {
	const items: { from: number; marker: GutterMarker }[] = [];
	for (const [line, sev] of worstBySeverityPerLine(markers)) {
		if (line < 1 || line > doc.lines) continue;
		items.push({ from: doc.line(line).from, marker: new LintGutterMarker(sev, line, messagesForLine(markers, line), onClick) });
	}
	items.sort((a, b) => a.from - b.from);
	return RangeSet.of(items.map((i) => i.marker.range(i.from)), true);
}

export function buildLintDecorations(doc: Text, markers: LintMarker[]): DecorationSet {
	const decos: { from: number; deco: Decoration }[] = [];
	for (const [line, sev] of worstBySeverityPerLine(markers)) {
		if (line < 1 || line > doc.lines) continue;
		decos.push({ from: doc.line(line).from, deco: Decoration.line({ class: `cm-lint-line cm-lint-line-${sev}` }) });
	}
	decos.sort((a, b) => a.from - b.from);
	return Decoration.set(decos.map((d) => d.deco.range(d.from)), true);
}

export const lintTheme = EditorView.baseTheme({
	'.cm-lint-gutter': { width: '18px' },
	'.cm-lint-marker': {
		display: 'inline-flex',
		alignItems: 'center',
		justifyContent: 'center',
		width: '14px',
		height: '14px',
		margin: '3px 2px',
		cursor: 'pointer',
		opacity: '0.9',
		transition: 'opacity 0.12s ease, transform 0.08s ease'
	},
	'.cm-lint-marker svg': { width: '13px', height: '13px' },
	'.cm-lint-marker:hover': { opacity: '1', transform: 'scale(1.15)' },
	'.cm-lint-error': { color: '#ef4444' },
	'.cm-lint-warn': { color: '#f59e0b' },
	'.cm-lint-info': { color: '#3b82f6' },
	// Specific enough to win over the active-line and the diff's changed-line backgrounds.
	'.cm-line.cm-lint-line.cm-lint-line-error': { backgroundColor: 'rgba(239, 68, 68, 0.08)' },
	'.cm-line.cm-lint-line.cm-lint-line-warn': { backgroundColor: 'rgba(245, 158, 11, 0.08)' },
	'.cm-line.cm-lint-line.cm-lint-line-info': { backgroundColor: 'rgba(59, 130, 246, 0.06)' }
});

/** Markers for a document that does not change (read-only views such as the diff). */
export function staticLintMarkers(markers: LintMarker[], onClick?: (line: number) => void): Extension[] {
	if (markers.length === 0) return [];
	return [
		lintTheme,
		gutter({ class: 'cm-lint-gutter', markers: (view) => buildLintGutter(view.state.doc, markers, onClick) }),
		EditorView.decorations.of((view) => buildLintDecorations(view.state.doc, markers))
	];
}
