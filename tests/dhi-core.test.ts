import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dhiInfo, worstDhiStatus, pickDhiInfoForStatus, matchesDhiFilter, type DhiInfo, type DhiStatus } from '../src/lib/utils/dhi-core.ts';

const NOW = new Date('2026-06-15T09:30:00Z'); // today (UTC) = 2026-06-15
const labelsFor = (eol: string | null, extra: Record<string, string> = {}) => ({
	'com.docker.dhi.name': 'dhi/nginx',
	'com.docker.dhi.title': 'Hardened nginx',
	'com.docker.dhi.version': '1.27',
	...(eol === null ? {} : { 'com.docker.dhi.date.end-of-life': eol }),
	...extra,
});

describe('dhiInfo - is it a hardened image', () => {
	it('returns null when the DHI name label is absent', () => {
		assert.equal(dhiInfo({ 'org.opencontainers.image.title': 'nginx' }, NOW), null);
		assert.equal(dhiInfo({}, NOW), null);
		assert.equal(dhiInfo(null, NOW), null);
		assert.equal(dhiInfo(undefined, NOW), null);
	});

	it('returns null when the name label is present but blank', () => {
		assert.equal(dhiInfo({ 'com.docker.dhi.name': '   ' }, NOW), null);
	});

	it('reads name/title/version and trims them', () => {
		const info = dhiInfo(labelsFor('2027-01-01', { 'com.docker.dhi.name': '  dhi/aspnetcore  ' }), NOW);
		assert.equal(info?.name, 'dhi/aspnetcore');
		assert.equal(info?.title, 'Hardened nginx');
		assert.equal(info?.version, '1.27');
	});
});

describe('dhiInfo - status from the end-of-life date (today = 2026-06-15 UTC)', () => {
	const statusFor = (eol: string | null) => dhiInfo(labelsFor(eol), NOW)?.status;

	it('is end_of_life the day AFTER the eol date', () => {
		assert.equal(statusFor('2026-06-14'), 'end_of_life');
	});

	it('is ending_soon on the eol date itself (today, not yet past)', () => {
		assert.equal(statusFor('2026-06-15'), 'ending_soon');
	});

	it('is ending_soon exactly 30 days out (inclusive boundary)', () => {
		assert.equal(statusFor('2026-07-15'), 'ending_soon'); // +30 days
	});

	it('is hardened 31 days out (just past the window)', () => {
		assert.equal(statusFor('2026-07-16'), 'hardened'); // +31 days
	});

	it('is hardened far in the future', () => {
		assert.equal(statusFor('2030-01-01'), 'hardened');
	});

	it('stays hardened (dateless) when the eol label is missing', () => {
		const info = dhiInfo(labelsFor(null), NOW);
		assert.equal(info?.status, 'hardened');
		assert.equal(info?.endOfLifeDate, '');
	});

	it('stays hardened when the eol date is unparseable, and keeps the raw string', () => {
		for (const bad of ['soon', '2026/06/14', '2026-13-01', '2026-02-31', '']) {
			const info = dhiInfo(labelsFor(bad), NOW);
			assert.equal(info?.status, 'hardened', `"${bad}" should not yield a dated status`);
		}
		// The raw (even if unparseable, non-empty) string is preserved for display.
		assert.equal(dhiInfo(labelsFor('soon'), NOW)?.endOfLifeDate, 'soon');
	});

	// The window must not shift with the viewer's local time of day: a late-UTC "now" on
	// the eol date is still ending_soon, not already end_of_life.
	it('compares at UTC-midnight, not the current instant', () => {
		const lateToday = new Date('2026-06-15T23:59:59Z');
		assert.equal(dhiInfo(labelsFor('2026-06-15'), lateToday)?.status, 'ending_soon');
	});
});

describe('dhiInfo - the extra metadata labels for the detail panel', () => {
	it('reads distro, compliance (CSV), url, release date', () => {
		const info = dhiInfo(labelsFor('2027-01-01', {
			'com.docker.dhi.distro': 'wolfi',
			'com.docker.dhi.compliance': 'FIPS, STIG ,  ',
			'com.docker.dhi.url': 'https://hub.docker.com/r/dhi/nginx',
			'com.docker.dhi.date.release': '2026-01-01',
		}), NOW);
		assert.equal(info?.distro, 'wolfi');
		assert.deepEqual(info?.compliance, ['FIPS', 'STIG']); // trimmed, blanks dropped
		assert.equal(info?.url, 'https://hub.docker.com/r/dhi/nginx');
		assert.equal(info?.releaseDate, '2026-01-01');
	});

	it('distinguishes "no shell" (empty label present) from "unknown" (label absent)', () => {
		const noShell = dhiInfo(labelsFor('2027-01-01', { 'com.docker.dhi.shell': '' }), NOW);
		assert.equal(noShell?.shell, '');
		assert.equal(noShell?.hasShellLabel, true); // present-but-empty => "no shell"

		const unknownShell = dhiInfo(labelsFor('2027-01-01'), NOW);
		assert.equal(unknownShell?.shell, '');
		assert.equal(unknownShell?.hasShellLabel, false); // absent => unknown

		const withShell = dhiInfo(labelsFor('2027-01-01', { 'com.docker.dhi.shell': '/bin/sh' }), NOW);
		assert.equal(withShell?.shell, '/bin/sh');
		assert.equal(withShell?.hasShellLabel, true);
	});

	it('does the same present-vs-absent split for the package manager', () => {
		assert.equal(dhiInfo(labelsFor('2027-01-01', { 'com.docker.dhi.package-manager': '' }), NOW)?.hasPackageManagerLabel, true);
		assert.equal(dhiInfo(labelsFor('2027-01-01'), NOW)?.hasPackageManagerLabel, false);
		assert.equal(dhiInfo(labelsFor('2027-01-01', { 'com.docker.dhi.package-manager': 'apk' }), NOW)?.packageManager, 'apk');
	});

	it('defaults the extra fields to empty when their labels are absent', () => {
		const info = dhiInfo(labelsFor('2027-01-01'), NOW);
		assert.equal(info?.distro, '');
		assert.deepEqual(info?.compliance, []);
		assert.equal(info?.url, '');
		assert.equal(info?.releaseDate, '');
		assert.equal(info?.variant, '');
		assert.equal(info?.flavor, '');
		assert.equal(info?.entitlement, '');
		assert.equal(info?.definition, '');
	});

	// variant=runtime, entitlement=public and the definition path are the real
	// dhi.io/python:3.13 labels (captured 2026-12-13); flavor='slim' is a representative
	// non-empty value (the python image ships an empty flavor). Pins that we read each field.
	it('reads variant, flavor, entitlement and definition', () => {
		const info = dhiInfo(labelsFor('2029-10-31', {
			'com.docker.dhi.variant': 'runtime',
			'com.docker.dhi.flavor': 'slim',
			'com.docker.dhi.entitlement': 'public',
			'com.docker.dhi.definition': 'image/python/debian-13/3.13',
		}), NOW);
		assert.equal(info?.variant, 'runtime');
		assert.equal(info?.flavor, 'slim');
		assert.equal(info?.entitlement, 'public');
		assert.equal(info?.definition, 'image/python/debian-13/3.13');
	});
});

describe('worstDhiStatus - the per-repo (grouped) status', () => {
	const info = (status: DhiStatus): DhiInfo | null =>
		status === 'not_hardened'
			? null
			: {
					name: 'x', title: '', version: '', endOfLifeDate: '', status,
					distro: '', shell: '', hasShellLabel: false, packageManager: '',
					hasPackageManagerLabel: false, compliance: [], url: '', releaseDate: '',
					variant: '', flavor: '', entitlement: '', definition: '',
				};

	it('is not_hardened for an empty group or a group with no DHI tags', () => {
		assert.equal(worstDhiStatus([]), 'not_hardened');
		assert.equal(worstDhiStatus([null, null]), 'not_hardened');
	});

	it('picks the most serious status across the tags', () => {
		assert.equal(worstDhiStatus([info('hardened'), info('end_of_life'), info('hardened')]), 'end_of_life');
		assert.equal(worstDhiStatus([info('hardened'), info('ending_soon')]), 'ending_soon');
		assert.equal(worstDhiStatus([null, info('hardened')]), 'hardened');
	});

	it('orders end_of_life > ending_soon > hardened > not_hardened', () => {
		assert.equal(worstDhiStatus([info('ending_soon'), info('end_of_life')]), 'end_of_life');
		assert.equal(worstDhiStatus([info('not_hardened'), info('hardened')]), 'hardened');
	});

	describe('pickDhiInfoForStatus - the info backing the row status', () => {
		it('returns the first tag whose status matches', () => {
			const soon = { ...info('ending_soon')!, version: 'A' };
			const soon2 = { ...info('ending_soon')!, version: 'B' };
			assert.equal(pickDhiInfoForStatus([info('hardened'), soon, soon2], 'ending_soon')?.version, 'A');
		});
		it('is null when no tag matches (e.g. a not_hardened row)', () => {
			assert.equal(pickDhiInfoForStatus([info('hardened')], 'end_of_life'), null);
			assert.equal(pickDhiInfoForStatus([null, null], 'not_hardened'), null);
		});
	});
});

describe('matchesDhiFilter - the list filter predicate', () => {
	it("'all' passes every status", () => {
		for (const s of ['hardened', 'ending_soon', 'end_of_life', 'not_hardened'] as DhiStatus[]) {
			assert.equal(matchesDhiFilter(s, 'all'), true);
		}
	});
	it('a specific filter passes only the exact status', () => {
		assert.equal(matchesDhiFilter('hardened', 'hardened'), true);
		assert.equal(matchesDhiFilter('ending_soon', 'hardened'), false);
		assert.equal(matchesDhiFilter('end_of_life', 'end_of_life'), true);
		assert.equal(matchesDhiFilter('not_hardened', 'hardened'), false);
		assert.equal(matchesDhiFilter('hardened', 'not_hardened'), false);
	});
});
