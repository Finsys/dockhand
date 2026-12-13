import { describe, expect, test } from 'bun:test';
import { affectsContainerList, createEnvCoalescer, createEnvThrottle, type Timers } from '../src/lib/utils/container-change-core';

describe('affectsContainerList', () => {
	test('state, health and name changes refresh the list', () => {
		for (const a of ['create', 'destroy', 'start', 'stop', 'restart', 'pause', 'unpause', 'die', 'kill', 'rename', 'health_status']) {
			expect(affectsContainerList(a)).toBe(true);
		}
	});

	test('a health transition as the collector and Hawser report it refreshes the list', () => {
		expect(affectsContainerList('health_status: unhealthy')).toBe(true);
		expect(affectsContainerList('health_status: healthy')).toBe(true);
		expect(affectsContainerList('exec_start: sh -c date')).toBe(false);
	});

	test('actions that leave the row as it is do not', () => {
		for (const a of ['exec_start', 'exec_die', 'attach', 'detach', 'update', 'oom', '', 'STOP']) {
			expect(affectsContainerList(a)).toBe(false);
		}
	});
});

function fakeTimers() {
	const queue: { fn: () => void; ms: number; h: number }[] = [];
	let next = 1;
	const timers: Timers = {
		set: (fn, ms) => { const h = next++; queue.push({ fn, ms, h }); return h; },
		clear: (h) => { const i = queue.findIndex((q) => q.h === h); if (i >= 0) queue.splice(i, 1); }
	};
	return { timers, queue, fire: () => queue.splice(0).forEach((q) => q.fn()) };
}

describe('createEnvCoalescer', () => {
	test('a burst of events runs once with each environment once', () => {
		const t = fakeTimers();
		const runs: number[][] = [];
		const c = createEnvCoalescer(300, (ids) => runs.push(ids), t.timers);
		c.push(1); c.push(1); c.push(2); c.push(1);
		expect(t.queue).toHaveLength(1);
		expect(t.queue[0].ms).toBe(300);
		expect(runs).toEqual([]);
		t.fire();
		expect(runs).toEqual([[1, 2]]);
	});

	test('a new burst after a run schedules again', () => {
		const t = fakeTimers();
		const runs: number[][] = [];
		const c = createEnvCoalescer(300, (ids) => runs.push(ids), t.timers);
		c.push(1); t.fire();
		c.push(3); t.fire();
		expect(runs).toEqual([[1], [3]]);
	});

	test('cancel drops a pending burst', () => {
		const t = fakeTimers();
		const runs: number[][] = [];
		const c = createEnvCoalescer(300, (ids) => runs.push(ids), t.timers);
		c.push(1); c.cancel();
		expect(t.queue).toHaveLength(0);
		c.push(2); t.fire();
		expect(runs).toEqual([[2]]);
	});
});

describe('createEnvThrottle', () => {
	const settle = () => new Promise((r) => setTimeout(r, 0));

	test('the first change after a quiet spell runs once its burst settles, in one refresh', async () => {
		const t = fakeTimers();
		const runs: number[][] = [];
		const c = createEnvThrottle(1500, (ids) => { runs.push(ids); }, t.timers, () => 10_000);
		// A docker stop sends kill, die and stop within milliseconds.
		c.push(4); c.push(4); c.push(4);
		expect(t.queue).toHaveLength(1);
		expect(t.queue[0].ms).toBe(300);
		t.fire();
		await settle();
		expect(runs).toEqual([[4]]);
	});

	test('later changes wait out the interval and arrive together, each env once', async () => {
		const t = fakeTimers();
		let clock = 10_000;
		const runs: number[][] = [];
		const c = createEnvThrottle(1500, (ids) => { runs.push(ids); }, t.timers, () => clock);
		c.push(1); t.fire(); await settle();
		clock += 200;
		c.push(2); c.push(3); c.push(2);
		expect(t.queue).toHaveLength(1);
		expect(t.queue[0].ms).toBe(1300);
		clock += 1300; t.fire(); await settle();
		expect(runs).toEqual([[1], [2, 3]]);
	});

	test('nothing starts while a refresh is still running; what came meanwhile runs after it', async () => {
		const t = fakeTimers();
		let clock = 10_000;
		let finish!: () => void;
		const runs: number[][] = [];
		const c = createEnvThrottle(1500, (ids) => { runs.push(ids); return new Promise<void>((r) => { finish = r; }); }, t.timers, () => clock);
		c.push(1); t.fire(); await settle();
		clock += 5000;
		c.push(2);
		expect(t.queue).toHaveLength(0);
		finish(); await settle();
		expect(t.queue).toHaveLength(1);
		t.fire(); await settle();
		expect(runs).toEqual([[1], [2]]);
	});

	test('a failing refresh does not stop later ones', async () => {
		const t = fakeTimers();
		let clock = 10_000;
		const runs: number[][] = [];
		const c = createEnvThrottle(1500, (ids) => { runs.push(ids); return Promise.reject(new Error('down')); }, t.timers, () => clock);
		c.push(1); t.fire(); await settle();
		clock += 2000;
		c.push(2); t.fire(); await settle();
		expect(runs).toEqual([[1], [2]]);
	});

	test('cancel drops what is waiting, and later changes still run', async () => {
		const t = fakeTimers();
		const runs: number[][] = [];
		const c = createEnvThrottle(1500, (ids) => { runs.push(ids); }, t.timers, () => 10_000);
		c.push(1); c.cancel();
		expect(t.queue).toHaveLength(0);
		await settle();
		expect(runs).toEqual([]);
		c.push(2);
		expect(t.queue).toHaveLength(1);
		t.fire(); await settle();
		expect(runs).toEqual([[2]]);
	});
});

