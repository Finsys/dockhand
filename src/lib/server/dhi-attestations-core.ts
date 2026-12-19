// Parse the OCI referrers index and the in-toto attestation blobs that back a Docker
// Hardened Image into the "What's included" summary shown in the DHI browser. Pure: the
// server handler fetches the blobs (dhi.io, authed) and feeds the parsed JSON here, so
// nothing in this file touches the network or the registry credentials.

/** in-toto predicate types we read off the referrers index (annotation key below). */
export const PREDICATE = {
	vulnerabilities: 'https://scout.docker.com/vulnerabilities/v0.1',
	vex: 'https://openvex.dev/ns/v0.2.0',
	sbomCyclonedx: 'https://cyclonedx.org/bom/v1.6',
	sbomSpdx: 'https://spdx.dev/Document',
	slsa: 'https://slsa.dev/provenance/v1',
	secrets: 'https://scout.docker.com/secrets/v0.1',
	virus: 'https://scout.docker.com/virus/v0.1',
	changelog: 'https://docker.com/dhi/changelog/v0.1',
	sources: 'https://docker.com/dhi/source/v0.1',
} as const;

export const PREDICATE_ANNOTATION = 'in-toto.io/predicate-type';

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'unknown';

/** CVE counts by severity, deduplicated per CVE id at its worst-seen severity. */
export interface CveBuckets {
	critical: number;
	high: number;
	medium: number;
	low: number;
	unknown: number;
	total: number;
}

export interface VexSummary {
	affected: number;
	fixed: number;
	notAffected: number;
	underInvestigation: number;
}

/** The parsed supply-chain summary for one image tag. */
export interface DhiIncluded {
	/** Raw scanner CVE counts by severity (NOT VEX-filtered; VEX is reported separately below). */
	cves: CveBuckets;
	vex: VexSummary;
	sbom: { cyclonedx: boolean; spdx: boolean };
	/** SLSA build level (0 when no provenance; 3 for a Docker Hardened builder). */
	slsaLevel: number;
	scans: { secrets: boolean; virus: boolean };
	/** Whether a changelog attestation is attached. */
	changelog: boolean;
	/** Whether a build-sources attestation is attached (shown as "DHI image sources"). */
	sources: boolean;
}

/** The referrers index -> a map of predicate-type to the referring manifest's digest. */
export function referrerDigests(index: { manifests?: unknown } | null | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	const manifests = Array.isArray(index?.manifests) ? index!.manifests : [];
	for (const m of manifests as Array<Record<string, unknown>>) {
		const ann = (m?.annotations ?? {}) as Record<string, unknown>;
		const pt = String(ann[PREDICATE_ANNOTATION] ?? '').trim();
		const digest = String(m?.digest ?? '').trim();
		if (pt && digest && !(pt in out)) out[pt] = digest;
	}
	return out;
}

function normSeverity(value: unknown): Severity {
	const s = String(value ?? '').toLowerCase();
	if (s === 'critical' || s === 'high' || s === 'medium' || s === 'low') return s;
	return 'unknown';
}

/**
 * The set of CVE ids VEX marks `affected` (the only ones Docker Hub counts). The other
 * statuses (fixed / not_affected / under_investigation) are summarized but excluded from
 * the buckets. A statement's CVE id is its `vulnerability.name` or `.@id`.
 */
export function vexSummary(statement: { predicate?: unknown } | Record<string, unknown> | null | undefined): {
	summary: VexSummary;
	affectedIds: Set<string>;
} {
	const pred = ((statement as Record<string, unknown>)?.predicate ?? statement ?? {}) as Record<string, unknown>;
	const statements = Array.isArray(pred.statements) ? pred.statements : [];
	const summary: VexSummary = { affected: 0, fixed: 0, notAffected: 0, underInvestigation: 0 };
	const affectedIds = new Set<string>();
	for (const st of statements as Array<Record<string, unknown>>) {
		const status = String(st?.status ?? '').toLowerCase();
		const vuln = (st?.vulnerability ?? {}) as Record<string, unknown>;
		const id = String(vuln.name ?? vuln['@id'] ?? '').trim();
		if (status === 'affected') {
			summary.affected++;
			if (id) affectedIds.add(id);
		} else if (status === 'fixed') summary.fixed++;
		else if (status === 'not_affected') summary.notAffected++;
		else if (status === 'under_investigation') summary.underInvestigation++;
	}
	return { summary, affectedIds };
}

/**
 * CVE buckets from the scout-vulnerabilities predicate: each CVE id counted once at its
 * worst-seen severity across packages. These are the RAW scanned CVEs for the image.
 * (VEX uses a separate `DHI-...` id space, not the scout `CVE-...` ids, so the two cannot
 * be joined to produce an "affected-only" count client-side; VEX is reported on its own as
 * a status tally via vexSummary.)
 */
export function cveBuckets(vulnStatement: { predicate?: unknown } | unknown[] | null | undefined): CveBuckets {
	const pred = Array.isArray(vulnStatement)
		? vulnStatement
		: Array.isArray((vulnStatement as Record<string, unknown>)?.predicate)
			? ((vulnStatement as Record<string, unknown>).predicate as unknown[])
			: [];
	const worst = new Map<string, Severity>();
	const rank: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1, unknown: 0 };

	for (const entry of pred as Array<Record<string, unknown>>) {
		const vulns = Array.isArray(entry?.vulnerabilities) ? entry.vulnerabilities : [];
		for (const v of vulns as Array<Record<string, unknown>>) {
			const id = String(v?.source_id ?? '').trim();
			if (!id) continue;
			const sev = normSeverity((v?.cvss as Record<string, unknown>)?.severity);
			const prev = worst.get(id);
			if (!prev || rank[sev] > rank[prev]) worst.set(id, sev);
		}
	}

	const buckets: CveBuckets = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0, total: 0 };
	for (const sev of worst.values()) {
		buckets[sev]++;
		buckets.total++;
	}
	return buckets;
}

/** SLSA build level: 3 for a Docker Hardened Images builder, 1 for any other provenance. */
export function slsaLevel(statement: { predicate?: unknown } | Record<string, unknown> | null | undefined): number {
	const pred = ((statement as Record<string, unknown>)?.predicate ?? statement ?? {}) as Record<string, unknown>;
	const run = (pred.runDetails ?? {}) as Record<string, unknown>;
	const builder = (run.builder ?? {}) as Record<string, unknown>;
	const builderId = String(builder.id ?? '').toLowerCase();
	if (!pred.buildDefinition && !pred.runDetails) return 0;
	return builderId.includes('docker-hardened-images') ? 3 : 1;
}

/**
 * Assemble the full "What's included" summary from the already-fetched attestation blobs.
 * Each argument is the parsed in-toto statement JSON (or null when that attestation was
 * absent / failed to load). The CVE buckets are VEX-aware (affected only).
 */
export function dhiIncluded(blobs: {
	vulnerabilities?: unknown;
	vex?: unknown;
	sbomCyclonedx?: boolean;
	sbomSpdx?: boolean;
	slsa?: unknown;
	secrets?: boolean;
	virus?: boolean;
	changelog?: boolean;
	sources?: boolean;
}): DhiIncluded {
	const { summary: vex } = vexSummary(blobs.vex as Record<string, unknown>);
	return {
		cves: cveBuckets(blobs.vulnerabilities),
		vex,
		sbom: { cyclonedx: blobs.sbomCyclonedx === true, spdx: blobs.sbomSpdx === true },
		slsaLevel: slsaLevel(blobs.slsa as Record<string, unknown>),
		scans: { secrets: blobs.secrets === true, virus: blobs.virus === true },
		changelog: blobs.changelog === true,
		sources: blobs.sources === true,
	};
}
