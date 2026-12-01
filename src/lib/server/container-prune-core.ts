// Pure helpers for container pruning. Kept dependency-free (no db / better-sqlite3)
// so they can be unit-tested directly, mirroring image-prune-core.ts.

import { PRUNE_KEEP_LABEL } from './image-prune-core';

/**
 * Build the `filters=` query value for a Docker `/containers/prune` call, or null
 * for a plain prune of every stopped container.
 *
 * @param keepLabelled true = stopped containers carrying PRUNE_KEEP_LABEL
 *   (`dockhand.prune=false`) are skipped, the same label the image prune honours.
 *
 * As with images, the negation goes over the Engine API as its own `label!` key;
 * `label!=value` is only the docker CLI spelling.
 */
export function buildContainerPruneFilters(keepLabelled: boolean): string | null {
	if (!keepLabelled) return null;
	return encodeURIComponent(JSON.stringify({ 'label!': [PRUNE_KEEP_LABEL] }));
}
