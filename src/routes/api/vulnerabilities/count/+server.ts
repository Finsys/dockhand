/**
 * Vulnerability dashboard metadata for an environment: the total finding count,
 * the severity summary, and the distinct filter-dropdown values (image /
 * container / stack) across the full set. Lets the header badge and the filter
 * dropdowns stay complete without the page loading the full findings array.
 */
import { json } from '@sveltejs/kit';
import { getVulnerabilitiesMeta, getVulnerabilitiesMetaMulti, getVulnerabilityGroups } from '$lib/server/vulnerabilities';
import { parseVulnGroupBy, VULN_GROUP_BY } from '$lib/server/vulnerability-groups-core';
import { EMPTY_META } from '$lib/server/vulnerabilities-cache';
import { authorizeVulnAccess, authorizeVulnAccessMulti } from '$lib/server/vuln-access';
import type { RequestHandler } from './$types';

/**
 * GET /api/vulnerabilities/count - Vulnerability dashboard metadata
 *
 * @openapi
 * summary: Return the total finding count, severity summary, and distinct image/container/stack filter values for an environment
 * description: With groupBy (container, image or stack), returns {groupBy, groups} instead - each scanned container, image or stack with its critical/high/medium/low/total counts, most severe first. A clean one is listed with zeroes; one whose image was never scanned is not listed. A stack counts each image once. Without groupBy, `env` may be a comma-separated list to sum the counts and union the filter options across those environments (ones the caller cannot access are dropped).
 * query: groupBy:string Group the counts by "container", "image" or "stack"
 * query: env:string One environment id, or a comma-separated list (without groupBy) to merge metadata across environments
 * resp-200: {total:integer, summary:object, options:{images:array<string>, containers:array<string>, stacks:array<string>}, groupBy:string, groups:array<object>}
 * resp-200-desc: Without groupBy: total, summary, and the filter values under options (an empty metadata object when no environment resolves). With groupBy: only groupBy and groups (empty when no environment resolves); a container group has id, name, image, an image group id, name, containers, a stack group name, images, each with critical, high, medium, low and total. A permission failure returns the status from the access check
 * resp-200-example: {"total":12,"summary":{"critical":1,"high":3,"medium":5,"low":3},"options":{"images":["nginx:latest"],"containers":["web"],"stacks":["frontend"]}}
 * resp-400: groupBy is not container, image or stack
 */
export const GET: RequestHandler = async ({ url, cookies }) => {
	const groupByParam = url.searchParams.get('groupBy');
	const isMulti = (url.searchParams.get('env') ?? '').includes(',');

	// Plain meta (badge total, severity summary, filter options) merges across a scoped
	// env list. The groupBy views stay single-env (no client sends groupBy with a list).
	if (isMulti && groupByParam === null) {
		const { envIds, denied } = await authorizeVulnAccessMulti(cookies, url);
		if (denied) return json({ error: denied.message }, { status: denied.status });
		if (envIds.length === 0) return json(EMPTY_META);
		return json(await getVulnerabilitiesMetaMulti(envIds));
	}

	const { envIdNum, denied } = await authorizeVulnAccess(cookies, url);
	if (denied) return json({ error: denied.message }, { status: denied.status });

	if (groupByParam !== null) {
		const groupBy = parseVulnGroupBy(groupByParam);
		if (!groupBy) {
			return json({ error: `groupBy must be one of ${VULN_GROUP_BY.join(', ')}` }, { status: 400 });
		}
		if (!envIdNum) return json({ groupBy, groups: [] });
		return json({ groupBy, groups: await getVulnerabilityGroups(envIdNum, groupBy) });
	}

	if (!envIdNum) return json(EMPTY_META);

	const meta = await getVulnerabilitiesMeta(envIdNum);
	return json(meta);
};
