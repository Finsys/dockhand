import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { authorize } from '$lib/server/authorize';
import { getGitStack } from '$lib/server/db';
import { auditGitStack } from '$lib/server/audit';
import { getStackComposeFile } from '$lib/server/stacks';
import { unlinkGitStack } from '$lib/server/git-stack-unlink';

/**
 * @openapi
 * summary: Convert a git-managed stack to a local stack
 * path: id:integer! Git stack ID (from GET /api/git/stacks)
 * resp-200: {success:boolean!}
 * resp-200-example: {"success":true}
 * resp-400: Invalid git stack ID
 * resp-403: Caller lacks the stacks:edit permission for the stack environment
 * resp-404: Git stack not found
 * resp-409: No deployed compose file is available; deploy the Git stack before conversion
 * resp-500: Failed to convert the stack to a local source
 */
export const POST: RequestHandler = async (event) => {
	const { params, cookies } = event;
	const auth = await authorize(cookies);

	try {
		const id = parseInt(params.id, 10);
		if (Number.isNaN(id)) {
			return json({ error: 'Invalid git stack id' }, { status: 400 });
		}

		const gitStack = await getGitStack(id);
		if (!gitStack) {
			return json({ error: 'Git stack not found' }, { status: 404 });
		}

		if (
			auth.authEnabled &&
			!(await auth.can('stacks', 'edit', gitStack.environmentId || undefined))
		) {
			return json({ error: 'Permission denied' }, { status: 403 });
		}

		// Environment access check (enterprise only), matching the sibling stack endpoints.
		if (gitStack.environmentId && auth.isEnterprise && !(await auth.canAccessEnvironment(gitStack.environmentId))) {
			return json({ error: 'Access denied to this environment' }, { status: 403 });
		}

		const composeResult = await getStackComposeFile(
			gitStack.stackName,
			gitStack.environmentId ?? null
		);

		if (!composeResult.success || !composeResult.composePath) {
			return json({ error: 'No deployed compose file is available. Deploy the Git stack successfully before converting it to a local source.' }, { status: 409 });
		}

		await unlinkGitStack(gitStack, composeResult.composePath);

		await auditGitStack(event, 'update', gitStack.id, gitStack.stackName, gitStack.environmentId, {
			action: 'convert_to_internal'
		});

		return json({ success: true });
	} catch (error) {
		console.error('Failed to detach git stack:', error);
		return json({ error: 'Failed to convert stack to local source' }, { status: 500 });
	}
};
