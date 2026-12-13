// @ts-expect-error -- bun:test is a runtime built-in with no types installed
import { describe, test, expect } from 'bun:test';
import { setTopContainers, getTopContainers, clearEnvironmentMetrics } from '../src/lib/server/metrics-store';

const list = [{ id: 'a', name: 'web', displayName: 'Web', cpuPercent: 12.5, memoryPercent: 3 }];

describe('collector top containers', () => {
	test('a report within the age limit is returned', () => {
		setTopContainers(901, list, 1_000);
		expect(getTopContainers(901, 90_000, 91_000)).toEqual(list);
	});

	test('a report older than the limit is not used (stalled or disabled collector)', () => {
		setTopContainers(902, list, 1_000);
		expect(getTopContainers(902, 90_000, 91_001)).toBeNull();
	});

	test('an environment with no report returns null', () => {
		expect(getTopContainers(903, 90_000, 1_000)).toBeNull();
	});

	test('a newer report replaces the older one', () => {
		setTopContainers(904, list, 1_000);
		const newer = [{ ...list[0], cpuPercent: 99 }];
		setTopContainers(904, newer, 2_000);
		expect(getTopContainers(904, 90_000, 2_000)).toEqual(newer);
	});

	test('clearing an environment drops its report', () => {
		setTopContainers(905, list, 1_000);
		clearEnvironmentMetrics(905);
		expect(getTopContainers(905, 90_000, 1_000)).toBeNull();
	});
});
