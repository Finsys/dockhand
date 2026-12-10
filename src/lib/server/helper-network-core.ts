/**
 * Shared parsing for the "helper container network" settings used by both the scanner
 * and the backup helper: a stored DNS list that may be a JSON array (what the UI submits)
 * or a legacy comma-separated string. Pure, no db/fs, so it is unit-testable.
 */
export function parseDnsSetting(raw: string | null | undefined): string[] {
	if (!raw) return [];
	const trimmed = raw.trim();
	if (!trimmed) return [];
	// Tolerate either JSON-array storage (preferred) or comma-separated string
	// (defensive - the UI submits JSON, but legacy / hand-edited values may exist).
	if (trimmed.startsWith('[')) {
		try {
			const parsed = JSON.parse(trimmed);
			return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : [];
		} catch {
			return [];
		}
	}
	return trimmed.split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * Normalize a stored network-mode setting: an empty / whitespace value means "do not
 * override" (inherit the daemon default), returned as undefined so the container run
 * omits NetworkMode entirely rather than passing an empty string.
 */
export function parseNetworkModeSetting(raw: string | null | undefined): string | undefined {
	const trimmed = raw?.trim();
	return trimmed ? trimmed : undefined;
}
