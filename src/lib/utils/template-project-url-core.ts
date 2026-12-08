// Pure resolution of a template card's "Project" URL from untrusted feed data.
// The value reaches an <a href> and window.open on the card, so a feed author
// controls it; every path here keeps only http(s)/relative and drops the rest
// (javascript:, data:, ...). Kept server-dep-free so it is unit-testable.
import { isSafeLinkUrl } from './template-description';

/**
 * Best-effort first-URL extraction from a template's description or note.
 * Order: markdown link, then an http(s) HTML href, then a bare URL. The HTML
 * href branch is http(s)-only like the others, so an unsafe scheme is ignored
 * rather than returned.
 */
export function extractFirstUrl(text: string | undefined | null): string | null {
	if (!text) return null;
	const md = text.match(/\[[^\]]+\]\((https?:\/\/[^)]+)\)/);
	if (md) return md[1];
	const html = text.match(/<a\s+[^>]*href=["'](https?:\/\/[^"']+)["']/i);
	if (html) return html[1];
	const plain = text.match(/(https?:\/\/[^\s<>"')]+)/);
	if (plain) return plain[1];
	return null;
}

/**
 * Resolve the Project URL for a Portainer-format entry.
 * Priority: description link, note link, maintainer, repository.url.
 * An unsafe scheme is dropped (returns undefined).
 */
export function resolveProjectUrl(
	entry: any,
	description: string,
	note: string
): string | undefined {
	const url =
		extractFirstUrl(description) ||
		extractFirstUrl(note) ||
		(typeof entry.maintainer === 'string' ? entry.maintainer.trim() : null) ||
		(entry.repository && typeof entry.repository.url === 'string'
			? entry.repository.url
			: null) ||
		null;
	return url && isSafeLinkUrl(url) ? url : undefined;
}

/**
 * Resolve the Project URL for a LinuxServer.io fleet entry: its project_url, a
 * link in the description, else the derived github repo. An unsafe project_url
 * falls back to the safe derived repo rather than shipping javascript:/data:.
 */
export function resolveLinuxServerProjectUrl(entry: any, description: string): string {
	const fallback = `https://github.com/linuxserver/docker-${entry.name}`;
	const resolved =
		(typeof entry.project_url === 'string' && entry.project_url) ||
		extractFirstUrl(description) ||
		fallback;
	return isSafeLinkUrl(resolved) ? resolved : fallback;
}
