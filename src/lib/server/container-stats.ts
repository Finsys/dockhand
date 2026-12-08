/**
 * Resolve to `fallback` when the promise takes longer than `ms`.
 *
 * The timer is cleared once the race settles. Without that, sampling a stack of
 * thirty containers leaves thirty timers holding the event loop for the full
 * timeout after the answer has already been sent.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | null = null;
	const timeout = new Promise<T>((resolve) => {
		timer = setTimeout(() => resolve(fallback), ms);
	});
	return Promise.race([promise, timeout]).finally(() => {
		if (timer !== null) clearTimeout(timer);
	});
}
