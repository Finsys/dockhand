import { describe, expect, test } from 'bun:test';
import { collectionFor, collectionSwitches, collectorAction } from '../src/lib/server/collection-flags-core';

describe('collectionSwitches', () => {
	test('only the exact string true disables', () => {
		expect(collectionSwitches({ DISABLE_METRICS: 'true', DISABLE_EVENTS: 'true' })).toEqual({ disableMetrics: true, disableEvents: true });
		expect(collectionSwitches({ DISABLE_METRICS: '1', DISABLE_EVENTS: 'TRUE' })).toEqual({ disableMetrics: false, disableEvents: false });
		expect(collectionSwitches({})).toEqual({ disableMetrics: false, disableEvents: false });
	});
});

describe('collectionFor', () => {
	const none = { disableMetrics: false, disableEvents: false };

	test('an environment collects both by default', () => {
		expect(collectionFor({}, none)).toEqual({ metrics: true, events: true });
		expect(collectionFor({ collectMetrics: null, collectActivity: null }, none)).toEqual({ metrics: true, events: true });
	});

	test('each environment toggle turns off only its own loop', () => {
		expect(collectionFor({ collectMetrics: false }, none)).toEqual({ metrics: false, events: true });
		expect(collectionFor({ collectActivity: false }, none)).toEqual({ metrics: true, events: false });
	});

	test('DISABLE_METRICS and DISABLE_EVENTS each turn off only their own loop', () => {
		expect(collectionFor({}, { disableMetrics: true, disableEvents: false })).toEqual({ metrics: false, events: true });
		expect(collectionFor({}, { disableMetrics: false, disableEvents: true })).toEqual({ metrics: true, events: false });
	});

	test('an env var wins over an environment that has the loop on', () => {
		expect(collectionFor({ collectMetrics: true, collectActivity: true }, { disableMetrics: true, disableEvents: true })).toEqual({ metrics: false, events: false });
	});
});

describe('collectorAction', () => {
	test('an environment with anything to collect is configured', () => {
		expect(collectorAction({}, false)).toBe('configure');
		expect(collectorAction({ collectMetrics: false }, true)).toBe('configure');
		expect(collectorAction({ collectActivity: false }, true)).toBe('configure');
	});

	test('turning both toggles off removes a running environment from the worker', () => {
		expect(collectorAction({ collectMetrics: false, collectActivity: false }, true)).toBe('remove');
	});

	test('an environment with both toggles off that is not running is left alone', () => {
		expect(collectorAction({ collectMetrics: false, collectActivity: false }, false)).toBe('none');
	});
});

