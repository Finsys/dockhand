// Windowing over rows of varying, measured height: prefix offsets + the visible range.

/** offsets[i] = top of entry i; offsets[n] = total height. */
export function buildOffsets(heights: readonly number[]): number[] {
	const out = new Array<number>(heights.length + 1);
	out[0] = 0;
	for (let i = 0; i < heights.length; i++) out[i + 1] = out[i] + heights[i];
	return out;
}

/** Index of the entry containing `y` (clamped to the last entry). */
function entryAt(offsets: readonly number[], y: number): number {
	let lo = 0;
	let hi = offsets.length - 2;
	if (hi < 0) return 0;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (offsets[mid] <= y) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}

/** Entries [start, end) intersecting the viewport widened by `overscan` px on both sides. */
export function visibleRange(
	offsets: readonly number[],
	scrollTop: number,
	viewportHeight: number,
	overscan: number
): { start: number; end: number } {
	const n = offsets.length - 1;
	if (n <= 0) return { start: 0, end: 0 };
	const start = entryAt(offsets, Math.max(0, scrollTop - overscan));
	const end = Math.min(n, entryAt(offsets, scrollTop + viewportHeight + overscan) + 1);
	return { start, end };
}
