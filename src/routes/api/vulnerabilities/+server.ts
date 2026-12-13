import { json } from '@sveltejs/kit';
import {
	getVulnerabilitiesPage,
	getVulnerabilitiesPageMulti,
	parseVulnerabilitiesQuery
} from '$lib/server/vulnerabilities';
import { authorizeVulnAccess, authorizeVulnAccessMulti } from '$lib/server/vuln-access';
import { getEnvironments } from '$lib/server/db';
import type { RequestHandler } from './$types';

/**
 * A page of aggregated vulnerability findings for an environment, filtered and
 * sorted server-side. Query: limit, offset, q, severity, image, container,
 * stack, sort, dir. Returns { findings, total } where `total` is the filtered
 * count (for the "X-Y of N" counter and infinite scroll).
 *
 * @openapi
 * summary: A filtered, sorted page of aggregated vulnerability findings for one or several environments
 * description: Accepts limit, offset, q, severity, image, container, stack, sort and dir query params (parsed centrally). `env` may be a single id or a comma-separated list; a list merges the findings across those environments, each finding carrying its envId/envName and an env-qualified key. Environments the caller may not access are dropped from a list rather than failing the request. Returns an empty page when no environment resolves.
 * query: env:string One environment id, or a comma-separated list to merge findings across environments
 * resp-200: {findings:array<object>!, total:integer!}
 * resp-200-desc: A page of findings plus the filtered total count; a permission failure returns the status from the access check
 * resp-200-example: {"findings":[{"cve":"CVE-2024-0001","severity":"high","package":"openssl","imageName":"nginx:latest"}],"total":1}
 */
export const GET: RequestHandler = async ({ url, cookies }) => {
	const query = parseVulnerabilitiesQuery(url);
	const isMulti = (url.searchParams.get('env') ?? '').includes(',');

	if (isMulti) {
		const { envIds, denied } = await authorizeVulnAccessMulti(cookies, url);
		if (denied) return json({ error: denied.message }, { status: denied.status });
		if (envIds.length === 0) return json({ findings: [], total: 0 });
		const all = await getEnvironments();
		const envs = envIds.map((id) => ({ id, name: all.find((e) => e.id === id)?.name ?? String(id) }));
		return json(await getVulnerabilitiesPageMulti(envs, query));
	}

	const { envIdNum, denied } = await authorizeVulnAccess(cookies, url);
	if (denied) return json({ error: denied.message }, { status: denied.status });
	if (!envIdNum) return json({ findings: [], total: 0 });

	return json(await getVulnerabilitiesPage(envIdNum, query));
};
