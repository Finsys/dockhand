/**
 * Pure env-list parsing + drop-not-fail filtering for the multi-environment vulnerability
 * endpoints. Kept free of the db-backed `authorize` so the security-critical behaviour (a
 * garbage token is a 400; an inaccessible env is dropped, never 403'd, so a mixed list
 * proceeds with the accessible subset) can be unit-tested on its own.
 */

export interface ParsedEnvList {
	/** The valid, non-negative integer ids in request order, each once (before access filtering). */
	ids: number[];
	/** Set when a token was present but not a non-negative integer, or the list is too long. */
	invalid?: boolean;
}

/** More environments than any instance has; a longer list is refused before any access check. */
export const MAX_ENV_LIST = 500;

/** Parse a comma-separated `env` value. A blank/absent value yields []; a bad token flags invalid. */
export function parseEnvList(raw: string | null): ParsedEnvList {
	if (raw === null) return { ids: [] };
	const ids: number[] = [];
	for (const part of raw.split(',')) {
		const t = part.trim();
		if (t === '') continue;
		const n = Number(t);
		if (!Number.isInteger(n) || n < 0) return { ids: [], invalid: true };
		if (!ids.includes(n)) ids.push(n);
	}
	if (ids.length > MAX_ENV_LIST) return { ids: [], invalid: true };
	return { ids };
}

/**
 * Keep only the ids the predicate allows, in order. `allow` returns whether the caller may
 * read that env; a denied env is simply left out (drop-not-fail), never surfaced.
 */
export async function filterAccessibleEnvs(
	ids: number[],
	allow: (id: number) => Promise<boolean>
): Promise<number[]> {
	const out: number[] = [];
	for (const id of ids) {
		if (await allow(id)) out.push(id);
	}
	return out;
}
