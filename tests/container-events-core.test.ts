import { describe, expect, test } from 'bun:test';
import { containerChangeFor, envsWithoutLiveEvents } from '../src/lib/server/container-events-core';

describe('containerChangeFor', () => {
	const event = { environmentId: 7, containerId: 'abc', action: 'stop', containerName: 'web' };

	test('sends environment, container and action, nothing else', () => {
		expect(containerChangeFor(event, null)).toEqual({ envId: 7, containerId: 'abc', action: 'stop' });
	});

	test('an environment the caller can see is sent', () => {
		expect(containerChangeFor(event, [3, 7])).not.toBeNull();
	});

	test('an environment the caller cannot see is dropped', () => {
		expect(containerChangeFor(event, [3, 70])).toBeNull();
		expect(containerChangeFor(event, [])).toBeNull();
	});

	test('an event without an environment is dropped', () => {
		expect(containerChangeFor({ ...event, environmentId: null }, null)).toBeNull();
		expect(containerChangeFor({ containerId: 'abc' }, null)).toBeNull();
	});
});

describe('envsWithoutLiveEvents', () => {
	const on = { disableMetrics: false, disableEvents: false };
	const envs = [
		{ id: 1, connectionType: 'socket', collectMetrics: true, collectActivity: true },
		{ id: 2, connectionType: 'direct', collectMetrics: false, collectActivity: false },
		{ id: 3, connectionType: 'direct', collectMetrics: true, collectActivity: false },
		{ id: 4, connectionType: 'direct', collectMetrics: false, collectActivity: true },
		{ id: 5, connectionType: 'hawser-edge', collectMetrics: false, collectActivity: false },
		{ id: 6, connectionType: 'hawser-standard', collectMetrics: null, collectActivity: null }
	];

	test('environments with event collection off poll, edge included, metrics do not matter', () => {
		expect(envsWithoutLiveEvents(envs, false, on)).toEqual([2, 3, 5]);
	});

	test('DISABLE_EVENTS makes every environment poll, edge included', () => {
		expect(envsWithoutLiveEvents(envs, false, { disableMetrics: false, disableEvents: true })).toEqual([1, 2, 3, 4, 5, 6]);
	});

	test('DISABLE_METRICS alone changes nothing for events', () => {
		expect(envsWithoutLiveEvents(envs, false, { disableMetrics: true, disableEvents: false })).toEqual([2, 3, 5]);
	});

	test('with the collector off, every collector environment polls', () => {
		expect(envsWithoutLiveEvents(envs, true, on)).toEqual([1, 2, 3, 4, 5, 6]);
	});

	test('an environment the caller cannot see is never named', () => {
		expect(envsWithoutLiveEvents(envs, true, on, [2, 4, 40])).toEqual([2, 4]);
		expect(envsWithoutLiveEvents(envs, true, on, [])).toEqual([]);
		expect(envsWithoutLiveEvents(envs, true, on, null)).toEqual([1, 2, 3, 4, 5, 6]);
	});

	test('an edge agent with activity on pushes its own events, collector or not', () => {
		const edgeOn = { id: 7, connectionType: 'hawser-edge', collectMetrics: true, collectActivity: true };
		expect(envsWithoutLiveEvents([edgeOn], true, on)).toEqual([]);
		expect(envsWithoutLiveEvents([edgeOn], false, { disableMetrics: true, disableEvents: false })).toEqual([]);
		expect(envsWithoutLiveEvents([edgeOn], false, { disableMetrics: false, disableEvents: true })).toEqual([7]);
	});
});
