export type ChangelogToken =
	| { kind: 'text'; value: string }
	| { kind: 'issue'; num: number }
	| { kind: 'pr'; num: number }
	| { kind: 'user'; name: string }
	| { kind: 'docs'; section: string };

// `docs#<section-id>` links to a manual section; it must come first so `#...` does not
// claim the fragment. PR#N and #N are issues/PRs, @name is a GitHub user.
const PATTERN = /docs#([a-zA-Z0-9][a-zA-Z0-9-]*)|PR#(\d+)|#(\d+)|@([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38}))/g;

/**
 * A change's text with its manual link. The link lives in the separate `docs` field so a
 * version that renders the text as is (the update dialog of 1.0.61 and older) shows no
 * `docs#...` token; it is joined here for the renderers that turn it into a link.
 */
export function changeText(change: { text: string; docs?: string }): string {
	return change.docs && /^[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(change.docs) ? `${change.text} docs#${change.docs}` : change.text;
}

export function parseChangelogTokens(text: string): ChangelogToken[] {
	const tokens: ChangelogToken[] = [];
	let lastIndex = 0;
	for (const match of text.matchAll(PATTERN)) {
		const start = match.index ?? 0;
		if (start > lastIndex) {
			tokens.push({ kind: 'text', value: text.slice(lastIndex, start) });
		}
		if (match[1]) {
			tokens.push({ kind: 'docs', section: match[1] });
		} else if (match[2]) {
			tokens.push({ kind: 'pr', num: Number(match[2]) });
		} else if (match[3]) {
			tokens.push({ kind: 'issue', num: Number(match[3]) });
		} else if (match[4]) {
			tokens.push({ kind: 'user', name: match[4] });
		}
		lastIndex = start + match[0].length;
	}
	if (lastIndex < text.length) {
		tokens.push({ kind: 'text', value: text.slice(lastIndex) });
	}
	return tokens;
}

export const GITHUB_REPO = 'Finsys/dockhand';
export const MANUAL_BASE = 'https://dockhand.pro/manual/';

export function tokenHref(token: ChangelogToken): string | null {
	switch (token.kind) {
		case 'issue':
			return `https://github.com/${GITHUB_REPO}/issues/${token.num}`;
		case 'pr':
			return `https://github.com/${GITHUB_REPO}/pull/${token.num}`;
		case 'user':
			return `https://github.com/${token.name}`;
		case 'docs':
			return `${MANUAL_BASE}#${token.section}`;
		default:
			return null;
	}
}
