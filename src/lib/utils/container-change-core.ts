// Turns the live container change stream into list refreshes: which actions change what a
// list shows, and one refresh per environment for a burst of events (a stop alone sends
// kill, die and stop). No store/$lib imports, unit-tested.

/** One container change as /api/container-events sends it. */
export interface ContainerChange {
	envId: number;
	containerId: string;
	action: string;
}

const LIST_ACTIONS = new Set([
	'create', 'destroy', 'start', 'stop', 'restart', 'pause', 'unpause', 'die', 'kill', 'rename', 'health_status'
]);

/**
 * Whether an action changes a container's row (state, health, name) or the list itself.
 * Health events carry their status after a colon ("health_status: unhealthy").
 */
export function affectsContainerList(action: string): boolean {
	return LIST_ACTIONS.has(action.split(':')[0].trim());
}

export interface Timers {
	set: (fn: () => void, ms: number) => unknown;
	clear: (handle: unknown) => void;
}

const realTimers: Timers = {
	set: (fn, ms) => setTimeout(fn, ms),
	clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
};

/**
 * Collects environment ids and calls `run` once with all of them, `delayMs` after the
 * first one of a burst arrives. `cancel` drops a pending burst.
 */
export function createEnvCoalescer(delayMs: number, run: (envIds: number[]) => void, timers: Timers = realTimers) {
	const pending = new Set<number>();
	let handle: unknown = null;
	return {
		push(envId: number) {
			pending.add(envId);
			if (handle !== null) return;
			handle = timers.set(() => {
				handle = null;
				const ids = [...pending];
				pending.clear();
				run(ids);
			}, delayMs);
		},
		cancel() {
			if (handle !== null) timers.clear(handle);
			handle = null;
			pending.clear();
		}
	};
}

/**
 * Like createEnvCoalescer, for views where one refresh is expensive: the first change after
 * a quiet spell runs once its burst settles (`settleMs`), later ones start at most every
 * `intervalMs`, and never while the previous refresh is still running - changes that
 * arrive meanwhile wait for the next.
 */
export function createEnvThrottle(
	intervalMs: number,
	run: (envIds: number[]) => Promise<unknown> | void,
	timers: Timers = realTimers,
	now: () => number = () => Date.now(),
	settleMs = 300
) {
	const pending = new Set<number>();
	let handle: unknown = null;
	let running = false;
	let lastStart = -Infinity;

	function schedule() {
		if (running || handle !== null || pending.size === 0) return;
		handle = timers.set(fire, Math.max(settleMs, lastStart + intervalMs - now()));
	}

	function fire() {
		handle = null;
		const ids = [...pending];
		pending.clear();
		running = true;
		lastStart = now();
		Promise.resolve()
			.then(() => run(ids))
			.catch(() => {})
			.finally(() => {
				running = false;
				schedule();
			});
	}

	return {
		push(envId: number) {
			pending.add(envId);
			schedule();
		},
		cancel() {
			if (handle !== null) timers.clear(handle);
			handle = null;
			pending.clear();
		}
	};
}
