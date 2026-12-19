// Docker Hardened Image (DHI) status, read from an image's `com.docker.dhi.*` labels.
// Docker stamps these on its Hardened Images; the status is derived purely from the
// end-of-life date, so nothing here calls a registry or the daemon. Pure + unit-tested;
// the data (image.labels) is already on the images list, so no backend change is needed.

export type DhiStatus = 'hardened' | 'ending_soon' | 'end_of_life' | 'not_hardened';

export interface DhiInfo {
	/** The DHI image name, e.g. `dhi/aspnetcore` (from com.docker.dhi.name). */
	name: string;
	title: string;
	version: string;
	/** `YYYY-MM-DD`, or '' when the label is absent/empty. */
	endOfLifeDate: string;
	status: DhiStatus;
	/** The base distro, e.g. `wolfi` (''=unknown). */
	distro: string;
	/** The image's shell, or '' when it has no shell (a hardened image often ships none).
	 * `hasShellLabel` distinguishes "no shell" (label present, empty) from "unknown". */
	shell: string;
	hasShellLabel: boolean;
	/** The package manager, '' when none; `hasPackageManagerLabel` as for shell. */
	packageManager: string;
	hasPackageManagerLabel: boolean;
	/** Compliance tags from the comma-separated label, e.g. ['FIPS', 'STIG']. */
	compliance: string[];
	/** The Docker catalog URL for this image ('' when absent). */
	url: string;
	/** `YYYY-MM-DD` release date ('' when absent). */
	releaseDate: string;
	/** The image variant, e.g. `runtime` or `dev` ('' when absent). */
	variant: string;
	/** The image flavor ('' when absent). */
	flavor: string;
	/** The access tier, e.g. `public` or `enterprise` ('' when absent). */
	entitlement: string;
	/** The DHI build definition path, e.g. `image/python/debian-13/3.13` ('' when absent). */
	definition: string;
}

const LABEL_PREFIX = 'com.docker.dhi.';
// A hardened image is "ending soon" once its end-of-life is within this window.
const ENDING_SOON_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Parse an image's labels into DHI info, or null when the image is not a Docker Hardened
 * Image (no `com.docker.dhi.name` label). The status comes from `date.end-of-life`:
 * past -> end_of_life, within 30 days -> ending_soon, else hardened. A missing or
 * unparseable date leaves the image hardened but without a dated status (status stays
 * 'hardened', endOfLifeDate '').
 */
export function dhiInfo(labels: Record<string, string> | undefined | null, now: Date): DhiInfo | null {
	if (!labels) return null;
	const name = (labels[`${LABEL_PREFIX}name`] ?? '').trim();
	if (!name) return null;

	const label = (key: string) => (labels[`${LABEL_PREFIX}${key}`] ?? '').trim();
	const has = (key: string) => `${LABEL_PREFIX}${key}` in labels;
	const endOfLifeDate = label('date.end-of-life');

	let status: DhiStatus = 'hardened';
	// Parse YYYY-MM-DD as a UTC midnight; compare against today's UTC midnight so the
	// window does not drift with the viewer's local time of day.
	const eol = parseUtcDate(endOfLifeDate);
	if (eol !== null) {
		const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
		if (eol < today) status = 'end_of_life';
		else if (eol - today <= ENDING_SOON_MS) status = 'ending_soon';
		else status = 'hardened';
	}

	return {
		name,
		title: label('title'),
		version: label('version'),
		endOfLifeDate,
		status,
		distro: label('distro'),
		shell: label('shell'),
		hasShellLabel: has('shell'),
		packageManager: label('package-manager'),
		hasPackageManagerLabel: has('package-manager'),
		compliance: label('compliance').split(',').map((c) => c.trim()).filter(Boolean),
		url: label('url'),
		releaseDate: label('date.release'),
		variant: label('variant'),
		flavor: label('flavor'),
		entitlement: label('entitlement'),
		definition: label('definition'),
	};
}

/** Parse a strict `YYYY-MM-DD` to a UTC-midnight epoch ms, or null if it is not that shape. */
function parseUtcDate(value: string): number | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!m) return null;
	const year = Number(m[1]);
	const month = Number(m[2]);
	const day = Number(m[3]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return null;
	const ms = Date.UTC(year, month - 1, day);
	// Reject a rolled-over date (e.g. 2026-02-31 -> Mar 3): the parts must round-trip.
	const d = new Date(ms);
	if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
	return ms;
}

// Severity order for picking the worst status across a group of tags (the images list
// groups by repo name): a repo is shown at its most serious tag.
const SEVERITY: Record<DhiStatus, number> = {
	end_of_life: 3,
	ending_soon: 2,
	hardened: 1,
	not_hardened: 0,
};

/**
 * The worst (most serious) DHI status across a group's tags. 'not_hardened' when no tag
 * carries DHI labels. Used for the per-repo grid row and the list filter: a repo with any
 * end-of-life tag reads as end_of_life even if its other tags are still hardened.
 */
export function worstDhiStatus(infos: Array<DhiInfo | null>): DhiStatus {
	let worst: DhiStatus = 'not_hardened';
	for (const info of infos) {
		const s = info?.status ?? 'not_hardened';
		if (SEVERITY[s] > SEVERITY[worst]) worst = s;
	}
	return worst;
}

/**
 * The DhiInfo backing a group's worst status, for the row's badge tooltip and detail panel:
 * the first tag whose status equals `status` (tags are pre-sorted newest-first), or null when
 * none match (e.g. a not_hardened group). Paired with worstDhiStatus so the two can't drift.
 */
export function pickDhiInfoForStatus(infos: Array<DhiInfo | null>, status: DhiStatus): DhiInfo | null {
	return infos.find((i) => i?.status === status) ?? null;
}

/** The list filter for the images grid: 'all' plus the four DHI states. */
export type DhiFilter = 'all' | DhiStatus;

/** Whether a row (at its worst-across-tags status) passes the DHI filter. 'all' passes everything. */
export function matchesDhiFilter(rowStatus: DhiStatus, filter: DhiFilter): boolean {
	return filter === 'all' || rowStatus === filter;
}
