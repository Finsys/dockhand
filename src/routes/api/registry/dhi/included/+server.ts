import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getRegistry } from '$lib/server/db';
import { authorize } from '$lib/server/authorize';
import { getRegistryAuth } from '$lib/server/docker';
import { isSafeRegistryHost, canReattachAuthOnRedirect } from '$lib/server/registry-auth';
import { isDhiRegistry } from '$lib/utils/dhi-registry';
import { dhiIncluded, referrerDigests, PREDICATE } from '$lib/server/dhi-attestations-core';

const OCI_INDEX = 'application/vnd.oci.image.index.v1+json';
// referrers blobs are fetched once per platform digest and cached briefly - the catalog
// browser re-asks per visible row and per expand.
const CACHE_TTL_MS = 10 * 60 * 1000;
const includedCache = new Map<string, { at: number; value: unknown }>();

/** Fetch a dhi.io URL, manually following same-host redirects and re-checking each hop's host. */
async function fetchGuarded(url: string, authHeader: string | null, accept?: string): Promise<Response> {
	let current = url;
	let auth = authHeader;
	for (let hop = 0; hop < 4; hop++) {
		const host = new URL(current).hostname;
		const safe = isSafeRegistryHost(host);
		if (!safe.ok) throw new Error(`dhi.io URL blocked: ${safe.reason}`);
		const headers: Record<string, string> = { 'User-Agent': 'Dockhand/1.0' };
		if (accept) headers['Accept'] = accept;
		if (auth) headers['Authorization'] = auth;
		const res = await fetch(current, { headers, redirect: 'manual' });
		const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
		if (!location) return res;
		await res.body?.cancel().catch(() => {});
		const next = new URL(location, current).toString();
		if (!canReattachAuthOnRedirect(current, next)) auth = null;
		current = next;
	}
	// Too many hops: validate the final host too, and do NOT auto-follow a further redirect
	// (manual), so a chain cannot slip past the per-hop guard on the last request.
	const finalHost = new URL(current).hostname;
	const finalSafe = isSafeRegistryHost(finalHost);
	if (!finalSafe.ok) throw new Error(`dhi.io URL blocked: ${finalSafe.reason}`);
	const headers: Record<string, string> = { 'User-Agent': 'Dockhand/1.0' };
	if (accept) headers['Accept'] = accept;
	if (auth) headers['Authorization'] = auth;
	return fetch(current, { headers, redirect: 'manual' });
}

/** GET an attestation manifest's single layer blob and parse it as JSON (null on any failure). */
async function fetchBlob(baseUrl: string, repo: string, manifestDigest: string, authHeader: string | null): Promise<unknown> {
	try {
		const mRes = await fetchGuarded(`${baseUrl}/v2/${repo}/manifests/${manifestDigest}`, authHeader, OCI_INDEX);
		if (!mRes.ok) return null;
		const manifest = await mRes.json();
		const layerDigest = manifest?.layers?.[0]?.digest;
		if (!layerDigest) return null;
		const bRes = await fetchGuarded(`${baseUrl}/v2/${repo}/blobs/${layerDigest}`, authHeader);
		if (!bRes.ok) return null;
		return await bRes.json();
	} catch {
		return null;
	}
}

/**
 * @openapi
 * summary: The supply-chain "What's included" summary for one Docker Hardened Image tag
 * description: Fetches the image's OCI referrers and in-toto attestation blobs from dhi.io using the registry's stored credentials (server-side only - the token never reaches the client), and returns the raw scanner CVE buckets by severity, a separate VEX status tally, and SBOM/SLSA/scan flags. Cached per platform digest.
 * query: registry:integer! ID of a configured dhi.io registry
 * query: repo:string! The dhi.io repo (bare name, e.g. `python`)
 * query: tag:string! The image tag (e.g. `3.13`)
 * resp-200: {cves:{critical:integer!, high:integer!, medium:integer!, low:integer!, unknown:integer!, total:integer!}!, vex:{affected:integer!, fixed:integer!, notAffected:integer!, underInvestigation:integer!}!, sbom:{cyclonedx:boolean!, spdx:boolean!}!, slsaLevel:integer!, scans:{secrets:boolean!, virus:boolean!}!, changelog:boolean!, sources:boolean!}
 * resp-400: Missing parameter, or the registry is not a Docker Hardened Images (dhi.io) registry
 * resp-403: Permission denied (requires registries:view)
 * resp-404: Registry not found, or the image/tag does not exist
 * resp-502: dhi.io could not be reached
 */
export const GET: RequestHandler = async ({ url, cookies }) => {
	const auth = await authorize(cookies);
	if (auth.authEnabled && !(await auth.can('registries', 'view'))) {
		return json({ error: 'Permission denied' }, { status: 403 });
	}

	const registryId = url.searchParams.get('registry');
	const repo = url.searchParams.get('repo')?.trim();
	const tag = url.searchParams.get('tag')?.trim();
	if (!registryId || !repo || !tag) {
		return json({ error: 'registry, repo and tag are required' }, { status: 400 });
	}

	const registry = await getRegistry(parseInt(registryId));
	if (!registry) {
		return json({ error: 'Registry not found' }, { status: 404 });
	}
	if (!isDhiRegistry(registry.url)) {
		return json({ error: 'Not a Docker Hardened Images registry' }, { status: 400 });
	}

	try {
		let { baseUrl, authHeader } = await getRegistryAuth(registry, `repository:${repo}:pull`);

		// Index manifest -> amd64 platform digest. The dhi.io bearer is short-lived, so a 401
		// means it lapsed between calls: fetch a fresh token once and retry the whole chain.
		let idxRes = await fetchGuarded(`${baseUrl}/v2/${repo}/manifests/${tag}`, authHeader, OCI_INDEX);
		if (idxRes.status === 401) {
			({ baseUrl, authHeader } = await getRegistryAuth(registry, `repository:${repo}:pull`));
			idxRes = await fetchGuarded(`${baseUrl}/v2/${repo}/manifests/${tag}`, authHeader, OCI_INDEX);
		}
		if (!idxRes.ok) {
			return json({ error: `dhi.io manifest fetch failed: ${idxRes.status}` }, { status: idxRes.status === 404 ? 404 : 502 });
		}
		const index = await idxRes.json();
		const manifests = Array.isArray(index?.manifests) ? index.manifests : [];
		const platform = manifests.find((m: Record<string, any>) => m?.platform?.architecture === 'amd64' && m?.platform?.os === 'linux') ?? manifests[0];
		const platformDigest: string | undefined = platform?.digest;
		if (!platformDigest) {
			return json({ error: 'No platform manifest for this tag' }, { status: 404 });
		}

		const cacheKey = platformDigest;
		const cached = includedCache.get(cacheKey);
		if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
			return json(cached.value);
		}

		// Referrers -> predicate-type -> attestation manifest digest.
		const refRes = await fetchGuarded(`${baseUrl}/v2/${repo}/referrers/${platformDigest}`, authHeader);
		if (!refRes.ok) {
			return json({ error: `dhi.io referrers fetch failed: ${refRes.status}` }, { status: 502 });
		}
		const digests = referrerDigests(await refRes.json());

		// The heavy blobs (CVEs/VEX/SLSA) are parsed; the rest only need presence.
		const [vulnerabilities, vex, slsa] = await Promise.all([
			digests[PREDICATE.vulnerabilities] ? fetchBlob(baseUrl, repo, digests[PREDICATE.vulnerabilities], authHeader) : null,
			digests[PREDICATE.vex] ? fetchBlob(baseUrl, repo, digests[PREDICATE.vex], authHeader) : null,
			digests[PREDICATE.slsa] ? fetchBlob(baseUrl, repo, digests[PREDICATE.slsa], authHeader) : null,
		]);

		const value = dhiIncluded({
			vulnerabilities,
			vex,
			slsa,
			sbomCyclonedx: !!digests[PREDICATE.sbomCyclonedx],
			sbomSpdx: !!digests[PREDICATE.sbomSpdx],
			secrets: !!digests[PREDICATE.secrets],
			virus: !!digests[PREDICATE.virus],
			changelog: !!digests[PREDICATE.changelog],
			sources: !!digests[PREDICATE.sources],
		});

		includedCache.set(cacheKey, { at: Date.now(), value });
		return json(value);
	} catch {
		return json({ error: 'Could not reach dhi.io' }, { status: 502 });
	}
};
