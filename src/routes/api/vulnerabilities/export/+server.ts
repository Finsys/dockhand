import { getFilteredSortedFindings, getVulnerabilitiesMeta, getVulnerabilitiesMetaMulti, getMergedFindings, parseVulnerabilitiesQuery, type Finding } from '$lib/server/vulnerabilities';
import { authorizeVulnAccess, authorizeVulnAccessMulti } from '$lib/server/vuln-access';
import { getEnvironment, getEnvironments } from '$lib/server/db';
import { EMPTY_SUMMARY } from '$lib/utils/vulnerability';
import { rowsToCSV } from '$lib/server/csv';
import { exportResponse, jsonError, slugify } from '$lib/server/export-response';
import type { RequestHandler } from './$types';

function makeToCSV(withEnv: boolean) {
	return (findings: Finding[]): string => {
		const headers = [
			...(withEnv ? ['Environment'] : []),
			'CVE', 'Severity', 'Package', 'Installed Version', 'Fixed Version',
			'Image', 'Containers', 'Stacks', 'Scanned', 'Description', 'Link'
		];
		const rows = findings.map((f) => [
			...(withEnv ? [f.envName ?? ''] : []),
			f.cve,
			f.severity,
			f.package,
			f.installedVersion,
			f.fixedVersion,
			f.imageName,
			(f.containers ?? []).map((c) => c.name).join('; '),
			(f.stacks ?? []).join('; '),
			f.scannedAt,
			f.description,
			f.link
		]);
		return rowsToCSV(headers, rows);
	};
}

/**
 * Export the aggregated vulnerability findings as json | csv.
 * Server-side rendering so the download matches the grid data exactly.
 *
 * @openapi
 * summary: Export one or several environments' aggregated vulnerability findings as json or csv, matching the grid's filters and sort
 * description: `env` may be a single id or a comma-separated list; a list merges the findings across those environments (each row carrying its environment) and the csv gains an Environment column. Environments the caller cannot access are dropped from a list.
 * query: format:string Output format — json (default) or csv
 * query: env:string One environment id, or a comma-separated list to merge the export across environments
 * resp-200: The findings as a downloadable json or csv attachment
 * resp-200-desc: A permission failure returns the status from the access check; 500 is returned on an export error
 */
export const GET: RequestHandler = async ({ url, cookies }) => {
	const query = parseVulnerabilitiesQuery(url);
	const timestamp = new Date().toISOString().split('T')[0];
	const isMulti = (url.searchParams.get('env') ?? '').includes(',');

	if (isMulti) {
		const { envIds, denied } = await authorizeVulnAccessMulti(cookies, url);
		if (denied) return jsonError(denied.message, denied.status);
		try {
			const all = await getEnvironments();
			const envs = envIds.map((id) => ({ id, name: all.find((e) => e.id === id)?.name ?? String(id) }));
			// Same merged+sorted set the grid shows, so the export matches the multi-env view
			// on screen (and reuses the grid's memoized merged view).
			const { view: findings } = await getMergedFindings(envs, query);
			const summary = (await getVulnerabilitiesMetaMulti(envIds)).summary;
			return exportResponse({
				format: url.searchParams.get('format') || 'json',
				filenameBase: `vulnerabilities-all-environments-${timestamp}`,
				findings,
				jsonBody: { summary, findings },
				toCSV: makeToCSV(true)
			});
		} catch (error) {
			console.error('Error exporting vulnerabilities:', error);
			return jsonError('Failed to export vulnerabilities', 500);
		}
	}

	const { envIdNum, denied } = await authorizeVulnAccess(cookies, url);
	if (denied) return jsonError(denied.message, denied.status);

	try {
		// Apply the same filter + sort the grid uses so the export matches the
		// on-screen view (and reuse the cached flatten).
		const findings = envIdNum ? await getFilteredSortedFindings(envIdNum, query) : [];
		const summary = envIdNum ? (await getVulnerabilitiesMeta(envIdNum)).summary : EMPTY_SUMMARY;

		// Include the environment name in the filename (e.g. vulnerabilities-local-2026-07-01.json).
		let envSlug = 'env';
		if (envIdNum) {
			const env = await getEnvironment(envIdNum);
			if (env?.name) envSlug = slugify(env.name, 'env');
		}

		return exportResponse({
			format: url.searchParams.get('format') || 'json',
			filenameBase: `vulnerabilities-${envSlug}-${timestamp}`,
			findings,
			jsonBody: { summary, findings },
			toCSV: makeToCSV(false)
		});
	} catch (error) {
		console.error('Error exporting vulnerabilities:', error);
		return jsonError('Failed to export vulnerabilities', 500);
	}
};
