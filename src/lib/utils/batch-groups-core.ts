// Splits a batch selection into one request per environment, for the multi-environment
// views; a selection without environments stays one request. No store imports, tested.

export interface BatchItem {
	id: string;
	name: string;
	envId?: number;
	envName?: string;
}

/** The key an item's progress is tracked under: ids repeat across environments on one daemon. */
export function batchItemKey(item: { id: string; envId?: number }): string {
	return item.envId === undefined ? item.id : `${item.envId}:${item.id}`;
}

/**
 * One group per environment in first-appearance order. Items without an environment form
 * a single group with `envId` undefined (the caller's own environment).
 */
export function groupBatchItems(items: readonly BatchItem[]): { envId?: number; items: BatchItem[] }[] {
	const groups = new Map<number | undefined, BatchItem[]>();
	for (const item of items) {
		const list = groups.get(item.envId);
		if (list) list.push(item);
		else groups.set(item.envId, [item]);
	}
	return [...groups].map(([envId, list]) => ({ envId, items: list }));
}
