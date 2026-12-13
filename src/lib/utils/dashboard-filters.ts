// The dashboard search + connection-type filter, shared by the grid view, the list view
// and the "N of M" count so all three agree. Pure: the caller passes the filter state and
// an i18n resolver for the connection label (kept out of here so this stays testable).

export interface FilterableTileStats {
	name?: string;
	host?: string;
	connectionType?: string;
	labels?: string[];
}

export interface FilterableTile {
	stats?: FilterableTileStats | null;
}

/**
 * Whether a tile passes the connection-type filter and the free-text search. A tile with
 * no stats yet is treated as a plain socket for the connection filter, but is dropped by a
 * text search since there is nothing to match. The text search matches the environment
 * name, host, the connection type's human label, and any of its labels.
 */
export function tileMatchesSearchConnection(
	tile: FilterableTile,
	searchQuery: string,
	connectionFilter: readonly string[],
	connectionLabelFor: (type: string | undefined) => string
): boolean {
	if (connectionFilter.length > 0) {
		const type = tile.stats?.connectionType || 'socket';
		if (!connectionFilter.includes(type)) return false;
	}
	const q = searchQuery.trim().toLowerCase();
	if (!q) return true;
	const s = tile.stats;
	if (!s) return false;
	return (
		(s.name?.toLowerCase().includes(q) ?? false) ||
		(s.host?.toLowerCase().includes(q) ?? false) ||
		connectionLabelFor(s.connectionType).toLowerCase().includes(q) ||
		(s.labels?.some((l) => l.toLowerCase().includes(q)) ?? false)
	);
}
