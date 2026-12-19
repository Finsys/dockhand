// Parse a Docker Hardened Image tag name into its variant facets, and filter/group a tag
// list by them. DHI tags encode variants in the name, e.g. `3-alpine-fips-dev`:
//   OS         - `alpine` or `debian` (a tag may name neither: a plain version tag)
//   compliance - `fips` and/or `stig`
//   enterprise - `ent` (an extended-life-support / enterprise variant)
//   dev        - `dev` or `sfw` (a development / socket-firewall build)
// Pure + unit-tested; no network or daemon access.

export interface TagVariants {
	os: 'alpine' | 'debian' | '';
	fips: boolean;
	stig: boolean;
	enterprise: boolean;
	dev: boolean;
}

/** Split a tag name into `-` segments for exact-segment matching (so `dev` != `3.13dev`). */
function segments(tag: string): string[] {
	return tag.toLowerCase().split('-');
}

/** Parse a tag name into its variant facets. */
export function tagVariants(tag: string): TagVariants {
	const seg = segments(tag);
	const has = (s: string) => seg.includes(s);
	return {
		os: has('alpine') ? 'alpine' : has('debian') || seg.some((s) => s.startsWith('debian')) ? 'debian' : '',
		fips: has('fips'),
		stig: has('stig'),
		enterprise: has('ent'),
		dev: has('dev') || has('sfw'),
	};
}

export interface TagFilter {
	/** '' = any OS. */
	os: 'alpine' | 'debian' | '';
	/** '' = any; otherwise require that compliance variant. */
	compliance: 'fips' | 'stig' | '';
	/** '' = any; 'ent' = only enterprise. */
	version: 'ent' | '';
}

export const EMPTY_TAG_FILTER: TagFilter = { os: '', compliance: '', version: '' };

/** Whether a tag passes the OS / compliance / version filter. Empty fields match anything. */
export function matchesTagFilter(tag: string, filter: TagFilter): boolean {
	const v = tagVariants(tag);
	if (filter.os && v.os !== filter.os) return false;
	if (filter.compliance === 'fips' && !v.fips) return false;
	if (filter.compliance === 'stig' && !v.stig) return false;
	if (filter.version === 'ent' && !v.enterprise) return false;
	return true;
}

/** Filter a tag list by the facet filter, preserving order. */
export function filterTags(tags: string[], filter: TagFilter): string[] {
	return tags.filter((t) => matchesTagFilter(t, filter));
}
