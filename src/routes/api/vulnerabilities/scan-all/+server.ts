import { json, type RequestHandler } from '@sveltejs/kit';
import { scanImage, scanResultToDbFormat } from '$lib/server/scanner';
import { saveVulnerabilityScan, deleteScansForImageScanner } from '$lib/server/db';
import { listImages, type ImageInfo } from '$lib/server/docker';
import { authorize } from '$lib/server/authorize';
import { parseEnvList, filterAccessibleEnvs } from '$lib/server/vuln-access-core';
import { createJobResponse } from '$lib/server/sse';

/** One scan target per image: a usable tag, else a repo digest for digest-pinned images. */
function scanTargets(images: ImageInfo[]): string[] {
	const targets = images
		.map((img) => {
			const tag = (img.tags || []).find((t) => t && !t.includes('<none>'));
			if (tag) return tag;
			return (img.repoDigests || []).find((d) => d && !d.includes('<none>')) || null;
		})
		.filter((t): t is string => !!t);
	// Dedupe within an environment (a repo can appear once per tag; scan each unique tag once).
	return Array.from(new Set(targets));
}

/**
 * Scan every image in one or several environments for vulnerabilities. Tagged images scan
 * by tag; untagged but digest-pinned images (e.g. renovate `@sha256:` pins) scan by their
 * repo digest so they aren't silently skipped. Reuses the per-image scan flow,
 * sequentially across the whole scope, reporting N/total progress. A single image failing
 * does not abort the batch. `env` may be a comma-separated list for the multi-env view;
 * environments the caller cannot access are dropped.
 *
 * @openapi
 * summary: Scan every image across one or several environments for vulnerabilities, streaming per-image progress as Server-Sent Events
 * query: env:string One environment id, or a comma-separated list to scan every image across those environments
 * resp-200: A Server-Sent Events stream of progress and per-image results, ending with a summary "result" event
 * resp-400: The env query value is malformed (not a non-negative integer, or comma-separated list of them), or lists more than 500 environments
 * resp-403: Permission denied, or (enterprise) no access to any requested environment
 */
export const POST: RequestHandler = async ({ request, url, cookies }) => {
	const auth = await authorize(cookies);

	// Parse one or several env ids with the same strict parser the other vuln endpoints use
	// (a malformed token is a 400, not a silent coercion), then keep only the ones the caller
	// may scan (images:inspect + enterprise env access). A denied env is dropped, not 403'd,
	// so a mixed list proceeds.
	const { ids: requested, invalid } = parseEnvList(url.searchParams.get('env'));
	if (invalid) return json({ error: 'Invalid env' }, { status: 400 });

	const envIds: (number | undefined)[] = [];
	if (requested.length === 0) {
		// No env given: the current-context scan.
		if (auth.authEnabled && !(await auth.can('images', 'inspect', undefined))) {
			return json({ error: 'Permission denied' }, { status: 403 });
		}
		envIds.push(undefined);
	} else {
		const accessible = await filterAccessibleEnvs(requested, async (id) => {
			if (auth.authEnabled && !(await auth.can('images', 'inspect', id))) return false;
			if (auth.isEnterprise && !(await auth.canAccessEnvironment(id))) return false;
			return true;
		});
		envIds.push(...accessible);
		if (envIds.length === 0) {
			return json({ error: 'Access denied to this environment' }, { status: 403 });
		}
	}

	return createJobResponse(async (send, isCancelled) => {
		// Build the full (env, target) work list up front so progress spans the whole scope.
		// An unreachable environment is skipped, not fatal: in a multi-env scan the other
		// environments still build work and get scanned (drop-not-fail, as the list pages do).
		const work: { envId: number | undefined; imageName: string }[] = [];
		let failedEnvs = 0;
		for (const envId of envIds) {
			let images: ImageInfo[];
			try {
				images = await listImages(envId);
			} catch (error) {
				failedEnvs++;
				const msg = error instanceof Error ? error.message : String(error);
				console.error(`[scan-all] Failed to list images for env ${envId ?? 'current'}: ${msg}`);
				continue;
			}
			for (const imageName of scanTargets(images)) {
				work.push({ envId, imageName });
			}
		}

		const total = work.length;
		send('progress', { current: 0, total, imageName: '' });

		let scanned = 0;
		let failed = 0;
		let cancelled = false;

		for (let i = 0; i < work.length; i++) {
			if (isCancelled()) {
				cancelled = true;
				break;
			}
			const { envId, imageName } = work[i];
			// Announce which image is about to be scanned.
			send('progress', { current: i, total, imageName });
			try {
				const results = await scanImage(imageName, envId);
				for (const result of results) {
					// Replace (not accumulate): drop this image+scanner's prior rows first,
					// so the DB holds only the latest scan per image. Nothing is lost on
					// cancel/failure since we only delete right before re-inserting.
					await deleteScansForImageScanner(result.imageId, result.scanner, envId ?? null);
					await saveVulnerabilityScan(scanResultToDbFormat(result, envId));
				}
				// Per-image findings: one entry per scanner that ran, with severity counts.
				const scanners = results.map((r) => ({
					scanner: r.scanner,
					critical: r.summary.critical,
					high: r.summary.high,
					medium: r.summary.medium,
					low: r.summary.low,
					durationMs: r.scanDuration
				}));
				send('scanned', { current: i + 1, total, imageName, scanners, ok: true });
				scanned++;
			} catch (error) {
				failed++;
				const msg = error instanceof Error ? error.message : String(error);
				console.error(`[scan-all] Failed to scan ${imageName}: ${msg}`);
				send('scanned', { current: i + 1, total, imageName, scanners: [], ok: false, error: msg });
			}
		}


		send('progress', { current: total, total, imageName: '' });
		send('result', { scanned, failed, total, cancelled, failedEnvs });
	}, request);
};
