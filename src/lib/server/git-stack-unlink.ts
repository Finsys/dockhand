import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { deleteGitStack, upsertStackSource, getStackEnvVars } from './db';
import { deleteGitStackFiles } from './git';
import { unregisterSchedule } from './scheduler';
import { getStackDir, writeStackEnvFile } from './stacks';
import { parseEnvVars } from './env-parser';
import { mergeGitStackEnvVars } from '../env-merge';
import { gitStackEnvFileRelPath, type GitStackEnvPathInput } from './git-stack-env-path';

export interface UnlinkableGitStack extends GitStackEnvPathInput {
	id: number;
	stackName: string;
	environmentId: number | null;
}

/**
 * Turn a git stack into an internal stack whose compose file is `composePath`. Internal
 * stacks read non-secrets only from .env, so the deployed env files and the overrides set
 * in Dockhand are written there first; then the git stack, its schedule and clone go.
 */
export async function unlinkGitStack(gitStack: UnlinkableGitStack, composePath: string): Promise<void> {
	const envId = gitStack.environmentId ?? null;
	const envVars = await getStackEnvVars(gitStack.stackName, envId, false);

	const targetEnvPath = join(dirname(composePath), '.env');
	const baseExists = existsSync(targetEnvPath);
	const baseVars = baseExists ? parseEnvVars(readFileSync(targetEnvPath, 'utf-8')) : {};
	let overlayExists = false;
	let overlayVars: Record<string, string> = {};

	// The env file as the deploy placed it in the stack directory: the same place deploy
	// and start/stop use, including a file outside the copied directory copied in.
	const envRelPath = gitStackEnvFileRelPath(gitStack);
	if (envRelPath) {
		const deployedStackDir = resolve(await getStackDir(gitStack.stackName, envId));
		const deployedEnvPath = resolve(deployedStackDir, envRelPath);
		const isInsideDeployedStack =
			deployedEnvPath === deployedStackDir || deployedEnvPath.startsWith(deployedStackDir + sep);
		if (isInsideDeployedStack && deployedEnvPath !== targetEnvPath && existsSync(deployedEnvPath)) {
			overlayExists = true;
			overlayVars = parseEnvVars(readFileSync(deployedEnvPath, 'utf-8'));
		}
	}

	const effectiveVars = mergeGitStackEnvVars({ ...baseVars, ...overlayVars }, envVars);
	const nonSecretVars = effectiveVars.filter((variable) => !variable.isSecret);
	const shouldWriteEnv = baseExists || overlayExists || nonSecretVars.length > 0;
	if (shouldWriteEnv) {
		await writeStackEnvFile(gitStack.stackName, nonSecretVars, envId, targetEnvPath);
	}

	await upsertStackSource({
		stackName: gitStack.stackName,
		environmentId: envId,
		sourceType: 'internal',
		gitRepositoryId: null,
		gitStackId: null,
		composePath,
		envPath: shouldWriteEnv ? targetEnvPath : null
	});

	unregisterSchedule(gitStack.id, 'git_stack_sync');
	await deleteGitStack(gitStack.id);
	await deleteGitStackFiles(gitStack.id, gitStack.stackName, gitStack.environmentId);
}
