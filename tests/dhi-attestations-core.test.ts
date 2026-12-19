import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	referrerDigests,
	vexSummary,
	cveBuckets,
	slsaLevel,
	dhiIncluded,
	PREDICATE,
	PREDICATE_ANNOTATION,
} from '../src/lib/server/dhi-attestations-core.ts';

// Shapes captured live from dhi.io/python:3.13 referrers (2026-12-13).
const referrerIndex = {
	manifests: [
		{ digest: 'sha256:vuln', artifactType: 'application/vnd.in-toto+json', annotations: { [PREDICATE_ANNOTATION]: PREDICATE.vulnerabilities } },
		{ digest: 'sha256:vex', annotations: { [PREDICATE_ANNOTATION]: PREDICATE.vex } },
		{ digest: 'sha256:slsa', annotations: { [PREDICATE_ANNOTATION]: PREDICATE.slsa } },
		{ digest: 'sha256:dup', annotations: { [PREDICATE_ANNOTATION]: PREDICATE.vex } }, // later dup ignored
	],
};

describe('referrerDigests - index -> predicate map', () => {
	it('maps each predicate-type to its first manifest digest', () => {
		const map = referrerDigests(referrerIndex);
		assert.equal(map[PREDICATE.vulnerabilities], 'sha256:vuln');
		assert.equal(map[PREDICATE.vex], 'sha256:vex'); // first wins, dup ignored
		assert.equal(map[PREDICATE.slsa], 'sha256:slsa');
	});
	it('is empty for a missing/empty index', () => {
		assert.deepEqual(referrerDigests(null), {});
		assert.deepEqual(referrerDigests({ manifests: [] }), {});
	});
});

// A VEX blob: 2 affected, 1 fixed, 1 not_affected, 1 under_investigation.
const vexBlob = {
	predicate: {
		statements: [
			{ status: 'affected', vulnerability: { name: 'CVE-1' } },
			{ status: 'affected', vulnerability: { name: 'CVE-2' } },
			{ status: 'fixed', vulnerability: { name: 'CVE-3' } },
			{ status: 'not_affected', vulnerability: { name: 'CVE-4' } },
			{ status: 'under_investigation', vulnerability: { name: 'CVE-5' } },
		],
	},
};

describe('vexSummary - status tally + affected id set', () => {
	it('counts each status and collects only the affected ids', () => {
		const { summary, affectedIds } = vexSummary(vexBlob);
		assert.deepEqual(summary, { affected: 2, fixed: 1, notAffected: 1, underInvestigation: 1 });
		assert.deepEqual([...affectedIds].sort(), ['CVE-1', 'CVE-2']);
	});
	it('reads an id from @id when name is absent', () => {
		const { affectedIds } = vexSummary({ predicate: { statements: [{ status: 'affected', vulnerability: { '@id': 'CVE-X' } }] } });
		assert.ok(affectedIds.has('CVE-X'));
	});
	it('is all-zero for a missing blob', () => {
		assert.deepEqual(vexSummary(null).summary, { affected: 0, fixed: 0, notAffected: 0, underInvestigation: 0 });
	});
});

// A scout-vulnerabilities blob: predicate is a LIST of {purl, vulnerabilities[]}.
// CVE-1 appears twice (medium then high) -> must count once at HIGH.
const vulnBlob = {
	predicate: [
		{ purl: 'pkg:deb/a', vulnerabilities: [{ source_id: 'CVE-1', cvss: { severity: 'MEDIUM' } }] },
		{ purl: 'pkg:deb/b', vulnerabilities: [
			{ source_id: 'CVE-1', cvss: { severity: 'HIGH' } }, // same CVE, higher severity
			{ source_id: 'CVE-2', cvss: { severity: 'CRITICAL' } },
			{ source_id: 'CVE-3', cvss: { severity: 'LOW' } }, // not VEX-affected
		] },
	],
};

describe('cveBuckets - deduplicated severity counts from scout-vulns', () => {
	it('counts each CVE once at its worst severity across packages', () => {
		const b = cveBuckets(vulnBlob);
		// CVE-1 appears medium then high -> counted once at HIGH; CVE-2 critical; CVE-3 low
		assert.deepEqual(b, { critical: 1, high: 1, medium: 0, low: 1, unknown: 0, total: 3 });
	});

	it('accepts a bare-list predicate (no wrapper) and maps an unknown severity', () => {
		const b = cveBuckets([{ purl: 'p', vulnerabilities: [{ source_id: 'CVE-9', cvss: { severity: 'WHAT' } }] }]);
		assert.deepEqual(b, { critical: 0, high: 0, medium: 0, low: 0, unknown: 1, total: 1 });
	});

	it('is all-zero for a missing blob', () => {
		assert.deepEqual(cveBuckets(null), { critical: 0, high: 0, medium: 0, low: 0, unknown: 0, total: 0 });
	});
});

describe('slsaLevel', () => {
	it('is 3 for a Docker Hardened Images builder', () => {
		assert.equal(slsaLevel({ predicate: { buildDefinition: {}, runDetails: { builder: { id: 'https://github.com/docker-hardened-images/definitions/actions/runs/1' } } } }), 3);
	});
	it('is 1 for any other provenance', () => {
		assert.equal(slsaLevel({ predicate: { buildDefinition: {}, runDetails: { builder: { id: 'https://ci.example.com/x' } } } }), 1);
	});
	it('is 0 when there is no provenance', () => {
		assert.equal(slsaLevel(null), 0);
		assert.equal(slsaLevel({ predicate: {} }), 0);
	});
});

describe('dhiIncluded - the full What is included summary', () => {
	it('assembles buckets (VEX-aware), vex tally, sbom/scan flags and slsa level', () => {
		const out = dhiIncluded({
			vulnerabilities: vulnBlob,
			vex: vexBlob,
			sbomCyclonedx: true,
			sbomSpdx: true,
			slsa: { predicate: { buildDefinition: {}, runDetails: { builder: { id: 'docker-hardened-images/x' } } } },
			secrets: true,
			virus: false,
			changelog: true,
			sources: true,
		});
		assert.deepEqual(out.cves, { critical: 1, high: 1, medium: 0, low: 1, unknown: 0, total: 3 });
		assert.deepEqual(out.vex, { affected: 2, fixed: 1, notAffected: 1, underInvestigation: 1 });
		assert.deepEqual(out.sbom, { cyclonedx: true, spdx: true });
		assert.equal(out.slsaLevel, 3);
		assert.deepEqual(out.scans, { secrets: true, virus: false });
		assert.equal(out.changelog, true);
		assert.equal(out.sources, true);
	});

	it('degrades cleanly when every attestation is absent', () => {
		const out = dhiIncluded({});
		assert.equal(out.cves.total, 0);
		assert.equal(out.slsaLevel, 0);
		assert.deepEqual(out.sbom, { cyclonedx: false, spdx: false });
		assert.deepEqual(out.scans, { secrets: false, virus: false });
		assert.equal(out.changelog, false);
		assert.equal(out.sources, false);
	});
});
