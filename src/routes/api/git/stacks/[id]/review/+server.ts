import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getGitStack } from '$lib/server/db';
import { reviewGitStackChanges } from '$lib/server/git-review';
import { authorize } from '$lib/server/authorize';
import { deniesEnvScope } from '$lib/server/env-scope';

/**
 * @openapi
 * summary: Review a git stack's pending changes (deployed commit vs branch tip) without deploying
 * description: Fetches the stack's branch into its existing clone without moving HEAD, then compares the last deployed commit with the branch tip, limited to the paths the stack uses (context directory or compose directory, the compose file and the additional env file). Returns the commits, per changed file its status and full old/new content for a diff view, and `hostFiles`: every file the branch tip puts in the stack directory, with its path there; `hostDir` is that directory on the Dockhand host, used by a local environment, and `agentEnvironment` names the Hawser environment whose agent receives the files and writes them on its own host (null for a local environment). `composePath` and `envFilePath` are the stack's compose file and additional env file as repository paths, matching the `path` of the changed files. An additional env file outside the copied directory is named in `envFileOutside`. Nothing is deployed and the next sync still diffs from the deployed commit. `state` is `changes` or `up-to-date`, `not-synced` when there is no clone, `busy` while a sync runs, and `error` (with `error`) when the fetch or a git command fails; all are HTTP 200. File contents can include values from env files in the repository, the same data POST /api/git/stacks/{id}/env-files returns.
 * path: id:integer! Git stack ID (from GET /api/git/stacks)
 * resp-200: {state:string!, branch:string, deployedCommit:string, availableCommit:string, paths:array<string>, baseDir:string, hostDir:string, agentEnvironment:string, composePath:string, envFilePath:string, hostFiles:array<object>, envFileOutside:string, commits:array<object>, files:array<object>, truncatedFiles:integer, error:string}
 * resp-200-example: {"state":"changes","branch":"main","deployedCommit":"3f1c0e5b9d2a4c6e8f0a1b2c3d4e5f6a7b8c9d0e","availableCommit":"9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b","paths":["shared","staging/staging.env"],"baseDir":"shared","hostDir":"/app/data/stacks/prod/web","hostFiles":[{"path":"shared/compose.yml","hostPath":"compose.yml","size":15,"executable":false,"symlink":false}],"envFileOutside":"staging/staging.env","commits":[{"sha":"9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b","shortSha":"9a8b7c6","author":"Jan","date":"2026-12-09T10:00:00+01:00","subject":"bump web image"}],"files":[{"path":"shared/compose.yml","status":"modified","binary":false,"tooLarge":false,"oldContent":"image: web:1.0\n","newContent":"image: web:1.1\n"}],"truncatedFiles":0}
 * resp-400: Invalid git stack ID
 * resp-403: Caller lacks the stacks:view permission for the stack's environment, or the environment is out of scope
 * resp-404: No git stack exists with that ID
 * resp-500: Failed to review the changes
 */
export const GET: RequestHandler = async ({ params, cookies }) => {
	const auth = await authorize(cookies);

	const id = Number(params.id);
	if (!Number.isInteger(id) || id <= 0) {
		return json({ error: 'Invalid git stack ID' }, { status: 400 });
	}

	try {
		const gitStack = await getGitStack(id);
		if (!gitStack) {
			return json({ error: 'Git stack not found' }, { status: 404 });
		}
		if (auth.authEnabled && !await auth.can('stacks', 'view', gitStack.environmentId || undefined)) {
			return json({ error: 'Permission denied' }, { status: 403 });
		}
		if (await deniesEnvScope(auth, gitStack.environmentId)) {
			return json({ error: 'Access denied to this environment' }, { status: 403 });
		}

		return json(await reviewGitStackChanges(id));
	} catch (error) {
		console.error('Failed to review git stack changes:', error);
		return json({ error: 'Failed to review the changes' }, { status: 500 });
	}
};
