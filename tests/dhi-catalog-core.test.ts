import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { repoFromSlug, dhiCatalogImage, dhiCatalogPage } from '../src/lib/utils/dhi-catalog-core.ts';
import { isDhiRegistry } from '../src/lib/utils/dhi-registry.ts';

describe('isDhiRegistry - host detection', () => {
	it('matches dhi.io with or without a scheme or path', () => {
		assert.equal(isDhiRegistry('https://dhi.io'), true);
		assert.equal(isDhiRegistry('dhi.io'), true);
		assert.equal(isDhiRegistry('https://dhi.io/catalog/python'), true);
		assert.equal(isDhiRegistry('https://sub.dhi.io'), true);
	});
	it('does not match Docker Hub, other registries, or a lookalike host', () => {
		assert.equal(isDhiRegistry('https://hub.docker.com'), false);
		assert.equal(isDhiRegistry('https://registry.example.com'), false);
		assert.equal(isDhiRegistry('https://notdhi.io'), false); // suffix must be a dot-boundary
		assert.equal(isDhiRegistry('https://dhi.io.evil.com'), false);
	});
	it('is false for empty or unparseable input', () => {
		assert.equal(isDhiRegistry(''), false);
		assert.equal(isDhiRegistry(null), false);
		assert.equal(isDhiRegistry('::::'), false);
	});
});

// A representative Hub search result (hub.docker.com/api/search/v4/?badges=hardened),
// trimmed to the fields the grid reads (captured from dhi/python, 2026-12-13).
const pythonResult = {
	slug: 'dhi/python',
	name: 'Python',
	short_description: 'Python is an interpreted language.',
	logo_url: { small: 'https://cdn/logo-small', large: 'https://cdn/logo-large' },
	pull_count: '50M+',
	raw_pull_count: 56328643,
	architectures: [
		{ name: 'amd64', label: 'x86-64' },
		{ name: 'arm64', label: 'ARM 64' },
	],
	categories: [{ slug: 'langs', name: 'Languages & frameworks' }],
	additional_metadata: {
		els_available: true,
		fips_compliant: true,
		stig_certified: true,
		tools: [{ name: 'python', description: 'interpreter' }, { name: 'pip', description: 'installer' }],
	},
};

describe('repoFromSlug - the dhi.io pull repo', () => {
	it('strips the dhi/ publisher prefix', () => {
		assert.equal(repoFromSlug('dhi/python'), 'python');
		assert.equal(repoFromSlug('dhi/eclipse-temurin'), 'eclipse-temurin');
	});
	it('leaves a slug without the prefix unchanged, and trims', () => {
		assert.equal(repoFromSlug('python'), 'python');
		assert.equal(repoFromSlug('  dhi/node  '), 'node');
	});
});

describe('dhiCatalogImage - normalizing one search result', () => {
	it('reads every grid field and derives repo + facets', () => {
		const img = dhiCatalogImage(pythonResult);
		assert.ok(img);
		assert.equal(img.slug, 'dhi/python');
		assert.equal(img.repo, 'python');
		assert.equal(img.name, 'Python');
		assert.equal(img.description, 'Python is an interpreted language.');
		assert.equal(img.logoUrl, 'https://cdn/logo-small'); // prefers small
		assert.equal(img.pullCount, '50M+');
		assert.equal(img.rawPullCount, 56328643);
		assert.deepEqual(img.architectures, ['x86-64', 'ARM 64']);
		assert.deepEqual(img.categories, ['Languages & frameworks']);
		assert.deepEqual(img.tools, ['python', 'pip']);
		assert.deepEqual(img.facets, { fips: true, stig: true, enterprise: true });
	});

	it('returns null when there is no slug', () => {
		assert.equal(dhiCatalogImage({ name: 'x' }), null);
		assert.equal(dhiCatalogImage({}), null);
		assert.equal(dhiCatalogImage(null), null);
	});

	it('falls back to the large logo, then to empty', () => {
		assert.equal(dhiCatalogImage({ slug: 'dhi/a', logo_url: { large: 'L' } })?.logoUrl, 'L');
		assert.equal(dhiCatalogImage({ slug: 'dhi/a' })?.logoUrl, '');
	});

	it('defaults facets to false and arrays to empty when metadata is absent', () => {
		const img = dhiCatalogImage({ slug: 'dhi/bare' });
		assert.ok(img);
		assert.deepEqual(img.facets, { fips: false, stig: false, enterprise: false });
		assert.deepEqual(img.architectures, []);
		assert.deepEqual(img.tools, []);
		assert.equal(img.name, 'dhi/bare'); // name falls back to slug
		assert.equal(img.rawPullCount, 0);
	});

	it('treats a non-boolean facet value as false (only === true counts)', () => {
		const img = dhiCatalogImage({ slug: 'dhi/a', additional_metadata: { fips_compliant: 'yes', els_available: 1 } });
		assert.deepEqual(img?.facets, { fips: false, stig: false, enterprise: false });
	});
});

describe('dhiCatalogPage - normalizing a search response', () => {
	it('shapes total/from/results and drops unusable rows', () => {
		const page = dhiCatalogPage({ total: 812, results: [pythonResult, { name: 'no-slug' }, { slug: 'dhi/node', name: 'Node' }] }, 10);
		assert.equal(page.total, 812);
		assert.equal(page.from, 10);
		assert.equal(page.results.length, 2); // the slug-less row is dropped
		assert.deepEqual(page.results.map((r) => r.repo), ['python', 'node']);
	});

	it('is an empty page for an empty or missing body', () => {
		assert.deepEqual(dhiCatalogPage({ total: 0, results: [] }, 0), { total: 0, from: 0, results: [] });
		assert.deepEqual(dhiCatalogPage(null, 0), { total: 0, from: 0, results: [] });
	});
});
