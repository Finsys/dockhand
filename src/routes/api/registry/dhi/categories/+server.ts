import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { authorize } from '$lib/server/authorize';

const HUB_CATEGORIES = 'https://hub.docker.com/v2/categories/';
// Categories rarely change; cache the public list for an hour.
const CACHE_TTL_MS = 60 * 60 * 1000;
let cache: { at: number; value: Array<{ name: string; slug: string }> } | null = null;

/**
 * @openapi
 * summary: The Docker Hub catalog categories (for the Docker Hardened Images filter)
 * description: Proxies Docker Hub's public category list (anonymous). Used to populate the DHI browser's category filter so it stays in sync with Docker's catalog.
 * resp-200: {categories:array<{name:string!, slug:string!}>!}
 * resp-403: Permission denied (requires registries:view)
 * resp-502: Docker Hub could not be reached
 */
export const GET: RequestHandler = async ({ cookies }) => {
	const auth = await authorize(cookies);
	if (auth.authEnabled && !(await auth.can('registries', 'view'))) {
		return json({ error: 'Permission denied' }, { status: 403 });
	}

	if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
		return json({ categories: cache.value });
	}

	try {
		const res = await fetch(HUB_CATEGORIES, { headers: { Accept: 'application/json' } });
		if (!res.ok) {
			return json({ error: `Docker Hub categories failed: ${res.status}` }, { status: 502 });
		}
		const body = await res.json();
		const categories = (Array.isArray(body) ? body : [])
			.map((c: Record<string, unknown>) => ({ name: String(c?.name ?? '').trim(), slug: String(c?.slug ?? '').trim() }))
			.filter((c: { name: string; slug: string }) => c.name && c.slug)
			.sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name));
		cache = { at: Date.now(), value: categories };
		return json({ categories });
	} catch {
		return json({ error: 'Could not reach Docker Hub categories' }, { status: 502 });
	}
};
