import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getRegistry } from '$lib/server/db';
import { authorize } from '$lib/server/authorize';
import { isDhiRegistry } from '$lib/utils/dhi-registry';
import { dhiCatalogPage } from '$lib/utils/dhi-catalog-core';

const HUB_SEARCH = 'https://hub.docker.com/api/search/v4/';
// Hub search v4 paginates with `from` (offset) + `size`, NOT page/page_size (which it
// silently ignores, always returning the first 10). `size` is honoured up to 100.
const DEFAULT_SIZE = 100;
const MAX_SIZE = 100;

/**
 * @openapi
 * summary: Browse the Docker Hardened Images catalog (hardened images on dhi.io)
 * description: Lists hardened images from Docker Hub's public search API (anonymous - no registry credentials are used). The registry id must name a configured dhi.io registry; it only scopes the permission check.
 * query: registry:integer! ID of a configured dhi.io registry (from GET /api/registries)
 * query: query:string Free-text filter on the image name
 * query: category:string Filter by a catalog category (e.g. "Security", "Databases & storage")
 * query: from:integer Result offset for pagination (default 0)
 * query: size:integer Results to return (default 100, max 100)
 * resp-200: {total:integer!, from:integer!, results:array<{slug:string!, repo:string!, name:string!, description:string!, logoUrl:string!, pullCount:string!, rawPullCount:integer!, architectures:array<string>!, categories:array<string>!, tools:array<string>!, facets:{fips:boolean!, stig:boolean!, enterprise:boolean!}!}>!}
 * resp-400: Missing registry parameter, or the registry is not a Docker Hardened Images (dhi.io) registry
 * resp-403: Permission denied (requires registries:view)
 * resp-404: Registry not found
 * resp-502: The Docker Hub search API could not be reached or returned an error
 */
export const GET: RequestHandler = async ({ url, cookies }) => {
	const auth = await authorize(cookies);
	if (auth.authEnabled && !(await auth.can('registries', 'view'))) {
		return json({ error: 'Permission denied' }, { status: 403 });
	}

	const registryId = url.searchParams.get('registry');
	if (!registryId) {
		return json({ error: 'Registry ID is required' }, { status: 400 });
	}

	const registry = await getRegistry(parseInt(registryId));
	if (!registry) {
		return json({ error: 'Registry not found' }, { status: 404 });
	}
	if (!isDhiRegistry(registry.url)) {
		return json({ error: 'Not a Docker Hardened Images registry' }, { status: 400 });
	}

	const query = url.searchParams.get('query')?.trim() ?? '';
	const category = url.searchParams.get('category')?.trim() ?? '';
	const from = Math.max(0, parseInt(url.searchParams.get('from') ?? '0') || 0);
	const size = Math.min(MAX_SIZE, Math.max(1, parseInt(url.searchParams.get('size') ?? String(DEFAULT_SIZE)) || DEFAULT_SIZE));

	const params = new URLSearchParams({ badges: 'hardened', from: String(from), size: String(size) });
	if (query) params.set('query', query);
	if (category) params.set('categories', category);

	try {
		const response = await fetch(`${HUB_SEARCH}?${params}`, { headers: { Accept: 'application/json' } });
		if (!response.ok) {
			return json({ error: `Docker Hub search failed: ${response.status}` }, { status: 502 });
		}
		const body = await response.json();
		return json(dhiCatalogPage(body, from));
	} catch {
		return json({ error: 'Could not reach the Docker Hub search API' }, { status: 502 });
	}
};
