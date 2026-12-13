import { describe, test, expect } from 'bun:test';
import { tagFindingsWithEnv, sumSummaries, unionOptions } from '../src/lib/utils/vulnerabilities-merge-core';
import { scopedRowKey } from '../src/lib/utils/scoped-fetch-core';
import type { Finding, VulnerabilitySummary } from '../src/lib/utils/vulnerability';

function finding(over: Partial<Finding> = {}): Finding {
	return {
		key: 'nginx:latest|openssl|CVE-1',
		cve: 'CVE-1',
		package: 'openssl',
		severity: 'high',
		installedVersion: '1.0',
		fixedVersion: '1.1',
		imageId: 'sha256:a',
		imageName: 'nginx:latest',
		...over
	};
}

function summary(over: Partial<VulnerabilitySummary> = {}): VulnerabilitySummary {
	return { total: 0, critical: 0, high: 0, medium: 0, low: 0, imagesScanned: 0, totalImages: 0, ...over };
}

describe('tagFindingsWithEnv', () => {
	test('tags each finding with its env and an env-qualified key', () => {
		const [f] = tagFindingsWithEnv([finding()], 55, 'direct-218');
		expect(f.envId).toBe(55);
		expect(f.envName).toBe('direct-218');
		expect(f.key).toBe(scopedRowKey(55, 'nginx:latest|openssl|CVE-1'));
	});

	test('the same finding in two environments gets two distinct keys', () => {
		const a = tagFindingsWithEnv([finding()], 1, 'local')[0];
		const b = tagFindingsWithEnv([finding()], 2, 'other')[0];
		expect(a.key).not.toBe(b.key);
	});

	test('does not mutate the input finding', () => {
		const input = finding();
		tagFindingsWithEnv([input], 9, 'x');
		expect(input.envId).toBeUndefined();
		expect(input.key).toBe('nginx:latest|openssl|CVE-1');
	});
});

describe('sumSummaries', () => {
	test('adds every count across environments', () => {
		const merged = sumSummaries([
			summary({ total: 3, critical: 1, high: 2, imagesScanned: 4, totalImages: 5 }),
			summary({ total: 2, medium: 1, low: 1, imagesScanned: 1, totalImages: 3 })
		]);
		expect(merged).toEqual(summary({ total: 5, critical: 1, high: 2, medium: 1, low: 1, imagesScanned: 5, totalImages: 8 }));
	});

	test('empty list is a zeroed summary', () => {
		expect(sumSummaries([])).toEqual(summary());
	});
});

describe('unionOptions', () => {
	test('unions, de-dupes and sorts each option list', () => {
		const merged = unionOptions([
			{ images: ['nginx', 'redis'], containers: ['web'], stacks: ['front'] },
			{ images: ['redis', 'alpine'], containers: ['web', 'db'], stacks: [] }
		]);
		expect(merged.images).toEqual(['alpine', 'nginx', 'redis']);
		expect(merged.containers).toEqual(['db', 'web']);
		expect(merged.stacks).toEqual(['front']);
	});

	test('empty list yields empty option lists', () => {
		expect(unionOptions([])).toEqual({ images: [], containers: [], stacks: [] });
	});
});
