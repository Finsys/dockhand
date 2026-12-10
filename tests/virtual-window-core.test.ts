// @ts-expect-error -- bun:test is a runtime built-in with no types installed
import { describe, test, expect } from 'bun:test';
import { buildOffsets, visibleRange } from '../src/lib/components/data-grid/virtual-window-core';

describe('buildOffsets', () => {
	test('prefix sums with the total at the end', () => {
		expect(buildOffsets([10, 20, 30])).toEqual([0, 10, 30, 60]);
		expect(buildOffsets([])).toEqual([0]);
	});
});

describe('visibleRange', () => {
	const offsets = buildOffsets(new Array(1000).fill(30));

	test('top of the list', () => {
		expect(visibleRange(offsets, 0, 300, 0)).toEqual({ start: 0, end: 11 });
	});

	test('scrolled into the middle, with overscan', () => {
		expect(visibleRange(offsets, 3000, 300, 60)).toEqual({ start: 98, end: 113 });
	});

	test('the window size does not grow with the row count', () => {
		const big = buildOffsets(new Array(100_000).fill(30));
		const r = visibleRange(big, 1_500_000, 600, 300);
		expect(r.end - r.start).toBeLessThan(45);
	});

	test('rows of different heights', () => {
		const o = buildOffsets([30, 100, 30, 30]);
		expect(visibleRange(o, 40, 10, 0)).toEqual({ start: 1, end: 2 });
		expect(visibleRange(o, 129, 2, 0)).toEqual({ start: 1, end: 3 });
	});

	test('scrolled past the end clamps to the last row', () => {
		expect(visibleRange(buildOffsets([30, 30]), 5000, 300, 0)).toEqual({ start: 1, end: 2 });
	});

	test('empty list', () => {
		expect(visibleRange([0], 0, 300, 100)).toEqual({ start: 0, end: 0 });
	});

	test('a larger overscan widens the window on both sides (fast-scroll buffer)', () => {
		const vp = 300;
		const one = visibleRange(offsets, 3000, vp, vp); // one viewport each side
		const two = visibleRange(offsets, 3000, vp, vp * 2); // two viewports each side
		expect(two.start).toBeLessThan(one.start); // reaches further up
		expect(two.end).toBeGreaterThan(one.end); // and further down
		// two-viewport overscan spans ~5 viewports of rows (above + visible + below).
		const rowsPerViewport = vp / 30;
		expect(two.end - two.start).toBeGreaterThanOrEqual(5 * rowsPerViewport);
	});
});
