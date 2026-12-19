import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getGitStack } from '$lib/server/db';
import { deployGitStackWithProgress } from '$lib/server/git';
import { authorize } from '$lib/server/authorize';
import { createJob, appendLine, completeJob, failJob } from '$lib/server/jobs';
import { prefersJSON } from '$lib/server/sse';
import { isReviewedCommitRef } from '$lib/server/git-review-core';

/**
 * @openapi
 * summary: Deploy a git stack with live progress; streams SSE, or returns a jobId to poll (Accept negotiated)
 * description: Clients sending `Accept: application/json` wait for the deploy and get its result, `{success, output, error}` as from POST /api/git/stacks/{id}/deploy; otherwise a jobId is returned immediately and progress is delivered out-of-band. An optional `expectedCommit` (the commit a change review showed) makes the deploy refuse, with nothing changed, when the branch tip has moved past it: the result carries `reviewOutdated: true` and `currentCommit`.
 * path: id:integer! Git stack ID (from GET /api/git/stacks)
 * body: {expectedCommit:string}
 * body-example: {"expectedCommit":"4f1fe9c4e"}
 * resp-200: {jobId:string, success:boolean, output:string, error:string}
 * resp-200-desc: A jobId to poll, or with Accept: application/json the deploy result
 * resp-200-example: {"jobId":"a1b2c3d4"}
 * resp-400: expectedCommit is not 7 to 40 lowercase hex characters
 * resp-409: With Accept: application/json, the branch moved past expectedCommit or its tip could not be read (currentCommit null); nothing was deployed. Body {success:false, error, reviewOutdated:true, currentCommit}
 * resp-403: Caller lacks the stacks:start permission for the stack's environment
 * resp-404: No git stack exists with that ID
 */
export const POST: RequestHandler = async ({ params, cookies, request }) => {
	const auth = await authorize(cookies);

	const id = parseInt(params.id);
	const gitStack = await getGitStack(id);

	if (!gitStack) {
		return new Response(JSON.stringify({ error: 'Git stack not found' }), {
			status: 404,
			headers: { 'Content-Type': 'application/json' }
		});
	}

	// Permission check with environment context
	if (auth.authEnabled && !await auth.can('stacks', 'start', gitStack.environmentId || undefined)) {
		return new Response(JSON.stringify({ error: 'Permission denied' }), {
			status: 403,
			headers: { 'Content-Type': 'application/json' }
		});
	}

	const body = await request.json().catch(() => ({}));
	const expectedCommit = body?.expectedCommit ?? undefined;
	if (expectedCommit !== undefined && !isReviewedCommitRef(expectedCommit)) {
		return json({ error: 'expectedCommit must be 7 to 40 lowercase hex characters' }, { status: 400 });
	}

	// API clients sending Accept: application/json get the deploy's result synchronously,
	// the same shape as POST /api/git/stacks/[id]/deploy.
	if (prefersJSON(request)) {
		try {
			const result = await deployGitStackWithProgress(id, () => {}, expectedCommit);
			if (result.reviewOutdated) return json(result, { status: 409 });
			return json(result);
		} catch (error: any) {
			return json({ success: false, error: error.message || 'Unknown error' });
		}
	}

	// Job pattern: fire and forget, return jobId immediately
	const job = createJob();

	deployGitStackWithProgress(id, (data: unknown) => {
		appendLine(job, { data });
	}, expectedCommit)
		.then(() => {
			const lastLine = job.lines[job.lines.length - 1];
			const lastData = lastLine?.data as any;
			completeJob(job, lastData ?? { status: 'complete' });
		})
		.catch((err: unknown) => {
			failJob(job, err instanceof Error ? err.message : String(err));
		});

	return json({ jobId: job.id });
};
