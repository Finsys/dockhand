// Which repository record a git stack created from a URL uses. The record is named after
// the stack and outlives a deleted stack, so re-adding a stack must not fail on its name.

export interface ExistingRepo {
	id: number;
	name: string;
	url: string;
	branch: string | null;
	credentialId: number | null;
}

export type RepoChoice =
	| { reuse: ExistingRepo; branchOverride: string | null }
	| { create: string };

/**
 * A record no stack uses any more is reused when it points at the same repository. A record
 * a live stack still uses is not shared: deleting a repository deletes every stack on it.
 */
export function chooseRepositoryForNewStack(
	existing: ExistingRepo[],
	inUse: Set<number>,
	wanted: { name: string; url: string; branch: string; credentialId: number | null }
): RepoChoice {
	const taken = new Set(existing.map((r) => r.name));
	const same = existing.find((r) => r.name === wanted.name);
	if (same && !inUse.has(same.id) && same.url.trim() === wanted.url.trim() && (same.credentialId ?? null) === wanted.credentialId) {
		return { reuse: same, branchOverride: (same.branch ?? '') === wanted.branch ? null : wanted.branch };
	}
	if (!taken.has(wanted.name)) return { create: wanted.name };
	for (let i = 2; ; i++) {
		const candidate = `${wanted.name}-${i}`;
		if (!taken.has(candidate)) return { create: candidate };
	}
}
