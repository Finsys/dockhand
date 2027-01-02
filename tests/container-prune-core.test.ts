import { describe, expect, test } from 'bun:test';
import { buildContainerPruneFilters } from '../src/lib/server/container-prune-core';
import { PRUNE_KEEP_LABEL } from '../src/lib/server/image-prune-core';

const decode = (filters: string) => JSON.parse(decodeURIComponent(filters));

describe('buildContainerPruneFilters', () => {
	test('skips containers with the keep label', () => {
		const filters = buildContainerPruneFilters(true);
		expect(filters).not.toBeNull();
		expect(decode(filters!)).toEqual({ 'label!': [PRUNE_KEEP_LABEL] });
	});

	test('uses the Engine API key, not the CLI label!= form', () => {
		const f = decode(buildContainerPruneFilters(true)!);
		expect(Object.keys(f)).toEqual(['label!']);
		expect(f['label!']).toEqual(['dockhand.prune=false']);
	});

	test('no filter at all when protection is off', () => {
		expect(buildContainerPruneFilters(false)).toBeNull();
	});
});
