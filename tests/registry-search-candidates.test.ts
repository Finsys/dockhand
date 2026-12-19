import { describe, test, expect } from 'bun:test';
import { directSearchCandidates } from '../src/lib/server/registry/search-candidates';

// A registry URL may carry the org/group the images live under (GitLab, Harbor). The
// direct lookup must try the term under that path, or a search for "app" finds nothing
// whenever the catalog is refused.
describe('directSearchCandidates', () => {
	test('a registry with an org path probes the term under it', () => {
		expect(directSearchCandidates('https://registry.example.com/group', 'app')).toEqual(['group/app']);
	});

	test('a nested org path and a trailing slash are kept as one prefix', () => {
		expect(directSearchCandidates('https://gitlab.example.com/group/sub/', 'app')).toEqual(['group/sub/app']);
	});

	test('a term already under the org path is probed as given, not prefixed twice', () => {
		expect(directSearchCandidates('https://registry.example.com/group', 'group/app')).toEqual(['group/app']);
	});

	test('a term with its own path under another org gets both candidates', () => {
		expect(directSearchCandidates('https://registry.example.com/group', 'other/app')).toEqual(['other/app', 'group/other/app']);
	});

	test('a term sharing only a prefix with the org is still prefixed', () => {
		expect(directSearchCandidates('https://registry.example.com/group', 'groupie/app')).toEqual(['groupie/app', 'group/groupie/app']);
	});

	test('a registry without an org path probes only a term that names a repo path', () => {
		expect(directSearchCandidates('https://registry.example.com', 'team/app')).toEqual(['team/app']);
		expect(directSearchCandidates('registry.example.com:5000', 'app')).toEqual([]);
	});
});
