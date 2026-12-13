// @ts-expect-error -- bun:test is a runtime built-in with no types installed
import { describe, test, expect } from 'bun:test';
import { mapDockerEvent, createLineSplitter, eventsRetryDelayMs } from '../src/lib/server/docker-events-core';

describe('mapDockerEvent', () => {
	test('a volume event as the Docker API sends it', () => {
		const raw = {
			Type: 'volume',
			Action: 'create',
			Actor: { ID: 'mt-evtest', Attributes: { driver: 'local' } },
			time: 1796476000,
			timeNano: '1796476000123456789'
		};
		expect(mapDockerEvent(raw)).toEqual({
			type: 'volume',
			action: 'create',
			actor: { id: 'mt-evtest', name: undefined, attributes: { driver: 'local' } },
			time: 1796476000,
			timeNano: '1796476000123456789'
		});
	});

	test('a container is named by its name, an image event by the image', () => {
		expect(mapDockerEvent({ Type: 'container', Action: 'stop', Actor: { ID: 'c1', Attributes: { name: 'web', image: 'nginx' } } }).actor.name).toBe('web');
		expect(mapDockerEvent({ Type: 'image', Action: 'pull', Actor: { ID: 'sha', Attributes: { image: 'nginx:1' } } }).actor.name).toBe('nginx:1');
	});
});

describe('createLineSplitter', () => {
	test('a line split across chunks comes out whole, once', () => {
		const split = createLineSplitter();
		expect(split('{"Type":"vol')).toEqual([]);
		expect(split('ume"}\n{"Type":"net')).toEqual(['{"Type":"volume"}']);
		expect(split('work"}\n')).toEqual(['{"Type":"network"}']);
	});

	test('several lines in one chunk, blank lines dropped', () => {
		const split = createLineSplitter();
		expect(split('a\n\nb\n  \nc')).toEqual(['a', 'b']);
		expect(split('\n')).toEqual(['c']);
	});

	test('two splitters do not share a buffer (one per environment)', () => {
		const a = createLineSplitter();
		const b = createLineSplitter();
		a('half-a');
		expect(b('whole-b\n')).toEqual(['whole-b']);
		expect(a('-done\n')).toEqual(['half-a-done']);
	});
});

describe('eventsRetryDelayMs', () => {
	test('backs off from 5s and never waits more than 30s', () => {
		expect([0, 1, 2, 3, 10].map(eventsRetryDelayMs)).toEqual([5000, 10000, 20000, 30000, 30000]);
	});
});
