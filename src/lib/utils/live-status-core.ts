// The header "Live" indicator across the live streams a page uses. No store imports, tested.

export type LiveStatus = 'idle' | 'connecting' | 'live';

/** idle: no page listens to a stream; live: every stream in use is connected. */
export function liveStatusOf(streams: readonly { active: boolean; connected: boolean }[]): LiveStatus {
	const inUse = streams.filter((s) => s.active);
	if (inUse.length === 0) return 'idle';
	return inUse.every((s) => s.connected) ? 'live' : 'connecting';
}
