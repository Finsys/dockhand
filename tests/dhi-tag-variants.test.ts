import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tagVariants, matchesTagFilter, filterTags, EMPTY_TAG_FILTER } from '../src/lib/utils/dhi-tag-variants.ts';

describe('tagVariants - parsing a DHI tag name (real dhi/python tag shapes)', () => {
	it('parses OS from the tag segments', () => {
		assert.equal(tagVariants('3-alpine').os, 'alpine');
		assert.equal(tagVariants('3-debian').os, 'debian');
		assert.equal(tagVariants('3-debian13').os, 'debian'); // debian13 counts as debian
		assert.equal(tagVariants('3').os, ''); // plain version tag has no OS
		assert.equal(tagVariants('3.13.18').os, '');
	});

	it('parses compliance (fips/stig) by exact segment', () => {
		assert.equal(tagVariants('3-debian-fips').fips, true);
		assert.equal(tagVariants('3-alpine-fips-dev').fips, true);
		assert.equal(tagVariants('3-debian-stig').stig, true);
		assert.equal(tagVariants('3-debian').fips, false);
	});

	it('parses enterprise (ent) and dev (dev/sfw)', () => {
		assert.equal(tagVariants('3-alpine-sfw-ent-dev').enterprise, true);
		assert.equal(tagVariants('3-alpine-sfw-ent-dev').dev, true);
		assert.equal(tagVariants('3-alpine-sfw-dev').dev, true); // sfw => dev
		assert.equal(tagVariants('3-debian').enterprise, false);
		assert.equal(tagVariants('3').dev, false);
	});

	it('matches by whole segment, not substring (a version like 3.13 is not "dev")', () => {
		assert.equal(tagVariants('3.13-alpine').dev, false);
		assert.equal(tagVariants('3.13-alpine').os, 'alpine');
	});
});

describe('matchesTagFilter', () => {
	it('an empty filter passes every tag', () => {
		for (const t of ['3', '3-alpine', '3-debian-fips', '3-alpine-sfw-ent-dev']) {
			assert.equal(matchesTagFilter(t, EMPTY_TAG_FILTER), true);
		}
	});

	it('filters by OS', () => {
		assert.equal(matchesTagFilter('3-alpine', { os: 'alpine', compliance: '', version: '' }), true);
		assert.equal(matchesTagFilter('3-debian', { os: 'alpine', compliance: '', version: '' }), false);
		assert.equal(matchesTagFilter('3', { os: 'alpine', compliance: '', version: '' }), false); // no OS -> excluded
	});

	it('filters by compliance', () => {
		assert.equal(matchesTagFilter('3-debian-fips', { os: '', compliance: 'fips', version: '' }), true);
		assert.equal(matchesTagFilter('3-debian', { os: '', compliance: 'fips', version: '' }), false);
		assert.equal(matchesTagFilter('3-debian-stig', { os: '', compliance: 'stig', version: '' }), true);
	});

	it('filters by version=ent (enterprise only)', () => {
		assert.equal(matchesTagFilter('3-alpine-sfw-ent-dev', { os: '', compliance: '', version: 'ent' }), true);
		assert.equal(matchesTagFilter('3-alpine-dev', { os: '', compliance: '', version: 'ent' }), false);
	});

	it('combines filters (AND)', () => {
		assert.equal(matchesTagFilter('3-alpine-fips-dev', { os: 'alpine', compliance: 'fips', version: '' }), true);
		assert.equal(matchesTagFilter('3-debian-fips', { os: 'alpine', compliance: 'fips', version: '' }), false);
	});
});

describe('filterTags', () => {
	const tags = ['3', '3-alpine', '3-alpine-fips-dev', '3-debian', '3-debian-fips', '3-alpine-sfw-ent-dev'];
	it('keeps only matching tags, in order', () => {
		assert.deepEqual(filterTags(tags, { os: 'alpine', compliance: '', version: '' }), ['3-alpine', '3-alpine-fips-dev', '3-alpine-sfw-ent-dev']);
		assert.deepEqual(filterTags(tags, { os: '', compliance: 'fips', version: '' }), ['3-alpine-fips-dev', '3-debian-fips']);
	});
	it('returns everything for an empty filter', () => {
		assert.deepEqual(filterTags(tags, EMPTY_TAG_FILTER), tags);
	});
});
