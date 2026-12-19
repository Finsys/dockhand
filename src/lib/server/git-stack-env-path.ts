/**
 * Where a Git stack's configured env file lands inside its stack directory.
 *
 * A Git deploy copies the compose directory (or the context directory, when one
 * is set) into the stack directory, and points --env-file at the configured env
 * file relative to it. The lifecycle paths (start, update, down) only see the
 * stack directory, so they derive the same location from the stored Git stack
 * settings with this helper. Pure: no fs, so it is unit-testable.
 */

import { posix } from 'node:path';

export interface GitStackEnvPathInput {
	// Nullable in the database even though the column has a default.
	composePath: string | null;
	contextDir?: string | null;
	envFilePath?: string | null;
}

/** Name a deploy gives an additional env file that lies outside the copied directory. */
export const ADDITIONAL_ENV_FILE_NAME = '.dockhand-additional.env';

/**
 * Where the env file goes in the stack directory, given its path relative to the copied
 * directory. A file outside it is copied in under ADDITIONAL_ENV_FILE_NAME.
 */
export function stackEnvFileTarget(relFromSourceDir: string): { name: string; copyIn: boolean } {
	const rel = relFromSourceDir.split('\\').join('/');
	if (rel === '..' || rel.startsWith('../')) return { name: ADDITIONAL_ENV_FILE_NAME, copyIn: true };
	return { name: rel, copyIn: false };
}

/**
 * The env file's path relative to the stack directory, or null when no env file is
 * configured. A file outside the copied directory is the copy a deploy places there.
 */
export function gitStackEnvFileRelPath(stack: GitStackEnvPathInput): string | null {
	const envFilePath = stack.envFilePath?.trim();
	if (!envFilePath || !stack.composePath) return null;
	const sourceDir = stack.contextDir?.trim()
		? posix.normalize(stack.contextDir.trim())
		: posix.dirname(posix.normalize(stack.composePath));
	const rel = posix.relative(posix.normalize(`/${sourceDir}`), posix.normalize(`/${envFilePath}`));
	if (!rel) return null;
	return stackEnvFileTarget(rel).name;
}
