import { describe, expect, test } from 'bun:test';
import { liveStatusOf } from '../src/lib/utils/live-status-core';

describe('liveStatusOf', () => {
	test('no stream in use is idle, whatever the connected flags say', () => {
		expect(liveStatusOf([])).toBe('idle');
		expect(liveStatusOf([{ active: false, connected: true }, { active: false, connected: false }])).toBe('idle');
	});

	test('live only when every stream in use is connected', () => {
		expect(liveStatusOf([{ active: true, connected: true }, { active: false, connected: false }])).toBe('live');
		expect(liveStatusOf([{ active: true, connected: true }, { active: true, connected: true }])).toBe('live');
	});

	test('a stream in use that is not connected is connecting', () => {
		expect(liveStatusOf([{ active: true, connected: false }])).toBe('connecting');
		expect(liveStatusOf([{ active: true, connected: true }, { active: true, connected: false }])).toBe('connecting');
	});
});
