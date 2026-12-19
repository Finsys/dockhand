import { compareVersions } from './version';

/**
 * Upgrade notes live in one markdown file (src/lib/data/upgrade-notes.md), one `## X.Y.Z`
 * section per release that changes behaviour. A release has notes exactly when it has a
 * section; the app, the server and the website generator all parse it here.
 */
const VERSION_HEADING = /^##[ \t]+v?(\d+\.\d+\.\d+)[ \t]*$/;

export interface UpgradeNote {
	version: string;
	markdown: string;
}

/** Sections by version, in file order. Text before the first version heading is the file's intro. */
export function parseUpgradeNotes(md: string): UpgradeNote[] {
	const notes: UpgradeNote[] = [];
	let current: { version: string; lines: string[] } | null = null;
	const flush = () => {
		if (current) notes.push({ version: current.version, markdown: current.lines.join('\n').trim() });
	};
	for (const line of md.split(/\r?\n/)) {
		const m = line.match(VERSION_HEADING);
		if (m) {
			flush();
			current = { version: m[1], lines: [] };
		} else if (current) {
			current.lines.push(line);
		}
	}
	flush();
	return notes.filter((n) => n.markdown.length > 0);
}

/** The notes for one release, or undefined. */
export function notesFor(notes: UpgradeNote[], version: string): string | undefined {
	const v = version.replace(/^v/, '');
	return notes.find((n) => n.version === v)?.markdown;
}

/**
 * The notes an upgrade from `from` to `to` crosses, newest first. An unknown `from` gives
 * only the target's notes; an unknown `to` gives everything newer than `from`.
 */
export function notesBetween(notes: UpgradeNote[], from: string | null | undefined, to: string | null | undefined): UpgradeNote[] {
	const f = from?.replace(/^v/, '') || '';
	const t = to?.replace(/^v/, '') || '';
	return notes
		.filter((n) => {
			if (!f) return t ? n.version === t : false;
			if (compareVersions(n.version, f) <= 0) return false;
			return !t || compareVersions(n.version, t) <= 0;
		})
		.sort((a, b) => compareVersions(b.version, a.version));
}

/** Anchor of a release's section on the website's upgrade notes page. */
export function upgradeNotesAnchor(version: string): string {
	return `v${version.replace(/^v/, '')}`;
}

/** How a link in the notes is shown: an issue ref, a manual link, or another page. */
export function linkKind(href: string): 'issue' | 'docs' | 'external' | null {
	if (/^https:\/\/github\.com\/Finsys\/dockhand\/issues\/\d+$/.test(href)) return 'issue';
	if (href.startsWith('https://dockhand.pro/manual/')) return 'docs';
	if (/^https?:\/\//.test(href)) return 'external';
	return null;
}
