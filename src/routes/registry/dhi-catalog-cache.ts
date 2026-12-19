// A tiny module-level cache for the DHI catalog browse list, so leaving and returning to
// the Registry view does not re-fetch the whole catalog. Keyed by registry id; the stored
// list and total survive the component unmount (module state outlives the component).
import type { DhiCatalogImage } from '$lib/utils/dhi-catalog-core';

interface Entry {
	images: DhiCatalogImage[];
	total: number;
	at: number;
}

const TTL_MS = 10 * 60 * 1000;
const cache = new Map<number, Entry>();

/** The cached browse list for a registry, or null when absent or stale. */
export function getCachedCatalog(registryId: number): { images: DhiCatalogImage[]; total: number } | null {
	const e = cache.get(registryId);
	if (!e || Date.now() - e.at > TTL_MS) return null;
	return { images: e.images, total: e.total };
}

export function setCachedCatalog(registryId: number, images: DhiCatalogImage[], total: number): void {
	cache.set(registryId, { images, total, at: Date.now() });
}
