import { readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { getSecretKeysToMask } from '$lib/server/db';
import { getStackComposeFile } from '$lib/server/stacks';
import { findComposeOverrideFile } from '$lib/server/compose-override';
import { isForbiddenStackPath, isProtectedPath } from '$lib/server/fs-guard';

/**
 * Masks, in place, the values of a compose-stack container's secret env vars as `***`.
 *
 * Shared by the container GET, inspect and compose endpoints so that `containers:view`
 * exposes the same thing through each of them. The secret keys are the stack's DB secrets
 * and provider-injected keys, plus the container keys that interpolate one of them in the
 * stack's compose file or in the override file a deploy merges with it.
 */
export async function maskStackSecretEnv(
	config: { Env?: string[] | null; Labels?: Record<string, string> | null } | undefined,
	envId?: number | null
): Promise<void> {
	const stackName = config?.Labels?.['com.docker.compose.project'];
	if (!config || !stackName || !Array.isArray(config.Env)) return;

	const compose = await getStackComposeFile(stackName, envId).catch(() => null);
	const override = compose?.composePath ? readOverride(compose.composePath) : null;
	const secretKeys = await getSecretKeysToMask(stackName, envId, [compose?.content, override]);
	if (secretKeys.size === 0) return;

	config.Env = config.Env.map((entry) => {
		const eqIdx = entry.indexOf('=');
		if (eqIdx === -1) return entry;
		const key = entry.substring(0, eqIdx);
		return secretKeys.has(key) ? `${key}=***` : entry;
	});
}

/** Content of the override file next to `composePath`, or null when there is none to read. */
function readOverride(composePath: string): string | null {
	const overridePath = findComposeOverrideFile(dirname(composePath), basename(composePath));
	// Same read guard as the compose file itself (getStackComposeFile).
	if (!overridePath || isForbiddenStackPath(overridePath) || isProtectedPath(overridePath)) return null;
	try {
		return readFileSync(overridePath, 'utf-8');
	} catch {
		return null;
	}
}
