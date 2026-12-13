/** Docker events as the /api/events stream sends them; pure so they can be tested. */

export interface MappedDockerEvent {
	type: string;
	action: string;
	actor: { id: string; name: string; attributes: Record<string, string> };
	time: number;
	timeNano: string;
}

export function mapDockerEvent(event: any): MappedDockerEvent {
	return {
		type: event.Type,
		action: event.Action,
		actor: {
			id: event.Actor?.ID,
			name: event.Actor?.Attributes?.name || event.Actor?.Attributes?.image,
			attributes: event.Actor?.Attributes
		},
		time: event.time,
		timeNano: event.timeNano
	};
}

/** Split a newline-delimited JSON stream into whole lines; a partial line waits for the next chunk. */
export function createLineSplitter() {
	let buffer = '';
	return (chunk: string): string[] => {
		buffer += chunk;
		const lines = buffer.split('\n');
		buffer = lines.pop() ?? '';
		return lines.filter((l) => l.trim() !== '');
	};
}

/** Wait before reconnecting one environment's stream: 5s, doubling, at most 30s. */
export function eventsRetryDelayMs(attempt: number): number {
	return Math.min(30_000, 5_000 * 2 ** Math.max(0, attempt));
}
