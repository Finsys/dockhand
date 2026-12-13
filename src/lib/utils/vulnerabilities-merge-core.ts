/**
 * Pure helpers for the multi-environment vulnerabilities view. The server fans out the
 * existing per-environment vulnerability functions, then these merge the per-env findings,
 * summaries and filter options into one set. Kept pure (no db/cache import) so the merge
 * logic is unit-tested on its own.
 */

import { scopedRowKey } from './scoped-fetch-core';
import type { Finding, VulnerabilitySummary } from './vulnerability';

/** Per-environment filter-dropdown values (image/container/stack names). */
export interface VulnOptions {
	images: string[];
	containers: string[];
	stacks: string[];
}

/**
 * Tag each of one environment's findings with its env and an env-qualified key, so the
 * same CVE/package on two hosts stays a distinct row and the grid keyField is unique.
 */
export function tagFindingsWithEnv(findings: Finding[], envId: number, envName: string): Finding[] {
	return findings.map((f) => ({
		...f,
		envId,
		envName,
		key: scopedRowKey(envId, f.key)
	}));
}

/** Sum per-environment severity summaries into one. imagesScanned/totalImages add up too. */
export function sumSummaries(summaries: VulnerabilitySummary[]): VulnerabilitySummary {
	const out: VulnerabilitySummary = {
		total: 0, critical: 0, high: 0, medium: 0, low: 0, imagesScanned: 0, totalImages: 0
	};
	for (const s of summaries) {
		out.total += s.total;
		out.critical += s.critical;
		out.high += s.high;
		out.medium += s.medium;
		out.low += s.low;
		out.imagesScanned += s.imagesScanned;
		out.totalImages += s.totalImages;
	}
	return out;
}

/** Union the per-environment filter options, de-duped and sorted, so a dropdown covers every env. */
export function unionOptions(all: VulnOptions[]): VulnOptions {
	const merge = (key: keyof VulnOptions) =>
		[...new Set(all.flatMap((o) => o[key]))].sort((a, b) => a.localeCompare(b));
	return { images: merge('images'), containers: merge('containers'), stacks: merge('stacks') };
}
