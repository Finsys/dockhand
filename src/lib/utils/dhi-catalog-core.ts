// Docker Hardened Image catalog, read from the public Hub search API
// (hub.docker.com/api/search/v4/?badges=hardened). Pure + unit-tested: it only shapes
// the JSON a server handler fetched, so nothing here calls the network or the daemon.

/** The compliance / tier facets a catalog row can be filtered by (all known pre-pull). */
export interface DhiCatalogFacets {
	/** The image ships a FIPS-validated build. */
	fips: boolean;
	/** The image is STIG-certified. */
	stig: boolean;
	/** An extended-life-support (enterprise) tier exists for this image. */
	enterprise: boolean;
}

/** One catalog row for the DHI browser grid. */
export interface DhiCatalogImage {
	/** The Hub slug, e.g. `dhi/python`. */
	slug: string;
	/** The registry repo to pull from on dhi.io - the bare name, e.g. `python`. */
	repo: string;
	/** Display name, e.g. `Python`. */
	name: string;
	description: string;
	logoUrl: string;
	/** Humanized pull count, e.g. `50M+` ('' when absent). */
	pullCount: string;
	/** Raw pull count for sorting (0 when absent). */
	rawPullCount: number;
	/** Architecture labels, e.g. ['x86-64', 'ARM 64']. */
	architectures: string[];
	/** Category labels. */
	categories: string[];
	/** The tools shipped in the image, e.g. ['python', 'pip']. */
	tools: string[];
	facets: DhiCatalogFacets;
}

/** The normalized catalog page returned to the client. */
export interface DhiCatalogPage {
	total: number;
	/** The result offset this page starts at (Hub paginates by `from`, not page number). */
	from: number;
	results: DhiCatalogImage[];
}

const SLUG_PREFIX = 'dhi/';

/**
 * The dhi.io pull repo for a Hub slug: the slug with its `dhi/` namespace stripped
 * (`dhi/python` -> `python`), because the Hub lists images under the `dhi/` publisher
 * while the dhi.io registry serves them at the bare name. A slug without the prefix is
 * returned unchanged.
 */
export function repoFromSlug(slug: string): string {
	const s = (slug ?? '').trim();
	return s.startsWith(SLUG_PREFIX) ? s.slice(SLUG_PREFIX.length) : s;
}

function strArray(value: unknown, key: 'label' | 'name'): string[] {
	if (!Array.isArray(value)) return [];
	return value
		.map((v) => (v && typeof v === 'object' ? String((v as Record<string, unknown>)[key] ?? '').trim() : ''))
		.filter(Boolean);
}

/**
 * Normalize one Hub search `result` into a catalog row, or null when it is not a usable
 * DHI image (no slug). The facets come from `additional_metadata`; unknown fields default
 * to empty/false so a leaner API response still renders.
 */
export function dhiCatalogImage(result: Record<string, unknown> | null | undefined): DhiCatalogImage | null {
	if (!result) return null;
	const slug = String(result.slug ?? '').trim();
	if (!slug) return null;

	const meta = (result.additional_metadata ?? {}) as Record<string, unknown>;
	const logo = (result.logo_url ?? {}) as Record<string, unknown>;

	return {
		slug,
		repo: repoFromSlug(slug),
		name: String(result.name ?? '').trim() || slug,
		description: String(result.short_description ?? '').trim(),
		logoUrl: String(logo.small ?? logo.large ?? '').trim(),
		pullCount: String(result.pull_count ?? '').trim(),
		rawPullCount: Number(result.raw_pull_count ?? 0) || 0,
		architectures: strArray(result.architectures, 'label'),
		categories: strArray(result.categories, 'name'),
		tools: strArray(meta.tools, 'name'),
		facets: {
			fips: meta.fips_compliant === true,
			stig: meta.stig_certified === true,
			enterprise: meta.els_available === true,
		},
	};
}

/**
 * Normalize a Hub search response into a catalog page. `from` echoes the requested offset
 * (the Hub response does not carry it back). Unusable results are dropped.
 */
export function dhiCatalogPage(body: Record<string, unknown> | null | undefined, from: number): DhiCatalogPage {
	const results = Array.isArray(body?.results) ? body!.results : [];
	return {
		total: Number(body?.total ?? 0) || 0,
		from,
		results: results.map((r) => dhiCatalogImage(r as Record<string, unknown>)).filter((r): r is DhiCatalogImage => r !== null),
	};
}
