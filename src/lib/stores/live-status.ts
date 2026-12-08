import { derived } from 'svelte/store';
import { sseConnected, dockerEventsActive, scopedEventsActive, scopedEventsConnected } from '$lib/stores/events';
import { containerEventsActive, containerEventsConnected } from '$lib/stores/container-events';
import { liveStatusOf } from '$lib/utils/live-status-core';

/** Whether the live updates the current page relies on are flowing. */
export const liveStatus = derived(
	[dockerEventsActive, sseConnected, containerEventsActive, containerEventsConnected, scopedEventsActive, scopedEventsConnected],
	([da, dc, ca, cc, sa, sc]) =>
		liveStatusOf([{ active: da, connected: dc }, { active: ca, connected: cc }, { active: sa, connected: sc }])
);
